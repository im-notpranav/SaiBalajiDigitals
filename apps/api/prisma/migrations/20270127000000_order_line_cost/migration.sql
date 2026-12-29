-- Owner, 2026-12-29: the cost to make one line of one order, typed on the order in place of the line
-- item's usual cost. Super Admin only, so it is kept out of "OrderItem", which many replies carry.
CREATE TABLE "OrderItemCost" (
    "id" SERIAL NOT NULL,
    "order_item_id" INTEGER NOT NULL,
    "rate" DECIMAL(10,2) NOT NULL,
    "per_piece" BOOLEAN NOT NULL DEFAULT false,
    "created_by" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "OrderItemCost_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OrderItemCost_rate_check" CHECK ("rate" >= 0)
);
CREATE UNIQUE INDEX "OrderItemCost_order_item_id_key" ON "OrderItemCost"("order_item_id");
ALTER TABLE "OrderItemCost" ADD CONSTRAINT "OrderItemCost_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "OrderItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
