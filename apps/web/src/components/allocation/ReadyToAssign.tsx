import { ClientName } from "@/components/common/ClientName";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PackageCheck, UserPlus } from "lucide-react";
import { fetchProductionTracker } from "@/components/production/ProductionTracker";
import { AgingBadge, STAGE_AGING } from "@/components/dashboard/DashboardBits";
import { Button } from "@/components/ui/button";

const SHOW = 6;

/**
 * Orders that production has finished and no field team is booked for yet (change list
 * 2026-12-12, A1), each with an Assign team shortcut. Shown on the managers' Daily Board and
 * Weekly Grid, where the next job gets booked. Reads the Production Tracker's data, so it
 * shows nothing when there is nothing waiting or the tracker cannot be read.
 */
export function ReadyToAssign({ onAssign }: { onAssign: (orderNo: string) => void }) {
  const { data } = useQuery({
    queryKey: ["production-tracker"],
    queryFn: fetchProductionTracker,
    refetchInterval: 60_000,
  });
  const [all, setAll] = useState(false);
  const waiting = (data?.orders ?? []).filter(
    (o) => o.stage === "READY" && o.open_jobs === 0 && !o.on_hold,
  );
  if (waiting.length === 0) return null;
  const shown = all ? waiting : waiting.slice(0, SHOW);

  return (
    <section aria-labelledby="ready-to-assign" className="surface-panel mb-4 p-3 sm:p-4">
      <div className="mb-2 flex items-center gap-2">
        <PackageCheck className="h-4 w-4 text-violet-600 dark:text-violet-400" aria-hidden />
        <h2 id="ready-to-assign" className="text-sm font-semibold">
          Ready, no team yet <span className="text-muted-foreground">({waiting.length})</span>
        </h2>
      </div>
      <ul className="divide-y">
        {shown.map((o) => (
          <li key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm">
                <span className="font-mono text-xs font-semibold">{o.order_no}</span> ·{" "}
                <ClientName name={o.client_name} />
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {o.locations || "No location"} · {o.stores_total - o.stores_installed} store
                {o.stores_total - o.stores_installed === 1 ? "" : "s"} to install
              </div>
            </div>
            {o.days != null && <AgingBadge days={o.days} thresholds={STAGE_AGING} />}
            <Button
              size="sm"
              variant="outline"
              className="h-8 rounded-lg"
              aria-label={`Assign a team to ${o.order_no}`}
              onClick={() => onAssign(o.order_no)}
            >
              <UserPlus className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Assign team
            </Button>
          </li>
        ))}
      </ul>
      {waiting.length > SHOW && (
        <Button variant="ghost" size="sm" className="mt-1" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${waiting.length}`}
        </Button>
      )}
    </section>
  );
}
