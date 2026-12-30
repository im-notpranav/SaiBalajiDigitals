import { Link } from "@tanstack/react-router";
import { motion } from "framer-motion";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LucideIcon } from "lucide-react";

interface KpiCardProps {
  label: string;
  value: string | number;
  hint?: string;
  icon?: LucideIcon;
  trend?: { value: string; positive?: boolean };
  accent?: "primary" | "success" | "warning" | "info" | "orange";
  delay?: number;
  /** Makes the whole card a link to the page behind the number. */
  to?: string;
  search?: Record<string, unknown>;
  /** Makes the whole card a button, for a number whose detail is on the same page. */
  onClick?: () => void;
  /** What clicking does, in a few words: read on pointing at the card, and by a screen reader. */
  cta?: string;
}

const accents = {
  primary: "bg-primary/12 text-primary",
  success: "bg-success/15 text-success",
  warning: "bg-warning/20 text-amber-600 dark:text-warning",
  info: "bg-info/15 text-info",
  orange: "bg-brand-orange/20 text-orange-600 dark:text-brand-orange",
};

// Average advance of a ₹-formatted figure's glyphs in bold Inter, in ems (commas are
// narrow, digits wide). Measured ~0.52; the slack keeps it inside the card if Inter
// hasn't loaded and a wider system font stands in.
const GLYPH_EM = 0.58;

export function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  trend,
  accent = "primary",
  delay = 0,
  to,
  search,
  onClick,
  cta,
}: KpiCardProps) {
  const text = String(value);
  // Shrink the figure to fit the card's width. A five-across row leaves ~140px per
  // card, and ₹1,23,45,678 at full size is ~200px — truncating it hid the very number
  // the card exists to show. 100cqi is the value row's own width; the size is capped
  // at the design size (1.375rem phone, 1.5rem sm+) so short values look unchanged.
  const fontSize = `min(var(--kpi-max), calc(100cqi / ${Math.max(text.length, 1) * GLYPH_EM}))`;
  const interactive = !!to || !!onClick;

  const body = (
    <>
      <div className="flex items-center gap-2">
        {Icon && (
          <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-lg", accents[accent])}>
            <Icon className="h-4 w-4" aria-hidden />
          </span>
        )}
        <span className="min-w-0 flex-1 text-[13px] font-medium leading-tight text-muted-foreground">{label}</span>
        {interactive && (
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60 transition-[color,transform] group-hover:translate-x-0.5 group-hover:text-primary" aria-hidden />
        )}
      </div>
      {/* The value gets the full card width, not the column beside the icon. */}
      <div className="mt-2 [container-type:inline-size] [--kpi-max:1.375rem] sm:[--kpi-max:1.5rem]">
        <div
          className="whitespace-nowrap font-bold leading-tight tabular-nums tracking-tight text-foreground"
          style={{ fontSize }}
          title={text}
        >
          {value}
        </div>
      </div>
      {(hint || trend) && (
        <div className="mt-0.5 text-xs text-muted-foreground">
          {trend && (
            <span className={cn("font-medium", trend.positive ? "text-success" : "text-destructive")}>
              {trend.value} vs last period{hint ? " · " : ""}
            </span>
          )}
          {hint}
        </div>
      )}
      {interactive && <span className="sr-only">{cta ?? "View"}</span>}
    </>
  );

  const className = cn(
    "group relative flex h-full w-full flex-col rounded-xl border bg-card p-3.5 text-left transition-[border-color,box-shadow]",
    // Only something that can be clicked may look as if it can be.
    interactive &&
      "cursor-pointer hover:border-primary/40 hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
  );

  return (
    <motion.div
      initial={false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5, delay, ease: [0.22, 1, 0.36, 1] }}
      className="h-full"
    >
      {to ? (
        <Link to={to} search={search as never} title={cta} className={className}>
          {body}
        </Link>
      ) : onClick ? (
        <button type="button" onClick={onClick} title={cta} className={className}>
          {body}
        </button>
      ) : (
        <div className={className}>{body}</div>
      )}
    </motion.div>
  );
}
