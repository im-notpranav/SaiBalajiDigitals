import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  CalendarIcon,
  ChevronDown,
  ChevronRight,
  Clock,
  HelpCircle,
  Info,
  X,
} from "lucide-react";
import { differenceInCalendarDays, format, isToday, parseISO, subDays } from "date-fns";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { DateRange as PickedRange } from "react-day-picker";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * The pieces every role's dashboard is built from, so a number, a colour or a date filter
 * means the same thing on each of them.
 */

/* ------------------------------------------------------------------ waiting time */

export interface AgingThresholds {
  /** Amber above this many working days. */
  warn: number;
  /** Red above this many working days. */
  severe: number;
}

export const STAGE_AGING: AgingThresholds = { warn: 3, severe: 7 };

export function agingLevel(days: number, t: AgingThresholds = STAGE_AGING) {
  if (days > t.severe) return "severe" as const;
  if (days > t.warn) return "warning" as const;
  return "normal" as const;
}

/** Days waiting. Icon as well as colour, so the level doesn't rest on colour alone. */
export function AgingBadge({ days, thresholds }: { days: number; thresholds?: AgingThresholds }) {
  const level = agingLevel(days, thresholds);
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1 font-mono text-[11px]",
        level === "severe" && "border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400",
        level === "warning" && "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
        level === "normal" && "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
      )}
    >
      {level === "severe" && <AlertTriangle className="h-3 w-3" aria-hidden />}
      {level === "warning" && <Clock className="h-3 w-3" aria-hidden />}
      {days}D
      <span className="sr-only"> working days</span>
    </Badge>
  );
}

/** Says what the badge colours mean, next to any table that uses them. */
export function AgingLegend({
  thresholds = STAGE_AGING,
  className,
}: {
  thresholds?: AgingThresholds;
  className?: string;
}) {
  return (
    <p className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground", className)}>
      <span>Working days, Sundays not counted:</span>
      <span className="inline-flex items-center gap-1">
        <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden /> up to {thresholds.warn} is fine
      </span>
      <span className="inline-flex items-center gap-1">
        <Clock className="h-3 w-3 text-amber-600" aria-hidden /> {thresholds.warn + 1}–{thresholds.severe} is getting late
      </span>
      <span className="inline-flex items-center gap-1">
        <AlertTriangle className="h-3 w-3 text-red-600" aria-hidden /> over {thresholds.severe} needs action
      </span>
    </p>
  );
}

/* ------------------------------------------------------------------ date range */

export interface DateRange {
  from: Date;
  to: Date;
}

/** A rolling window, not the calendar month: an order dated last month can still be in flight. `start` is a range a link carries (YYYY-MM-DD). */
export function useDateRange(days = 90, start?: { from?: string; to?: string }) {
  const [range, setRange] = useState<DateRange>(() => {
    const now = new Date();
    if (start?.from && start.to) return { from: parseISO(start.from), to: parseISO(start.to) };
    return { from: subDays(now, days), to: now };
  });
  return {
    range,
    setRange,
    from: format(range.from, "yyyy-MM-dd"),
    to: format(range.to, "yyyy-MM-dd"),
    widen: () => {
      const now = new Date();
      setRange({ from: subDays(now, 365), to: now });
    },
  };
}

const PRESETS = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "12 months" },
];

/**
 * Which orders the page counts, by order date: one button that says the range, with the usual
 * ranges and a calendar behind it. The page changes once both ends are picked.
 */
