-- Fuel credit cards (owner, 2026-12-27): several cards, each given to any number of vehicles.
-- Only the bank's name and a short name are kept, never the card number.
ALTER TABLE "Vehicle" ADD COLUMN "driver_name" TEXT;

CREATE TABLE "FuelCard" (
    "id" SERIAL NOT NULL,
    "bank_name" TEXT NOT NULL,
    "short_name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FuelCard_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "FuelCard_short_name_lower_key" ON "FuelCard" (lower("short_name"));

CREATE TABLE "VehicleFuelCard" (
    "id" SERIAL NOT NULL,
    "vehicle_id" INTEGER NOT NULL,
    "card_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VehicleFuelCard_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "VehicleFuelCard_vehicle_id_card_id_key" ON "VehicleFuelCard"("vehicle_id", "card_id");
CREATE INDEX "VehicleFuelCard_card_id_idx" ON "VehicleFuelCard"("card_id");

ALTER TABLE "VehicleFuelCard" ADD CONSTRAINT "VehicleFuelCard_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VehicleFuelCard" ADD CONSTRAINT "VehicleFuelCard_card_id_fkey" FOREIGN KEY ("card_id") REFERENCES "FuelCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TRIGGER trg_fuel_card_audit AFTER UPDATE OR DELETE ON "FuelCard" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
CREATE TRIGGER trg_vehicle_fuel_card_audit AFTER UPDATE OR DELETE ON "VehicleFuelCard" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
