import { ViewTabs } from "@/components/common/ViewTabs";
import { AttendanceReview } from "./Attendance";
import { OvertimeRegister } from "./Overtime";
import { AttendanceReport } from "./Report";

export type AttendanceTab = "report" | "overtime";
export const attendanceTab = (v: unknown): AttendanceTab | undefined => (v === "report" || v === "overtime" ? v : undefined);

/** The office's attendance page. Cost Control has the approved overtime here; managers have their own page for it. */
export function AttendancePage({ tab, onTab, canReview, overtime }: { tab?: AttendanceTab; onTab: (t?: AttendanceTab) => void; canReview: boolean; overtime?: boolean }) {
  const views = [
    { key: "logins", label: "Logins" },
    ...(overtime ? [{ key: "overtime", label: "Approved overtime" }] : []),
    { key: "report", label: "Monthly report" },
  ];
  const at = tab === "overtime" && !overtime ? "logins" : (tab ?? "logins");
  return (
    <>
      <ViewTabs label="Attendance" className="mb-4" views={views} value={at} onChange={(k) => onTab(attendanceTab(k))} />
      {at === "report" ? <AttendanceReport /> : at === "overtime" ? <OvertimeRegister /> : <AttendanceReview canReview={canReview} />}
    </>
  );
}
