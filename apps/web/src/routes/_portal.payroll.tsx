import { createFileRoute } from "@tanstack/react-router";
import { ViewTabs } from "@/components/common/ViewTabs";
import { PageHeader } from "@/components/layout/PageHeader";
import { Advances } from "@/components/payroll/Advances";
import { PaySettings } from "@/components/payroll/PaySettings";
import { PayrollMonth } from "@/components/payroll/PayrollMonth";
import { People } from "@/components/payroll/People";

const TABS = ["month", "people", "advances", "settings"] as const;
type Tab = (typeof TABS)[number];
interface Search {
  tab?: Tab;
  month?: string;
  open?: number;
}

export const Route = createFileRoute("/_portal/payroll")({
  head: () => ({ meta: [{ title: "Payroll — SBD BMS" }] }),
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(TABS.includes(s.tab as Tab) ? { tab: s.tab as Tab } : {}),
    ...(/^\d{4}-\d{2}$/.test(String(s.month)) ? { month: String(s.month) } : {}),
    ...(Number(s.open) > 0 ? { open: Number(s.open) } : {}),
  }),
  component: PayrollPage,
});

function PayrollPage() {
  const { tab = "month", month, open } = Route.useSearch();
  const navigate = Route.useNavigate();
  const go = (search: Search) => void navigate({ search, replace: true });
  const views = [
    { key: "month" as const, label: "Salaries" },
    { key: "people" as const, label: "Employees" },
    { key: "advances" as const, label: "Advances" },
    { key: "settings" as const, label: "Settings" },
  ];
  return (
    <>
      <PageHeader
        title="Payroll"
        description="Salaries, advances, loans and payslips."
        crumbs={[{ label: "Payroll" }]}
      />
      <ViewTabs
        label="Payroll"
        className="mb-4"
        views={views}
        value={tab}
        onChange={(t) => go({ tab: t })}
      />
      {tab === "month" && (
        <PayrollMonth
          month={month}
          open={open}
          onMonth={(m) => go({ month: m })}
          onOpen={(id) => go({ month, open: id })}
          onPeople={() => go({ tab: "people" })}
        />
      )}
      {tab === "people" && <People />}
      {tab === "advances" && <Advances />}
      {tab === "settings" && <PaySettings />}
    </>
  );
}
