import { createFileRoute, Navigate } from "@tanstack/react-router";
import { EmployeeBankPage } from "@/components/users/EmployeeBankPage";
import { roleHome, useAuth } from "@/lib/auth-store";

export const Route = createFileRoute("/_portal/bank-details")({
  head: () => ({ meta: [{ title: "Employee Bank Details — SBD BMS" }] }),
  component: () => {
    const role = useAuth().user?.role;
    if (!role) return null;
    return ["ADMIN", "COST_CONTROL_MANAGER", "CSM"].includes(role) ? <EmployeeBankPage qrOnly={role === "CSM"} /> : <Navigate to={roleHome[role]} replace />;
  },
});
