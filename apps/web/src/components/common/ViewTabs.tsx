import { cn } from "@/lib/utils";

/** The pill tabs above a list, with how many each holds. Arrow keys move between them. */
export function ViewTabs<K extends string>({
  label,
  views,
  value,
  counts,
  onChange,
  className,
}: {
  label: string;
  views: { key: K; label: string }[];
  value: K;
  counts?: Partial<Record<K, number>>;
  onChange: (key: K) => void;
  className?: string;
}) {
  return (
    <div className={cn("inline-flex max-w-full flex-wrap rounded-lg border bg-muted/40 p-0.5 text-sm print:hidden", className)} role="tablist" aria-label={label}>
      {views.map((v) => {
        const on = v.key === value;
        const count = counts?.[v.key];
        return (
          <button
            key={v.key}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(v.key)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              on ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {v.label}
            {count != null && <span className={cn("rounded-full px-1.5 text-[11px] tabular-nums", on ? "bg-white/20" : "bg-muted")}>{count}</span>}
          </button>
        );
      })}
    </div>
  );
}
