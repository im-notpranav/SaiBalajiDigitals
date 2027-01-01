-- Indexes for the lists that read slowest (audit, 2027-01-01). No column and no row changes.

-- CreateIndex
CREATE INDEX "Order_date_idx" ON "Order"("date");

-- CreateIndex
CREATE INDEX "Invoice_billing_date_idx" ON "Invoice"("billing_date");

-- CreateIndex
CREATE INDEX "AuditLog_changed_at_idx" ON "AuditLog"("changed_at");

-- The lines still to be made, and the lines whose remark waits for a yes. Both are a small share
-- of all lines, and the production queue, the dashboards and Pending Tasks ask for them on every
-- load. Partial indexes, which the Prisma schema cannot express.
CREATE INDEX "OrderItem_to_make_idx" ON "OrderItem"("order_id") WHERE "production_completed" = false AND "installed_at" IS NULL;
CREATE INDEX "OrderItem_remark_waiting_idx" ON "OrderItem"("order_id") WHERE "remarks" IS NOT NULL AND "remarks_confirmed" = false;
