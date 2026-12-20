-- Driver fuel log (owner, 2026-12-20): at each fill the driver enters the vehicle, the odometer
-- reading, litres and amount. Mileage is worked out by the full-tank method from these rows.
CREATE TABLE "FuelFill" (
    "id" SERIAL NOT NULL,
    "vehicle_id" INTEGER NOT NULL,
    "driver_id" INTEGER,
    "filled_on" DATE NOT NULL,
    "odometer_km" INTEGER NOT NULL,
    "litres" DECIMAL(8,2) NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "full_tank" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FuelFill_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FuelFill_vehicle_id_odometer_km_idx" ON "FuelFill"("vehicle_id", "odometer_km");
CREATE INDEX "FuelFill_driver_id_filled_on_idx" ON "FuelFill"("driver_id", "filled_on");

ALTER TABLE "FuelFill" ADD CONSTRAINT "FuelFill_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FuelFill" ADD CONSTRAINT "FuelFill_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FuelFill" ADD CONSTRAINT "FuelFill_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
