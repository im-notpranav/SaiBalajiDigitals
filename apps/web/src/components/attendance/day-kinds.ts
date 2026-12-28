import type { DayStatus } from "@/api/attendance";

/**
 * One colour for each kind of day (owner, 2026-12-28), the same in the Excel files. The fills are
 * light with dark text, so they read the same in the light and the dark theme.
 */
export const DAY_KINDS: { status: DayStatus; label: string; fill: string }[] = [
  { status: "PRESENT", label: "Present", fill: "bg-emerald-300 text-emerald-950" },
  { status: "HALF_DAY", label: "Half day", fill: "bg-amber-300 text-amber-950" },
  { status: "ABSENT", label: "Absent", fill: "bg-red-400 text-red-950" },
  { status: "ON_LEAVE", label: "On leave", fill: "bg-violet-300 text-violet-950" },
  { status: "DAY_OFF", label: "Off", fill: "bg-slate-300 text-slate-900" },
  { status: "OVERTIME", label: "Overtime", fill: "bg-sky-400 text-sky-950" },
];
export const kindOf = (s: DayStatus) => DAY_KINDS.find((k) => k.status === s)!;
