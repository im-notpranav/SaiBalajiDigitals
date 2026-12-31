import type { AttendanceRegister } from "@/api/registers";
import type { DayStatus } from "@/api/attendance";
import { DAY_KINDS, kindOf } from "@/components/attendance/day-kinds";
import { useTableTools } from "@/components/common/TableTools";
import { cn } from "@/lib/utils";
import { Panel } from "./parts";
import { Figures, Hero, num, ORANGE, BLUE, plural, Sub } from "./register-parts";

const MARK: Record<DayStatus, string> = { PRESENT: "P", HALF_DAY: "H", ABSENT: "A", ON_LEAVE: "L", DAY_OFF: "–", OVERTIME: "OT" };
const hours = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
const weekday = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" });

/** The field staff's month on one page: a coloured box for every person and day (owner, 2026-12-28). */
export function AttendanceRegisterView({ data }: { data: AttendanceRegister }) {
  const t = data.totals;
  const tools = useTableTools(data.rows, { Name: (r) => r.name, Role: (r) => r.role }, { more: (r) => r.emp_code ?? "", placeholder: "Search name, code or role" });
  const most = Math.max(...data.daily.map((d) => d.present + d.half + d.absent + d.leave), 1);
  return (
    <div className="grid gap-4">
      <Hero label="Attendance this month" value={t.rate == null ? "—" : `${t.rate}%`} note={`${plural(t.people, "person", "people")} in the field team. A half day counts as half.`}>
        <Figures
          items={[
            { label: "Days worked", value: num(t.days) },
            { label: "Half days", value: num(t.half), note: "under 8 hours or no logout" },
            { label: "Days absent", value: num(t.absent) },
            { label: "Days on leave", value: num(t.leave) },
            { label: "Duty hours", value: hours(t.minutes) },
            { label: "Approved overtime", value: hours(t.overtime_minutes) },
          ]}
        />
      </Hero>
      <Panel title="People at work each day" description="Blue came to work, orange did not.">
        <div className="flex items-end gap-0.5 sm:gap-1">
          {data.daily.map((d) => {
            const came = d.present + d.half;
            const away = d.absent + d.leave;
            return (
              <div key={d.day} className="min-w-0 flex-1 text-center" title={`${weekday(d.day)} ${Number(d.day.slice(8))}: ${came} at work, ${d.absent} absent, ${d.leave} on leave${d.off ? `, ${d.off}` : ""}`}>
                <span className="hidden text-xs font-semibold tabular-nums sm:block">{came || ""}</span>
                <div className={cn("flex h-28 flex-col justify-end gap-0.5 rounded-t", d.off && "bg-muted")}>
                  {away > 0 && <span className="rounded-t-sm" style={{ height: `${(away / most) * 100}%`, background: ORANGE }} />}
                  {came > 0 && <span className={cn(!away && "rounded-t-sm")} style={{ height: `${(came / most) * 100}%`, background: BLUE }} />}
                </div>
                {/* On a phone only 1, 6, 11 and so on are written: 31 numbers do not fit. */}
                <span className="block h-4 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                  <span className={cn(Number(d.day.slice(8)) % 5 !== 1 && "hidden sm:inline")}>{Number(d.day.slice(8))}</span>
                </span>
              </div>
            );
          })}
        </div>
      </Panel>
      <Panel title="Everyone's month" className="[&_h3]:text-base">
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          {tools.bar}
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
            {DAY_KINDS.map((k) => (
              <li key={k.status} className="flex items-center gap-1.5">
                <span className={cn("inline-flex h-6 min-w-6 items-center justify-center rounded px-1 text-xs font-bold", k.fill)}>{MARK[k.status]}</span>
                {k.label}
              </li>
            ))}
          </ul>
        </div>
        <div className="@container">
          <div className="hidden rounded-t-xl bg-[#1d6ff2] py-2 text-sm font-semibold text-white @4xl:flex">
            <span className="w-36 shrink-0 px-3">Name</span>
            <span className="flex min-w-0 flex-1 gap-px">
              {data.daily.map((d) => (
                <span key={d.day} className="min-w-0 flex-1 text-center text-xs leading-tight tabular-nums">
                  {Number(d.day.slice(8))}
                  <span className="block text-[10px] font-normal text-white/85">{weekday(d.day).slice(0, 2)}</span>
                </span>
              ))}
            </span>
            <span className="w-36 shrink-0 px-3 text-right">Days worked</span>
          </div>
          <ul className="grid gap-3 @4xl:gap-0 @4xl:rounded-b-xl @4xl:border @4xl:border-t-0">
            {tools.rows.length === 0 && <li className="p-8 text-center text-muted-foreground">Nobody here.</li>}
            {tools.rows.map((p) => (
              <li key={p.user_id} className="rounded-xl border p-3 @4xl:flex @4xl:items-center @4xl:rounded-none @4xl:border-0 @4xl:border-b @4xl:px-0 @4xl:py-1.5 @4xl:odd:bg-[#1d6ff2]/[0.04] @4xl:last:border-b-0">
                <div className="mb-2 @4xl:mb-0 @4xl:w-36 @4xl:shrink-0 @4xl:px-3">
                  <p className="break-words text-[15px] font-semibold leading-tight">{p.name}</p>
                  <Sub>{[p.role, p.emp_code].filter(Boolean).join(", ")}</Sub>
                </div>
                <ol className="grid min-w-0 flex-1 grid-cols-8 gap-1 @md:grid-cols-[repeat(16,minmax(0,1fr))] @4xl:flex @4xl:gap-px" aria-label={`${p.name}'s days`}>
                  {p.marks.map((m) => {
                    const kind = m.status && kindOf(m.status);
                    const label = `${weekday(m.day)} ${Number(m.day.slice(8))}: ${kind ? kind.label : "not yet"}${m.off ? `, ${m.off}` : ""}${m.minutes ? `, ${hours(m.minutes)} hours` : ""}${m.overtime ? `, overtime ${hours(m.overtime)}` : ""}`;
                    return (
                      <li key={m.day} title={label} aria-label={label} className={cn("flex h-9 min-w-0 flex-1 flex-col items-center justify-center rounded text-[13px] font-bold leading-none", kind ? kind.fill : "bg-muted/60")}>
                        <span className="mb-0.5 text-[10px] font-normal opacity-70 @4xl:hidden">{Number(m.day.slice(8))}</span>
                        {m.status ? MARK[m.status] : ""}
                      </li>
                    );
                  })}
                </ol>
                <div className="mt-2 flex justify-between gap-3 text-sm @4xl:mt-0 @4xl:block @4xl:w-36 @4xl:shrink-0 @4xl:px-3 @4xl:text-right">
                  <p>
                    <span className="text-lg font-bold tabular-nums">{p.days}</span>
                    {p.rate != null && <span className="ml-1.5 text-muted-foreground">{p.rate}%</span>}
                  </p>
                  <Sub>{[p.absent && `${p.absent} absent`, p.leave && `${p.leave} leave`, p.overtime_minutes && `OT ${hours(p.overtime_minutes)}`].filter(Boolean).join(", ") || "No absence"}</Sub>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </Panel>
    </div>
  );
}
