import { useState, useEffect } from "react";
import { fetchProductionStaff } from "@/api/users";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { completeProduction } from "@/api/orders";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { friendlyError } from "@/lib/friendly-error";

export type CompleteRequest = { order_id: number; item_ids?: number[] }[];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Asks before the Production Manager marks work produced, then does it. `what` names the work
 * in the question ("ORD260021", "3 items on ORD260021", "5 orders"). Unassigned items need an explicit worker.
 */
export function ProductionCompleteDialog({
  request,
  what,
  onClose,
  onDone,
}: {
  request: CompleteRequest | null;
  what: string;
  onClose: () => void;
  onDone?: () => void;
}) {
  const queryClient = useQueryClient();
  const [reason,setReason] = useState("");
  const [worker,setWorker] = useState("");
  useEffect(() => { if (!request) { setReason(""); setWorker(""); } },[request]);
  const staff = useQuery({queryKey:["production-staff","confirm"],queryFn:fetchProductionStaff,enabled:!!request});
  const save = useMutation({
    mutationFn: (orders: CompleteRequest) => completeProduction(orders,reason.trim(),worker ? Number(worker) : undefined),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["orders"] });
      queryClient.invalidateQueries({ queryKey: ["prod-manager-dashboard"] });
      const notes = [
        res.skipped_unassigned ? plural(res.skipped_unassigned,"unassigned item") + " skipped." : "",
        res.skipped_flagged > 0 ? `${plural(res.skipped_flagged, "flagged item")} left for the admin.` : "",
        res.skipped_orders > 0 ? `${plural(res.skipped_orders, "order")} already past production.` : "",
      ].filter(Boolean);
      toast.success(
        res.items === 0 ? "Nothing left to mark complete." : `Marked ${plural(res.items, "item")} complete.`,
        { description: notes.join(" ") || undefined },
      );
      onDone?.();
      onClose();
    },
    onError: (err: unknown) => {
      const e = err as { response?: { data?: { message?: string } }; message?: string } | null;
      toast.error("Could not mark complete", { description: friendlyError(e) });
    },
  });

  return (
    <AlertDialog open={request !== null} onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Mark {what} complete?</AlertDialogTitle>
          <AlertDialogDescription>
            Confirm that the assigned operators performed this work. Correct assignments first if needed. Flagged items stay on hold.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <label className="text-sm">Who performed any unassigned work?
          <select className="mt-1 block w-full rounded-md border bg-background p-2" value={worker} onChange={e=>setWorker(e.target.value)}>
            <option value="">Skip unassigned items</option>
            {staff.data?.users.map(u=><option key={u.id} value={u.id}>{u.name} ({u.username})</option>)}
          </select>
        </label>
        <label className="text-sm">Reason for supervisor confirmation
          <textarea className="mt-1 block w-full rounded-md border bg-background p-2" maxLength={500} required value={reason} onChange={e=>setReason(e.target.value)}/>
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={save.isPending}>Cancel</AlertDialogCancel>
          <Button onClick={() => request && save.mutate(request)} disabled={save.isPending || !reason.trim()}>
            {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
            Mark complete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
