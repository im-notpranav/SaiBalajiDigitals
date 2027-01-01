import { format } from "date-fns";

/** Days on the day sheet are India's calendar, written YYYY-MM-DD. */
export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const IST_MS = 330 * 60_000;
export const istDay = (iso: string) => new Date(new Date(iso).getTime() + IST_MS).toISOString().slice(0, 10);
export const todayIst = () => istDay(new Date().toISOString());
export const shift = (day: string, n: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
export const longDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
export const shortDay = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
export const clock = (time: string) => format(new Date(`2000-01-01T${time}:00`), "h:mm a");
export const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
