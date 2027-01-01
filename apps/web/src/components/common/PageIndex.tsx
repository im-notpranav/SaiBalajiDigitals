import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Lock, type LucideIcon } from "lucide-react";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";

export interface IndexItem<K extends string> {
  key: K;
  label: string;
  /** One line that says what is inside, in plain words. */
  about: string;
  icon: LucideIcon;
  /** How many wait there. Nothing is shown for none, unless the page asks for it (showZero). */
  count?: number;
  /** Only the super admin sees it. */
  onlyYou?: boolean;
}

export interface IndexGroup<K extends string> {
  label: string;
  items: IndexItem<K>[];
}

/**
 * The first screen of a page that holds many: every part by name, in groups, with a line that says
 * what it is for (owner, 2026-12-31). Each opens in the same page, at an address of its own.
 */
export function PageIndex<K extends string>({
  groups,
  searchOf,
  idOf,
  showZero,
  packed,
}: {
  groups: IndexGroup<K>[];
  searchOf: (key: K) => object;
  /** An id for each part's box, for a page that puts the focus back on the one that was open. */
  idOf?: (key: K) => string;
  /** Says 0 where nothing waits, in grey. */
  showZero?: boolean;
  /** Groups fill one column, then the next, so a short one leaves no gap beside a long one. */
  packed?: boolean;
}) {
  return (
    <div className={packed ? "-mb-5 gap-x-6 lg:columns-2" : "grid items-start gap-x-6 gap-y-5 lg:grid-cols-2"}>
      {groups
        .filter((g) => g.items.length > 0)
        .map((g) => (
          <section key={g.label} aria-label={g.label} className={cn(packed && "break-inside-avoid pb-5")}>
            <h2 className="mb-2 text-sm font-semibold">{g.label}</h2>
            <ul className="divide-y overflow-hidden rounded-xl border bg-card">
              {g.items.map(({ key, label, about, icon: Icon, count, onlyYou }) => (
                <li key={key}>
                  <Link
                    id={idOf?.(key)}
                    to="."
                    search={searchOf(key) as never}
                    className="flex min-h-14 items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm font-semibold">
                        {label}
                        {onlyYou && <Lock className="h-3.5 w-3.5 text-[#ff7a00]" aria-label="Only you" />}
                      </span>
                      <span className="block text-pretty text-xs text-muted-foreground">{about}</span>
                    </span>
                    {(!!count || (showZero && count === 0)) && (
                      <span
                        className={cn(
                          "rounded-full px-2 text-xs font-semibold leading-5 tabular-nums",
                          count ? "bg-[#ff7a00] text-white" : "bg-muted text-muted-foreground",
                        )}
                      >
                        {count}
                        <span className="sr-only"> waiting</span>
                      </span>
                    )}
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
    </div>
  );
}

/** Goes from one part to another without the first screen in between. */
export function PageSwitch<K extends string>({
  label,
  groups,
  value,
  onChange,
  children,
}: {
  label: string;
  groups: IndexGroup<K>[];
  value: K;
  onChange: (key: K) => void;
  /** The open part's name, when it is not one of the groups'. */
  children?: ReactNode;
}) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as K)}>
      <SelectTrigger aria-label={label} className="w-52">
        <SelectValue>{children}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {groups
          .filter((g) => g.items.length > 0)
          .map((g) => (
            <SelectGroup key={g.label}>
              <SelectLabel>{g.label}</SelectLabel>
              {g.items.map((i) => (
                <SelectItem key={i.key} value={i.key}>
                  {i.label}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
      </SelectContent>
    </Select>
  );
}
