import {beforeAll, expect, it} from "vitest";
import * as xlsx from "xlsx";
import { as, makeOrder, makeUser, prisma, uniq, clientData, setCsm } from "./helpers";
import {availableActions,checkTransition} from "../../src/utils/payment-workflow";

type U = Awaited<ReturnType<typeof makeUser>>;
let head:U, manager:U, exec:U, admin:U, owner:U, other:U;

beforeAll(async()=>{
  [head,manager,exec,admin,owner,other]=await Promise.all([
    makeUser("OPERATIONS_HEAD"),makeUser("OPERATION_MANAGER"),makeUser("PRODUCTION_MANAGER"),makeUser("ADMIN"),makeUser("CSM"),makeUser("CSM")
  ]);
});

it("serves the observer a read-only history and separate exception report",async()=>{
  const {order}=await makeOrder(owner);
  await prisma.orderChangeLog.create({data:{order_id:order.id,changed_by:admin.id,field_changed:"Order Value",old_value:"100",new_value:"125 (extra work)"}});
  for(const section of ["waiting","history","exceptions"]){
    const r=await as(head).get("/api/dashboard/oversight?section="+section);
    expect(r.status,JSON.stringify(r.body)).toBe(200);
    if(section==="exceptions")expect(r.body.rows.some((x:any)=>x.actor===admin.name&&x.detail.includes("125"))).toBe(true);
  }
  expect((await as(manager).get("/api/dashboard/oversight")).status).toBe(403);
});

it("keeps commercial values out of operational orders and dashboard",async()=>{
  const {order}=await makeOrder(owner);
  await prisma.closeRequest.create({data:{order_id:order.id,requested_by:admin.id,reason:"Test",short_amount:789}});
  for(const u of [manager,exec,other]){
    const r=await as(u).get("/api/orders/"+order.id);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/"(short_amount|closeRequests|amount|rate|advance_limit|billing|total_amount|write_off_amount)":/);
  }
  expect((await as(manager).get("/api/dashboard")).body.total_revenue).toBeUndefined();
  expect((await as(manager).get("/api/admin/payment-settings")).status).toBe(403);
  expect((await as(manager).get("/api/users")).status).toBe(200);
  expect((await as(owner).get("/api/orders/"+order.id)).body.total_amount).toBeDefined();
});

it("limits backup finance independently from conversion rights",async()=>{
  const {order}=await makeOrder(owner);
  const c=await prisma.client.create({data:clientData({name:uniq("Backup"),csm_user_id:owner.id,backup_csm_user_id:other.id,backup_conversion:true})});
  await prisma.order.update({where:{id:order.id},data:{client_id:c.id,client_name:c.name}});
  const get=async()=> (await as(other).get("/api/orders/"+order.id)).body;
  expect((await get()).total_amount).toBeUndefined();
  await setCsm({id:c.id}, {backup_finance:true});
  expect((await get()).total_amount).toBeDefined();
});

it("prevents the same employee deciding their own short close or client access",async()=>{
  const {order}=await makeOrder(owner);
  const r=await prisma.closeRequest.create({data:{order_id:order.id,requested_by:admin.id,short_amount:100,reason:"Test"}});
  const c=await prisma.client.create({data:clientData({name:uniq("Loan"),csm_user_id:owner.id})});
  const request=await prisma.clientAccessRequest.create({data:{requester_id:admin.id,owner_id:owner.id,client_id:c.id}});
  for (const action of ["approve","reject"]) {
    expect((await as(admin).post("/api/billing/close-requests/"+r.id+"/"+action).send({note:"Test"})).status).toBe(403);
    expect((await as(admin).post("/api/client-access/"+request.id+"/"+action).send({note:"Test"})).status).toBe(403);
  }
});

