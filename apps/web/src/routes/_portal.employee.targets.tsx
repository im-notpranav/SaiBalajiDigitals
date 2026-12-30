import { createFileRoute } from "@tanstack/react-router";
import { thisMonth } from "@/components/attendance/Attendance";
import { ViewTabs } from "@/components/common/ViewTabs";
import { DownloadBook, MyReview } from "@/components/csm/MyReview";
import { MyTargets } from "@/components/csm/Targets";
import { PageHeader } from "@/components/layout/PageHeader";

export const Route = createFileRoute("/_portal/employee/targets")({
  head: () => ({ meta: [{ title: "My Target — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): { month?: string; view?: "review" } => ({
    month: typeof s.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s.month) ? s.month : undefined,
    view: s.view === "review" ? "review" : undefined,
  }),
  component: Page,
});

function Page() {
  const { month = thisMonth(), view } = Route.useSearch();
  const navigate = Route.useNavigate();
  const onMonth = (m: string) => navigate({ search: { view, month: m }, replace: true });
  return (
    <>
      <PageHeader title="My Target" description="What you billed against your target, your incentive and your monthly review." crumbs={[{ label: "My Target" }]} actions={!view && <DownloadBook name="targets" query={{}} />} />
      <ViewTabs label="My target" className="mb-4" views={[{ key: "target", label: "Target" }, { key: "review", label: "Monthly Review" }]} value={view ?? "target"} onChange={(v) => navigate({ search: { month, view: v === "review" ? v : undefined }, replace: true })} />
      {view ? <MyReview month={month} onMonth={onMonth} /> : <MyTargets month={month} onMonth={onMonth} />}
    </>
  );
}
