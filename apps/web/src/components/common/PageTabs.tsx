import { useLocation, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface PageTab<K extends string> {
  key: K;
  label: string;
  /** How many wait there. Nothing is shown for none. */
  count?: number;
}

/**
 * Which part of a page is open, kept in the address (?tab=) so a refresh, a shared link and the
 * Back button land on the same one. The first tab is the page's plain address.
 */
export function usePageTab<K extends string>(keys: readonly K[]): [K, (key: K) => void] {
  const navigate = useNavigate();
  const asked = useLocation({ select: (l) => (l.search as { tab?: string }).tab });
  const tab = keys.find((k) => k === asked) ?? keys[0]!;
  const go = (key: K) =>
    void navigate({
      to: ".",
      search: ((old: Record<string, unknown>) => ({ ...old, tab: key === keys[0] ? undefined : key })) as never,
      replace: true,
      resetScroll: false,
    });
  return [tab, go];
}

/** The parts of one page, in a line under its title. Arrow keys move between them. */
export function PageTabs<K extends string>({
  label,
  tabs,
  value,
  onChange,
  aside,
  className,
}: {
  label: string;
  tabs: PageTab<K>[];
  value: K;
  onChange: (key: K) => void;
  /** Controls for what the open tab shows, at the end of the line. */
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("mb-5 flex flex-col-reverse gap-x-4 gap-y-3 border-b print:hidden md:flex-row md:items-end md:justify-between", className)}>
      <div className="-mb-px flex min-w-0 gap-1 overflow-x-auto [scrollbar-width:none]" role="tablist" aria-label={label}>
        {tabs.map((t) => {
          const on = t.key === value;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              tabIndex={on ? 0 : -1}
              onClick={() => onChange(t.key)}
              className={cn(
                "inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                on ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
              )}
            >
              {t.label}
              {!!t.count && (
                <span className={cn("rounded-full px-1.5 text-[11px] font-semibold leading-5 tabular-nums", on ? "bg-primary/12" : "bg-muted")}>{t.count}</span>
              )}
            </button>
          );
        })}
      </div>
      {aside && <div className="flex flex-wrap items-center gap-2 md:pb-2">{aside}</div>}
    </div>
  );
}
