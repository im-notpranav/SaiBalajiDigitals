import { lazy, Suspense, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";

// Loaded on the first press: the dashboards carry only the button.
const JobDialog = lazy(() => import("./JobDialog").then((m) => ({ default: m.JobDialog })));

/** "Give A Job" for the Admin and the Accountant, on their dashboards and the day sheet (owner, 2027-01-02). `to` is ticked to begin with. */
export function GiveJobButton({ to = [], day }: { to?: number[]; day: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button className="bg-brand-orange text-white hover:bg-brand-orange/90" onClick={() => setOpen(true)}>
        <UserPlus aria-hidden /> Give a Job
      </Button>
      {open && (
        <Suspense fallback={null}>
          <JobDialog form={{ give: to }} day={day} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); void qc.invalidateQueries({ queryKey: ["day-sheets"] }); }} />
        </Suspense>
      )}
    </>
  );
}
