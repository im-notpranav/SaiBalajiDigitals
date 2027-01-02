import type { AttendanceRequest } from "@prisma/client";
import { dayKey } from "./work-allocation";

/** The words for a request about attendance (owner, 2027-01-01), the same in every list and alert. */
export const ATTENDANCE_REQUEST_NAME = { TIMES: "Time correction", FULL_DAY: "Count as present", LEAVE: "Leave", LATE: "Late permission", EARLY: "Early permission" } as const;
/** Permission to come late or to leave early (owner, 2027-01-02): it says nothing about the times of the day. */
export const isPermission = (kind: AttendanceRequest["kind"]): kind is "LATE" | "EARLY" => kind === "LATE" || kind === "EARLY";

const short = (d: Date) => d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
/** "9:30 am", India time. */
export const clockTime = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/** "Mon, 4 Jan: in 9:30 am, out 6:30 pm", or the dates of a leave. */
export function attendanceRequestWords(r: Pick<AttendanceRequest, "kind" | "day" | "to_day" | "in_at" | "out_at">): string {
  const dates = dayKey(r.day) === dayKey(r.to_day) ? short(r.day) : `${short(r.day)} to ${short(r.to_day)}`;
  return r.kind === "TIMES" && r.in_at && r.out_at ? `${dates}: in ${clockTime(r.in_at)}, out ${clockTime(r.out_at)}` : dates;
}
