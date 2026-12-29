-- Owner, 2026-12-29: every client is Bill or No Bill, and all walk-ins share one "Cash Customer"
-- whose name, phone and area are kept with each order.
ALTER TABLE "Client" ADD COLUMN "no_bill" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "OrderCashCustomer" (
    "id" SERIAL NOT NULL,
    "order_id" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "area" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderCashCustomer_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OrderCashCustomer_order_id_key" ON "OrderCashCustomer"("order_id");
CREATE INDEX "OrderCashCustomer_phone_idx" ON "OrderCashCustomer"("phone");
ALTER TABLE "OrderCashCustomer" ADD CONSTRAINT "OrderCashCustomer_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The one shared client: made when the list has none, else put back in use. No CSM owns it.
INSERT INTO "Client" ("name", "is_cash", "is_house", "block_orders", "updated_at")
SELECT 'Cash Customer', true, true, false, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "Client" WHERE lower(btrim("name")) = 'cash customer');
UPDATE "Client"
SET "is_cash" = true, "is_house" = true, "is_active" = true, "block_orders" = false,
    "csm_user_id" = NULL, "backup_csm_user_id" = NULL, "csm_name" = NULL
WHERE lower(btrim("name")) = 'cash customer';

-- A cash customer has no SBDC number.
UPDATE "Client" SET "code" = NULL WHERE "is_cash" AND "code" IS NOT NULL;
