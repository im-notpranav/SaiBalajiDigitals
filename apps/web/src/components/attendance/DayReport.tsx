import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { CheckCircle2, Clock, Download, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { ATTENDANCE_GROUPS, DAY_BLOCKS, downloadDayBlocks, markDayShared, type AttendanceGroup, type DailyReport, type DailyRow, type DayBlock } from "@/api/attendance";
import { WhatsAppShare } from "@/components/common/WhatsAppShare";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import type { SheetPicture } from "@/lib/share-picture";
import { titleCase } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { dayName } from "./Attendance";
import { dayWords } from "./DayParts";
import { clock } from "./Report";

const KEYS = Object.keys(DAY_BLOCKS) as DayBlock[];
const LOOK: Record<DayBlock, string> = {
  PRESENT: "bg-emerald-300 text-emerald-950",
  ABSENT: "bg-red-400 text-red-950",
  LATE: "bg-amber-300 text-amber-950",
  NO_IN: "bg-violet-300 text-violet-950",
  NO_OUT: "bg-sky-400 text-sky-950",
};
const order = Object.keys(ATTENDANCE_GROUPS);
const byGroup = (a: DailyRow, b: DailyRow) => order.indexOf(a.group) - order.indexOf(b.group) || a.name.localeCompare(b.name);
/** Who is in a block. Without a logout are, this morning, the people of the working day before. */
export const inBlock = (d: DailyReport, block: DayBlock, group: AttendanceGroup | null) =>
  (block === "NO_OUT" ? d.no_out.rows : d.rows.filter((r) => r.blocks.includes(block))).filter((r) => !group || r.group === group).sort(byGroup);

/**
 * The day's report in five blocks, of one group or everyone (owner, 2027-01-02): on screen, as an
 * Excel file, and as a picture for the WhatsApp group. Sharing it stops the reminders to Cost Control.
 */
export function DayReport({ data, group }: { data: DailyReport; group: AttendanceGroup | null }) {
  const qc = useQueryClient();
  const role = useAuth().user?.role;
  const excel = useMutation({ mutationFn: () => downloadDayBlocks(data.day, group ?? undefined), onError: (e) => toast.error(friendlyError(e, "Could not make the Excel file")) });
  const shared = useMutation({
    mutationFn: () => markDayShared(data.day),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["attendance", "daily"] }),
    onError: (e) => toast.error("The report went out, but it is not marked as shared", { description: friendlyError(e) }),
  });
  // Whoever only reads may send it on, and the office is still reminded.
  const marks = role === "ADMIN" || role === "COST_CONTROL_MANAGER";
  const blocks = KEYS.map((key) => ({ key, name: key === "NO_OUT" && data.no_out.day !== data.day ? `${DAY_BLOCKS[key]} on ${dayName(data.no_out.day)}` : DAY_BLOCKS[key], rows: inBlock(data, key, group) }));
  const counts = blocks.map((b) => `${DAY_BLOCKS[b.key]} ${b.rows.length}`).join(", ");
  const date = data.day.split("-").reverse().join("-");
  const who = group ? ATTENDANCE_GROUPS[group] : "All Staff";
  const times = (r: DailyRow) => [r.cut === "NO_IN" ? "Missing" : clock(r.in_at, r.day), r.cut === "ONE_PUNCH" ? "Missing" : clock(r.out_at, r.day)];
  const picture = (): SheetPicture => ({
    title: `Attendance ${date}`,
    lines: [[who, data.day_off].filter(Boolean).join(", "), counts],
    columns: [{ label: "S.No", width: 52, align: "center" }, { label: "Name", width: 190 }, { label: "Code", width: 70, align: "center" }, { label: "Group", width: 150 }, { label: "Login", width: 86, align: "center" }, { label: "Logout", width: 86, align: "center" }, { label: "Remarks", width: 230 }],
    rows: blocks.flatMap((b) => [
      [titleCase(`${b.name} (${b.rows.length})`)],
      ...(b.rows.length ? b.rows.map((r, i) => [i + 1, r.name, r.emp_code, ATTENDANCE_GROUPS[r.group], ...times(r), titleCase(dayWords(r).join(", "))]) : [["", "Nobody", "", "", "", "", ""]]),
    ]),
  });
  return (
    <section aria-label="Daily report" className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {data.shared ? (
          <p className="flex items-center gap-1.5 text-sm text-success"><CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden /> Shared{data.shared.by && ` by ${data.shared.by}`}, {format(new Date(data.shared.at), "dd MMM, h:mm a")}</p>
        ) : (
          <p className="flex items-center gap-1.5 text-sm font-medium text-orange-700 dark:text-orange-400"><Clock className="h-4 w-4 shrink-0" aria-hidden /> Not shared yet</p>
        )}
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button variant="outline" disabled={excel.isPending} onClick={() => excel.mutate()}>{excel.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} Excel</Button>
          <WhatsAppShare picture={picture} fileName={`Attendance ${date}.png`} text={`Attendance ${date}, ${who}: ${counts}`} groupLink={data.whatsapp.link} groupName={data.whatsapp.name} onShared={marks ? () => shared.mutate() : undefined} />
        </div>
      </div>
      {blocks.map((b) => (
        <section key={b.key} aria-labelledby={`block-${b.key}`} className="surface-panel overflow-hidden p-0">
          <h3 id={`block-${b.key}`} className={cn("px-3 py-2 text-sm font-semibold", LOOK[b.key])}>{b.name} ({b.rows.length})</h3>
          {b.rows.length ? (
            <ol className="divide-y text-sm">
              {b.rows.map((r, i) => {
                const [login, logout] = times(r);
                return (
                  <li key={r.key} className="grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-baseline gap-x-2 px-3 py-1.5 sm:grid-cols-[2rem_minmax(0,2fr)_minmax(0,1.5fr)_11rem_minmax(0,3fr)]">
                    <span className="tabular-nums text-muted-foreground">{i + 1}</span>
                    <span className="min-w-0 truncate"><span className="font-medium">{r.name}</span> <span className="text-xs tabular-nums text-muted-foreground">{r.emp_code}</span></span>
                    <span className="hidden truncate text-muted-foreground sm:block">{ATTENDANCE_GROUPS[r.group]}</span>
                    <span className="whitespace-nowrap text-right tabular-nums sm:text-left">{b.key === "ABSENT" && !r.in_at && !r.out_at ? "" : `${login} to ${logout}`}</span>
                    <span className="col-span-2 col-start-2 text-xs text-orange-700 dark:text-orange-400 sm:col-span-1 sm:col-start-auto">{dayWords(r).join(", ")}</span>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="px-3 py-2 text-sm text-muted-foreground">Nobody</p>
          )}
        </section>
      ))}
    </section>
  );
}
