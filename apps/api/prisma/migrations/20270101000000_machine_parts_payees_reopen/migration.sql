-- Owner's change list of 2026-12-23: several machines on one line, orders with nothing to bill
-- closing by themselves, reopening, and payment requests a CSM raises for someone else.
-- New columns and one new table; no existing row is changed.

ALTER TYPE "ChangeRequestKind" ADD VALUE IF NOT EXISTS 'REOPEN';

ALTER TABLE "Order" ADD COLUMN "closed_auto" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Order" ADD COLUMN "hold_auto_close" BOOLEAN NOT NULL DEFAULT false;

-- Orders with nothing to bill that are already finished stay as they are: only work finished, or
-- a remark approved, after this release closes an order by itself.

CREATE TABLE "OrderItemMachine" (
    "order_item_id" INTEGER NOT NULL,
    "machine_id" INTEGER NOT NULL,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "started_by" INTEGER,
    "completed_at" TIMESTAMP(3),
    "returned_at" TIMESTAMP(3),
    CONSTRAINT "OrderItemMachine_pkey" PRIMARY KEY ("order_item_id", "machine_id")
);
CREATE INDEX "OrderItemMachine_machine_id_idx" ON "OrderItemMachine"("machine_id");
CREATE INDEX "OrderItemMachine_started_by_idx" ON "OrderItemMachine"("started_by");
ALTER TABLE "OrderItemMachine" ADD CONSTRAINT "OrderItemMachine_order_item_id_fkey"
    FOREIGN KEY ("order_item_id") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderItemMachine" ADD CONSTRAINT "OrderItemMachine_machine_id_fkey"
    FOREIGN KEY ("machine_id") REFERENCES "Machine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderItemMachine" ADD CONSTRAINT "OrderItemMachine_started_by_fkey"
    FOREIGN KEY ("started_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A line whose main machine changes to one it has no part on (its line item was edited, say)
-- goes back to that one machine.
CREATE OR REPLACE FUNCTION order_item_drop_stale_parts() RETURNS trigger AS $$
BEGIN
  IF NEW.machine_id IS DISTINCT FROM OLD.machine_id AND NOT EXISTS (
    SELECT 1 FROM "OrderItemMachine" p WHERE p.order_item_id = NEW.id AND p.machine_id = NEW.machine_id
  ) THEN
    DELETE FROM "OrderItemMachine" WHERE order_item_id = NEW.id;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER order_item_drop_stale_parts
  AFTER UPDATE ON "OrderItem"
  FOR EACH ROW EXECUTE FUNCTION order_item_drop_stale_parts();

ALTER TABLE "PaymentRequest" ADD COLUMN "payee_id" INTEGER;
ALTER TABLE "PaymentRequest" ADD COLUMN "payee_name" TEXT;
ALTER TABLE "PaymentRequest" ALTER COLUMN "upi_id" DROP NOT NULL;
CREATE INDEX "PaymentRequest_payee_id_idx" ON "PaymentRequest"("payee_id");
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_payee_id_fkey"
    FOREIGN KEY ("payee_id") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_payee_check"
    CHECK ("payee_id" IS NULL OR "payee_name" IS NULL);
-- Only a payee given by name may be without a number, and never once the money is sent.
ALTER TABLE "PaymentRequest" ADD CONSTRAINT "PaymentRequest_upi_check"
    CHECK ("upi_id" IS NOT NULL OR ("payee_name" IS NOT NULL AND "status" NOT IN ('PAID', 'CLOSED')));
