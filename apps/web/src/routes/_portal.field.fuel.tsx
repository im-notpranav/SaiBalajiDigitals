import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/PageHeader";
import { DriverFuel } from "@/components/fuel/FuelLog";

/** A driver's fuel fills and the mileage they give (change list 2026-12-20 J). */
export const Route = createFileRoute("/_portal/field/fuel")({
  head: () => ({ meta: [{ title: "Fuel Log — SBD CRM" }] }),
  component: () => (
    <>
      <PageHeader
        title="Fuel Log"
        description="At each fill, enter the vehicle, the meter reading and the litres. The mileage is worked out for you."
        crumbs={[{ label: "My Work", to: "/field/dashboard" }, { label: "Fuel Log" }]}
      />
      <DriverFuel />
    </>
  ),
});
