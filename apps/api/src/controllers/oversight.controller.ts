import type { RequestHandler } from "express";
import { currentBranch } from "../utils/branch-scope";
import { prisma } from "../utils/prisma";

// Orders and payment requests go by the order's number, never a database id.
// Fixed columns only. No request payloads, contact details, UPI information or login settings.
export const oversight: RequestHandler = async (req,res,next) => {
  try {
    const section = req.query.section === "exceptions" ? "exceptions" : req.query.section === "history" ? "history" : "waiting";
    const page = Math.max(1, Math.min(100000, Math.trunc(Number(req.query.page)) || 1));
    // A branch sees what is about its own orders; the rest is about shared names and clients.
    const branch = currentBranch();
    const rows = await prisma.$queryRaw<Record<string,unknown>[]>`
      WITH entries(kind, id, reference, status, opened, decided, by_id, detail, exception, order_id) AS (
        SELECT 'Client access', r.id, c.name, r.status::text, r.created_at, r.decided_at, r.decided_by, concat_ws(' — ',r.reason,r.decision_note), false, NULL::int
        FROM "ClientAccessRequest" r JOIN "Client" c ON r.client_id=c.id
        UNION ALL SELECT 'Short close',id,NULL,status::text,created_at,decided_at,decided_by,concat_ws(' — ',short_amount,reason,decision_note),false,order_id FROM "CloseRequest"
        UNION ALL SELECT 'Order change',id,NULL,status::text,created_at,decided_at,decided_by,concat_ws(' — ',summary,reason,decision_note),false,order_id FROM "ChangeRequest"
        UNION ALL SELECT 'Adjustment',id,NULL,status::text,created_at,decided_at,decided_by,concat_ws(' — ',amount,reason,decision_note),requested_by=decided_by,order_id FROM "OrderAdjustment"
        UNION ALL SELECT 'Line remark',id,NULL,CASE WHEN remarks_confirmed THEN 'Confirmed' ELSE 'Pending' END,remarks_set_at,remarks_confirmed_at,remarks_confirmed_by,remarks::text,false,order_id FROM "OrderItem" WHERE remarks IS NOT NULL
        UNION ALL SELECT 'Client hold',id,client_name,status::text,created_at,decided_at,decided_by,concat_ws(' — ',reason,decision_note),false,NULL FROM "OrderBlockException"
        UNION ALL SELECT 'Lump sum',id,client_name,status::text,created_at,decided_at,decided_by,concat_ws(' — ',amount,description,decision_note),requested_by=decided_by,NULL FROM "LumpSumRequest"
        UNION ALL SELECT 'Master name',id,name,status::text,created_at,decided_at,decided_by,concat_ws(' — ',kind,note,reject_reason),false,NULL FROM "MasterNameRequest"
        UNION ALL SELECT 'Location',id,name,'Pending',created_at,NULL,NULL,'Confirm Base City or Out of Base City',false,NULL FROM "Area" WHERE is_active AND needs_confirmation
        UNION ALL SELECT 'Rate card',r.id,c.name,r.status::text,r.created_at,r.decided_at,r.decided_by,concat_ws(' — ',r.rate,r.note,r.decision_note),false,NULL FROM "RateCard" r JOIN "Client" c ON c.id=r.client_id
        UNION ALL SELECT 'Payment',id,NULL,status::text,status_changed_at,NULL,NULL,purpose,false,order_id FROM "PaymentRequest" WHERE status IN ('ADMIN_REVIEW','CCM_REVIEW','PAYMENT_PENDING')
        UNION ALL SELECT 'Payment event',e.id,NULL,e.action::text,e.created_at,e.created_at,e.actor_id,e.note,e.actor_role='ADMIN' AND e.from_status IN ('CCM_REVIEW','PAYMENT_PENDING','PAID'),p.order_id FROM "PaymentRequestEvent" e JOIN "PaymentRequest" p ON p.id=e.request_id
        UNION ALL SELECT field_changed,id,NULL,'Recorded',changed_at,changed_at,changed_by,old_value||' → '||new_value,true,order_id FROM "OrderChangeLog" WHERE field_changed IN ('Order Value','Advance billing limit','Cash reconciliation')
      )
      SELECT e.kind,e.id,coalesce('Order '||o.order_no,e.reference) AS reference,e.status,e.opened,e.decided,e.detail,u.name AS actor
      FROM entries e LEFT JOIN "User" u ON u.id=e.by_id LEFT JOIN "Order" o ON o.id=e.order_id
      WHERE (${branch}::int IS NULL OR o.branch_id = ${branch}::int) AND CASE WHEN ${section}='exceptions' THEN e.exception IS TRUE
        WHEN ${section}='waiting' THEN lower(e.status) IN ('pending','requested','admin_review','ccm_review','payment_pending') AND e.decided IS NULL
        ELSE e.decided IS NOT NULL OR lower(e.status) NOT IN ('pending','requested','admin_review','ccm_review','payment_pending') END
      ORDER BY CASE WHEN ${section}='waiting' THEN e.opened END ASC, coalesce(e.decided,e.opened) DESC,e.kind,e.id DESC
      LIMIT 51 OFFSET ${(page-1)*50}`;
    res.json({rows:rows.slice(0,50),more:rows.length>50});
  } catch (err) { next(err); }
};
