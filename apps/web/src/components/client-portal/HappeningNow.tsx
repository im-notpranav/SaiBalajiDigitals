import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Hammer, Printer } from "lucide-react";
import { fetchHappeningNow } from "@/api/clientPortal";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const SHOWN = 6;

/** The client's stores being printed for or fitted today (owner, 2026-12-30). Not shown when there are none. */
export function HappeningNow() {
  const [all, setAll] = useState(false);
  const { data } = useQuery({ queryKey: ["client-portal", "now"], queryFn: fetchHappeningNow, refetchInterval: 120_000 });
  const stores = data?.stores ?? [];
  if (!stores.length) return null;
  return (
    <section className="space-y-2" aria-labelledby="happening-now">
      <h2 id="happening-now" className="text-sm font-semibold">
        Happening now
      </h2>
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {(all ? stores : stores.slice(0, SHOWN)).map((s) => {
          const printing = s.work === "Printing now";
          const Icon = printing ? Printer : Hammer;
          return (
            <li key={s.id}>
              <Link to="/client/orders" search={{ open: s.order_id }} className="surface-panel flex h-full items-center gap-3 p-3 hover:bg-muted/40">
                <span className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", printing ? "bg-info/15 text-info" : "bg-brand-orange/20 text-orange-600 dark:text-brand-orange")}>
                  <Icon className="h-4 w-4" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {s.store_name}, {s.location}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {s.work} · {s.order_no}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {stores.length > SHOWN && (
        <Button size="sm" variant="ghost" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${stores.length}`}
        </Button>
      )}
    </section>
  );
}
