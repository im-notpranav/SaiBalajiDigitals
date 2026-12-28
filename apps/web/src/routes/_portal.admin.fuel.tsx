import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { OfficeFuel } from "@/components/fuel/FuelLog";

/** Every vehicle's fuel and mileage by month, for the Admin and the Production Manager (2026-12-20). */
export const Route = createFileRoute("/_portal/admin/fuel")({
  head: () => ({ meta: [{ title: "Fuel Refill — SBD BMS" }] }),
  component: () => (
    <>
      <PageHeader
        title="Fuel Refill"
        description="Fills drivers entered, with km per litre from one full tank to the next. Red rows are below 14 km per litre. Open a row to see its photos."
        crumbs={[{ label: "Fuel Refill" }]}
      />
      <OfficeFuel />
    </>
  ),
});