export function DateRangeControl({
  range,
  onChange,
  className,
}: {
  range: DateRange;
  onChange: (next: DateRange) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PickedRange | undefined>();
  const span = differenceInCalendarDays(range.to, range.from);
  const preset = isToday(range.to) ? PRESETS.find((p) => p.days === span) : undefined;
  const dates = `${format(range.from, "dd MMM yyyy")} – ${format(range.to, "dd MMM yyyy")}`;
  const choose = (next: DateRange) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setDraft(undefined);
        setOpen(o);
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" className={cn("gap-2 rounded-xl", className)} title={dates} aria-label={`Orders dated ${dates}. Change`}>
          <CalendarIcon className="h-4 w-4 text-primary" aria-hidden />
          {preset ? `Last ${preset.label}` : dates}
          <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto max-w-[calc(100vw-1rem)] p-0" align="end">
        <div className="flex gap-1 border-b p-2" role="group" aria-label="Usual ranges">
          {PRESETS.map((p) => (
            <button
              key={p.days}
              type="button"
              aria-pressed={p === preset}
              onClick={() => {
                const now = new Date();
                choose({ from: subDays(now, p.days), to: now });
              }}
              className={cn(
                "h-9 flex-1 whitespace-nowrap rounded-lg px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                p === preset ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted",
              )}
            >
              {p.label}
            </button>
          ))}
        </div>
        <p className="px-3 pt-2 text-xs text-muted-foreground">{draft?.from ? "Now pick the last day." : "Or pick the first and last order date."}</p>
        <Calendar
          mode="range"
          selected={draft ?? range}
          defaultMonth={range.to}
          onSelect={(_, day) => {
            if (!draft?.from) return setDraft({ from: day, to: undefined });
            choose(day < draft.from ? { from: day, to: draft.from } : { from: draft.from, to: day });
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/* ------------------------------------------------------------------ explaining the page */

/** A short, plain explanation of the page behind a small help button, for the page's title. */
export function DashboardGuide({ title = "How to read this page", children }: { title?: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={title}
          title={title}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <HelpCircle className="h-4.5 w-4.5" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={12} className="max-h-[70dvh] w-[min(28rem,calc(100vw-1.5rem))] overflow-y-auto p-4 text-sm">
        <p className="mb-2 font-semibold">{title}</p>
        <div className="grid gap-2 text-pretty text-muted-foreground [&_strong]:font-semibold [&_strong]:text-foreground">{children}</div>
      </PopoverContent>
    </Popover>
  );
}

/** A section heading with a sentence saying what the section shows. */
export function SectionHeading({
  title,
  description,
  action,
  id,
  className,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  id?: string;
  className?: string;
}) {
  return (
    <div className={cn("mb-3 flex flex-wrap items-end justify-between gap-2", className)}>
      <div className="min-w-0">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {description && <p className="text-[13px] text-muted-foreground">{description}</p>}
      </div>
      {action}
    </div>
  );
}

/* ------------------------------------------------------------------ what needs doing */

export interface AttentionItem {
  key: string;
  tone: "danger" | "warning" | "info";
  title: string;
  detail: string;
  cta: string;
  to?: string;
  search?: Record<string, unknown>;
  onClick?: () => void;
}

const TONES = {
  danger: { icon: AlertTriangle, mark: "bg-destructive/12 text-destructive" },
  warning: { icon: Clock, mark: "bg-brand-orange/20 text-orange-600 dark:text-brand-orange" },
  info: { icon: Info, mark: "bg-primary/12 text-primary" },
};

/** The dashboard's first answer: what wants doing, each row going straight to where it gets done. */
export function AttentionList({ items, className }: { items: AttentionItem[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <section aria-label="Needs your attention" className={cn("divide-y overflow-hidden rounded-xl border bg-card", className)}>
      {items.map((item) => {
        const tone = TONES[item.tone];
        const Icon = tone.icon;
        const row =
          "group flex w-full min-h-14 items-center gap-3 px-3.5 py-2 text-left text-sm transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
        const inner = (
          <>
            <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", tone.mark)}>
              <Icon className="h-4 w-4" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="font-semibold">{item.title}</span>
              <span className="block text-xs text-muted-foreground">{item.detail}</span>
            </span>
            <span className="flex items-center gap-1 whitespace-nowrap text-xs font-medium text-primary">
              <span className="hidden sm:inline">{item.cta}</span> <ChevronRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
            </span>
          </>
        );
        return item.to ? (
          <Link key={item.key} to={item.to} search={item.search as never} className={row}>
            {inner}
          </Link>
        ) : (
          <button key={item.key} type="button" onClick={item.onClick} className={row}>
            {inner}
          </button>
        );
      })}
    </section>
  );
}

/* ------------------------------------------------------------------ small helpers */

/** Tell someone what a list is narrowed to, and let them drop it. */
export function FilterChip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 py-0.5 pl-3 pr-1 text-xs font-medium text-primary">
      {label}
      <button
        type="button"
        onClick={onClear}
        aria-label={`Clear filter: ${label}`}
        className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="h-3.5 w-3.5" aria-hidden />
      </button>
    </span>
  );
}

/**
 * A wide table's scroller. Focusable, so it can be scrolled from the keyboard too. Relative, so
 * screen-reader-only text inside the table is clipped with it and can't widen the whole page.
 */
export function ScrollTable({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="relative overflow-x-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {children}
    </div>
  );
}

/** Bring a section of the page into view, without the glide for people who asked for less motion. */
export function scrollToSection(id: string) {
  requestAnimationFrame(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.getElementById(id)?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  });
}

const wholeRupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

export function formatCurrency(n: number) {
  return wholeRupees.format(n);
}
