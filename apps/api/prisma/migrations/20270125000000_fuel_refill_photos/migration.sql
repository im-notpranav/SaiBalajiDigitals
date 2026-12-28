-- Fuel Refill (owner, 2026-12-28): each fill carries four photos, the vehicle's meter, the pump at
-- zero, the pump when done, and the bill paid by the company credit card. Older fills have none.
CREATE TABLE "FuelFillPhoto" (
    "id" SERIAL NOT NULL,
    "fill_id" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage" TEXT NOT NULL DEFAULT 'db',
    "storage_key" TEXT,
    "data" BYTEA,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FuelFillPhoto_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "FuelFillPhoto_fill_id_kind_key" ON "FuelFillPhoto"("fill_id", "kind");
ALTER TABLE "FuelFillPhoto" ADD CONSTRAINT "FuelFillPhoto_fill_id_fkey" FOREIGN KEY ("fill_id") REFERENCES "FuelFill"("id") ON DELETE CASCADE ON UPDATE CASCADE;