it("removes self-review from offered actions and refuses it at transition time",()=>{
  for(const [status,action] of [["ADMIN_REVIEW","APPROVE"],["CCM_REVIEW","APPROVE"],["PAYMENT_PENDING","MARK_PAID"],["PAID","CLOSE"]] as const){
    const r={requested_by:admin.id,status,route:"ADMIN_FIRST",bill_details_required:false,returned_from:null} as any;
    for(const role of ["ADMIN","COST_CONTROL_MANAGER"]){
      const actor={id:admin.id,role};
      expect(availableActions(r,actor,{noActiveCcm:true})).not.toContain(action);
      expect(checkTransition(r,action,actor,"coverage",{noActiveCcm:true}).ok).toBe(false);
    }
  }
});

it("sends only the filtered year across pages and omits commercial workbook columns",async()=>{
  const client=uniq("exportgroup");
  for (const date of ["2025-06-12","2025-06-13","2026-06-12"]){
    const {order}=await makeOrder(owner);
    await prisma.order.update({where:{id:order.id},data:{client_name:client,date:new Date(date)}});
  }
  const query="?client="+client+"&page=2&limit=1";
  const list=await as(manager).get("/api/orders"+query).set("X-FY","2025");
  expect(list.body.total).toBe(2);
  const res=await as(manager).get("/api/orders/export"+query).set("X-FY","2025").buffer(true).parse((res:any,cb:any)=>{
    const parts:Buffer[]=[];res.on("data",(d:Buffer)=>parts.push(d));res.on("end",()=>cb(null,Buffer.concat(parts)));
  });
  expect(res.status).toBe(200);
  const wb=xlsx.read(res.body,{type:"buffer"});
  const rows=xlsx.utils.sheet_to_json(wb.Sheets.Orders!,{header:1}) as unknown[][];
  expect(rows).toHaveLength(3);
  expect(rows[0]).not.toContain("Rate");
  expect(rows[0]).not.toContain("Amount");
  expect(rows[1]?.[2]).toBe(client);
  expect(wb.Sheets.Selection?.B1?.v).toBe(2025);
});

it("keeps operational reports free of amounts",async()=>{
  for(const tab of ["orders","allocation","csm"]){
    const r=await as(manager).get("/api/reports/"+tab);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toMatch(/"(amount|paid|requested|outstanding|value|loss|open_value|created_value|loss_value|net_adjustment)":/);
  }
});

it("shows a client's own CSM the money on an order another CSM raised, archived client included",async()=>{
  const {order}=await makeOrder(other);
  const c=await prisma.client.create({data:clientData({name:uniq("Moved"),csm_user_id:owner.id})});
  await prisma.order.update({where:{id:order.id},data:{client_id:c.id,client_name:c.name}});
  const stranger=await makeUser("CSM");
  const total=async(u:U)=>(await as(u).get("/api/orders/"+order.id)).body.total_amount;
  expect(await total(owner)).toBeDefined();
  expect(await total(stranger)).toBeUndefined();
  await prisma.client.update({where:{id:c.id},data:{is_active:false}});
  expect(await total(owner)).toBeDefined();
});

it("names orders by their number, not a database id, in the observer's lists",async()=>{
  const {order}=await makeOrder(owner);
  await prisma.closeRequest.create({data:{order_id:order.id,requested_by:owner.id,short_amount:5,reason:"Test"}});
  await prisma.orderChangeLog.create({data:{order_id:order.id,changed_by:admin.id,field_changed:"Order Value",old_value:"1",new_value:"2"}});
  for(const section of ["waiting","history","exceptions"]){
    const all:string[]=[];
    for(let page=1,more=true;more;page++){
      const r=await as(head).get(`/api/dashboard/oversight?section=${section}&page=${page}`);
      all.push(...r.body.rows.map((x:any)=>x.reference)); more=r.body.more;
    }
    expect(all).toContain("Order "+order.order_no);
    expect(all.filter(x=>!x||/(Order|Request) #/.test(x))).toEqual([]);
  }
});

it("lets the observer open their own photo and nobody else's",async()=>{
  // 404: allowed through, no photo saved.
  expect((await as(head).get(`/api/users/${head.id}/photo`)).status).toBe(404);
  expect((await as(head).get(`/api/users/${owner.id}/photo`)).status).toBe(403);
});
