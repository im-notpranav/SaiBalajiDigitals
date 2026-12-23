import { cn } from "@/lib/utils";

/** A width × height, always on one line however narrow the column (owner, 2026-12-23). */
export function Size({
  w,
  h,
  unit,
  className,
}: {
  w: number | string | null | undefined;
  h: number | string | null | undefined;
  /** "in", when the column heading does not already say it. */
  unit?: string;
  className?: string;
}) {
  return (
    <span className={cn("whitespace-nowrap tabular-nums", className)}>
      {Number(w ?? 0)} × {Number(h ?? 0)}
      {unit ? ` ${unit}` : ""}
    </span>
  );
}
