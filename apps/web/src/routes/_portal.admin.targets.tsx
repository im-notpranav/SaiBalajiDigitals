import { createFileRoute } from "@tanstack/react-router";
import { thisMonth } from "@/components/attendance/Attendance";
import { TargetsBoard } from "@/components/csm/Targets";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/admin/targets")({
  head: () => ({ meta: [{ title: "CSM Targets — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): { month?: string } => ({ month: typeof s.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s.month) ? s.month : undefined }),
  component: Page,
});

function Page() {
  const { month = thisMonth() } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <>
      <PageHeader title="CSM Targets" description="What each CSM billed against their target, and the incentive on what is above it." crumbs={[{ label: "CSM Targets" }]} />
      <TargetsBoard month={month} onMonth={(m) => navigate({ search: { month: m }, replace: true })} />
    </>
  );
}
