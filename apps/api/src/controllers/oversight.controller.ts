import type { RequestHandler } from "express";
import { prisma } from "../utils/prisma";

// Fixed columns only. No request payloads, contact details, UPI information or login settings.
export const oversight: RequestHandler = async (req,res,next) => {
  try {
    const section = req.query.section === "exceptions" ? "exceptions" : req.query.section === "history" ? "history" : "waiting";
    const page = Math.max(1, Math.min(100000, Math.trunc(Number(req.query.page)) || 1));
    const rows = await prisma.$queryRaw<Record<string,unknown>[]>`
      WITH entries(kind, id, reference, status, opened, decided, by_id, detail, exception) AS (
        SELECT 'Client access', r.id, c.name, r.status::text, r.created_at, r.decided_at, r.decided_by, concat_ws(' — ',r.reason,r.decision_note), false
        FROM "ClientAccessRequest" r JOIN "Client" c ON r.client_id=c.id
        UNION ALL SELECT 'Short close',id,'Order #'||order_id,status::text,created_at,decided_at,decided_by,concat_ws(' — ',short_amount,reason,decision_note),false FROM "CloseRequest"
        UNION ALL SELECT 'Order change',id,'Order #'||order_id,status::text,created_at,decided_at,decided_by,concat_ws(' — ',summary,reason,decision_note),false FROM "ChangeRequest"
        UNION ALL SELECT 'Adjustment',id,'Order #'||order_id,status::text,created_at,decided_at,decided_by,concat_ws(' — ',amount,reason,decision_note),requested_by=decided_by FROM "OrderAdjustment"
        UNION ALL SELECT 'Line remark',id,'Order #'||order_id,CASE WHEN remarks_confirmed THEN 'Confirmed' ELSE 'Pending' END,remarks_set_at,remarks_confirmed_at,remarks_confirmed_by,remarks::text,false FROM "OrderItem" WHERE remarks IS NOT NULL
        UNION ALL SELECT 'Client hold',id,client_name,status::text,created_at,decided_at,decided_by,concat_ws(' — ',reason,decision_note),false FROM "OrderBlockException"
        UNION ALL SELECT 'Lump sum',id,client_name,status::text,created_at,decided_at,decided_by,concat_ws(' — ',amount,description,decision_note),requested_by=decided_by FROM "LumpSumRequest"
        UNION ALL SELECT 'Master name',id,name,status::text,created_at,decided_at,decided_by,concat_ws(' — ',kind,note,reject_reason),false FROM "MasterNameRequest"
        UNION ALL SELECT 'Location',id,name,'Pending',created_at,NULL,NULL,'Confirm BC or OBC',false FROM "Area" WHERE is_active AND needs_confirmation
        UNION ALL SELECT 'Rate card',r.id,c.name,r.status::text,r.created_at,r.decided_at,r.decided_by,concat_ws(' — ',r.rate,r.note,r.decision_note),false FROM "RateCard" r JOIN "Client" c ON c.id=r.client_id
        UNION ALL SELECT 'Payment',id,'Order #'||order_id,status::text,status_changed_at,NULL,NULL,purpose,false FROM "PaymentRequest" WHERE status IN ('ADMIN_REVIEW','CCM_REVIEW','PAYMENT_PENDING')
        UNION ALL SELECT 'Payment event',id,'Request #'||request_id,action::text,created_at,created_at,actor_id,note,actor_role='ADMIN' AND from_status IN ('CCM_REVIEW','PAYMENT_PENDING','PAID') FROM "PaymentRequestEvent"
        UNION ALL SELECT field_changed,id,'Order #'||order_id,'Recorded',changed_at,changed_at,changed_by,old_value||' → '||new_value,true FROM "OrderChangeLog" WHERE field_changed IN ('Order Value','Advance billing limit','Cash reconciliation')
      )
      SELECT e.kind,e.id,e.reference,e.status,e.opened,e.decided,e.detail,u.name AS actor
      FROM entries e LEFT JOIN "User" u ON u.id=e.by_id
      WHERE CASE WHEN ${section}='exceptions' THEN e.exception IS TRUE
        WHEN ${section}='waiting' THEN lower(e.status) IN ('pending','requested','admin_review','ccm_review','payment_pending') AND e.decided IS NULL
        ELSE e.decided IS NOT NULL OR lower(e.status) NOT IN ('pending','requested','admin_review','ccm_review','payment_pending') END
      ORDER BY CASE WHEN ${section}='waiting' THEN e.opened END ASC, coalesce(e.decided,e.opened) DESC,e.kind,e.id DESC
      LIMIT 51 OFFSET ${(page-1)*50}`;
    res.json({rows:rows.slice(0,50),more:rows.length>50});
  } catch (err) { next(err); }
};
