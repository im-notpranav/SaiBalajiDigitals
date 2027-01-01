import { Clock, Fingerprint, Smartphone } from "lucide-react";
import { ViewTabs } from "@/components/common/ViewTabs";
import { Button } from "@/components/ui/button";
import { AttendanceReview } from "./Attendance";
import { DailyAttendance } from "./Daily";
import { MachinePunches } from "./MachinePunches";
import { OvertimeRegister } from "./Overtime";
import { AttendanceReport } from "./Report";
import { ToFix, useToFixCount } from "./ToFix";

const TABS = ["today", "month", "fix", "machine", "phone", "overtime"] as const;
export type AttendanceTab = (typeof TABS)[number];
export interface AttendanceSearch {
  tab?: AttendanceTab;
  /** The person whose month is open, by key ("u12" or the number on the machine). */
  who?: string;
  /** A day of the month to open. */
  day?: string;
}
/** Saved links still use the names from before there was one page. */
const WAS: Record<string, AttendanceTab> = { daily: "today", report: "month" };
export const attendanceSearch = (s: Record<string, unknown>): AttendanceSearch => ({
  tab: TABS.find((t) => t === s.tab) ?? WAS[String(s.tab)],
  // A machine's number in the address is read as a number.
  who: typeof s.who === "string" || typeof s.who === "number" ? String(s.who) : undefined,
  day: typeof s.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s.day) ? s.day : undefined,
});

/**
 * The office's one attendance page (owner, 2027-01-01): today, the month, and what to fix, with the
 * CSMs in it. The machines, the phone logins and, for Cost Control, the approved overtime are behind
 * buttons; the managers have their own page for overtime.
 */
export function AttendancePage({ search, onSearch, canReview, overtime }: { search: AttendanceSearch; onSearch: (s: AttendanceSearch) => void; canReview: boolean; overtime?: boolean }) {
  const count = useToFixCount();
  const at = search.tab === "overtime" && !overtime ? "today" : (search.tab ?? "today");
  const more = [
    { key: "machine", label: "Machines", Icon: Fingerprint },
    { key: "phone", label: "Phone logins", Icon: Smartphone },
    ...(overtime ? ([{ key: "overtime", label: "Approved overtime", Icon: Clock }] as const) : []),
  ] as const;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <ViewTabs
          label="Attendance"
          views={[{ key: "today", label: "Today" }, { key: "month", label: "Month" }, { key: "fix", label: "To Fix" }]}
          counts={{ fix: count || undefined }}
          value={at as "today" | "month" | "fix"}
          onChange={(tab) => onSearch({ tab })}
        />
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          {more.map(({ key, label, Icon }) => (
            <Button key={key} size="sm" variant={at === key ? "default" : "outline"} aria-pressed={at === key} onClick={() => onSearch({ tab: at === key ? "today" : key })}><Icon aria-hidden /> {label}</Button>
          ))}
        </div>
      </div>
      {at === "month" ? <AttendanceReport key={search.day ?? ""} who={search.who ?? ""} at={search.day} onWho={(who) => onSearch({ tab: "month", who: who || undefined, day: search.day })} canReview={canReview} />
        : at === "fix" ? <ToFix onMachine={() => onSearch({ tab: "machine" })} />
        : at === "machine" ? <MachinePunches />
        : at === "phone" ? <AttendanceReview canReview={canReview} />
        : at === "overtime" ? <OvertimeRegister />
        : <DailyAttendance key={search.day ?? ""} at={search.day} canReview={canReview} onPerson={(who, day) => onSearch({ tab: "month", who, day })} />}
    </>
  );
}
