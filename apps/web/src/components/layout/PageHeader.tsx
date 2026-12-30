import { createContext, useContext, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

interface Crumb {
  label: string;
  to?: string;
}

interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  crumbs?: Crumb[];
  actions?: ReactNode;
  /** A small help button beside the title (DashboardGuide). */
  help?: ReactNode;
  className?: string;
}

const Embedded = createContext(false);

/** A whole page shown as a tab of another one: its header shrinks to the description and buttons. */
export function EmbeddedPage({ children }: { children: ReactNode }) {
  return <Embedded.Provider value>{children}</Embedded.Provider>;
}

export function PageHeader({ title, description, crumbs = [], actions, help, className }: PageHeaderProps) {
  if (useContext(Embedded)) {
    return (
      <div className={cn("mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between", className)}>
        <h2 className="sr-only">{title}</h2>
        <p className="min-w-0 text-sm text-muted-foreground">{description}</p>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2 sm:max-w-[65%] sm:justify-end">{actions}</div>}
      </div>
    );
  }
  // The way back up. Crumbs that lead nowhere only repeat the menu and the title, so a page with
  // no parent to go back to shows none (owner, 2026-12-30).
  const trail = crumbs.some((c) => c.to) ? crumbs : [];
  return (
    <div className={cn("mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between", className)}>
      <div className="min-w-0">
        {trail.length > 0 && (
          <nav aria-label="Breadcrumb" className="mb-1 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs text-muted-foreground">
            {trail.map((c, i) => (
              <span key={i} className="flex min-w-0 items-center gap-1">
                {i > 0 && <ChevronRight className="h-3 w-3 shrink-0" aria-hidden />}
                {c.to ? (
                  <Link to={c.to} className="-mx-1 -my-1.5 rounded px-1 py-1.5 font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {c.label}
                  </Link>
                ) : (
                  <span>{c.label}</span>
                )}
              </span>
            ))}
          </nav>
        )}
        <div className="flex items-center gap-1.5">
          <h1 className="min-w-0 text-balance break-words text-xl font-bold tracking-tight sm:text-2xl">{title}</h1>
          {help}
        </div>
        {description && <p className="mt-0.5 max-w-prose text-pretty text-sm text-muted-foreground">{description}</p>}
      </div>
      {/* Beside the title from `sm`, at most 65% of the row: several buttons (a tablet, a
          folded-out Fold) wrap onto a second line instead of running off the screen. */}
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:max-w-[65%] sm:justify-end">{actions}</div>
      )}
    </div>
  );
}
