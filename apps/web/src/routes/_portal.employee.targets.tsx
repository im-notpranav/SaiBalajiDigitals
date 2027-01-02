import { createFileRoute } from "@tanstack/react-router";
import { thisMonth } from "@/components/attendance/Attendance";
import { ViewTabs } from "@/components/common/ViewTabs";
import { DownloadBook, MyReview } from "@/components/csm/MyReview";
import { MyTargets } from "@/components/csm/Targets";
import { PageHeader } from "@/components/layout/PageHeader";
import { isBillReport, Register } from "@/components/reports/RegistersPage";
import { parseReportsSearch, type RegisterView } from "@/components/reports/search";

type View = "review" | "taxinvoices" | "papers";
interface Search {
  month?: string;
  view?: View;
  /** The dates of the Tax Invoice report, and which of a report's own views is open. */
  from?: string;
  to?: string;
  show?: RegisterView;
}

export const Route = createFileRoute("/_portal/employee/targets")({
  head: () => ({ meta: [{ title: "My Target — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): Search => {
    const { month, from, to, view: show } = parseReportsSearch({ ...s, view: s.show });
    return { month, from, to, show, view: s.view === "review" || isBillReport(s.view) ? s.view : undefined };
  },
  component: Page,
});

/** A CSM's own figures: the target, the monthly review, and since 2027-01-02 their bills and the papers still to come. */
function Page() {
  const search = Route.useSearch();
  const { view, month = thisMonth() } = search;
  const navigate = Route.useNavigate();
  const onMonth = (m: string) => navigate({ search: { view, month: m }, replace: true });
  const tabs = (
    <ViewTabs
      label="My target"
      className="mb-4"
      views={[{ key: "target", label: "Target" }, { key: "review", label: "Monthly Review" }, { key: "taxinvoices", label: "Tax Invoice" }, { key: "papers", label: "Pending 2nd Invoice & GRN" }]}
      value={view ?? "target"}
      onChange={(v) => navigate({ search: { month: search.month, view: v === "target" ? undefined : v }, replace: true })}
    />
  );
  if (isBillReport(view))
    return (
      <Register
        key={view}
        own
        tab={view}
        tabs={tabs}
        crumb={{ label: "My Target", to: "/employee/targets" }}
        search={{ from: search.from, to: search.to, view: search.show }}
        onSearch={(next) => navigate({ search: { view, month: search.month, from: next.from, to: next.to, show: next.view }, replace: true })}
      />
    );
  return (
    <>
      <PageHeader title="My Target" description="What you billed against your target, your incentive and your monthly review." crumbs={[{ label: "My Target" }]} actions={!view && <DownloadBook name="targets" query={{}} />} />
      {tabs}
      {view ? <MyReview month={month} onMonth={onMonth} /> : <MyTargets month={month} onMonth={onMonth} />}
    </>
  );
}
