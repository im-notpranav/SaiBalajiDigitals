import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { PencilLine } from "lucide-react";
import { toast } from "sonner";
import { LowRatesAgain, RateCardAgain, WordsAgain } from "./SentBackForms";
import { SentBackNote } from "./SentBackNote";
import { RequestDialog } from "@/components/allocation/CustomJobs";
import { RequestLeaveDialog } from "@/components/allocation/FieldTimeOff";
import { AttendanceAgain } from "@/components/attendance/Requests";
import { CreditNoteAgain } from "@/components/billing/CreditNotes";
import { ClaimAgain } from "@/components/billing/PaymentClaims";
import { NewGroupDialog } from "@/components/chat/GroupDialogs";
import { ClientName } from "@/components/common/ClientName";
import { AskLeave } from "@/components/csm/Leaves";
import { AskDay } from "@/components/csm/MyDays";
import { RequestNameDialog } from "@/components/orders/AutocompleteComboboxes";
import { AskDialog } from "@/components/orders/LumpSum";
import { ChangeAgain } from "@/components/orders/RequestChange";
import { BankDialog } from "@/components/payments/Banks";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { dropSentBack, refreshSentBack, useSentBack, type Again, type SentBack } from "@/api/sentBack";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";

/** A change to saved lines is made on the order form itself. */
const onOrderForm = (b: SentBack) => b.source === "change" && (b.ask?.kind === "LINE_EDIT" || b.ask?.kind === "RATE_CHANGE");

/** The form each was asked on, filled in with what was asked. */
function AgainForm({ back, onClose }: { back: Again; onClose: () => void }) {
  const admin = useAuth().user?.role === "ADMIN";
  switch (back.source) {
    case "change":
      return back.ask.kind === "REOPEN" || back.ask.kind === "CANCEL_ORDER" ? <WordsAgain back={back} onClose={onClose} /> : <ChangeAgain back={back} onClose={onClose} />;
    case "adjustment":
    case "line_remark":
      return <ChangeAgain back={back} onClose={onClose} />;
    case "client_access":
    case "order_block":
    case "close_short":
    case "overtime":
      return <WordsAgain back={back} onClose={onClose} />;
    case "low_rate":
      return <LowRatesAgain back={back} onClose={onClose} />;
    case "rate_card":
      return <RateCardAgain back={back} onClose={onClose} />;
    case "name":
      return <RequestNameDialog kind={back.ask.kind} open initialName={back.ask.name} back={back} onOpenChange={(o) => !o && onClose()} />;
    case "lump_sum":
      return <AskDialog open admin={admin} back={back} onClose={onClose} />;
    case "credit_note":
      return <CreditNoteAgain back={back} onClose={onClose} />;
    case "payment_claim":
      return <ClaimAgain back={back} onClose={onClose} />;
    case "csm_day":
      return <AskDay kind={back.ask.kind} back={back} onClose={onClose} />;
    case "csm_leave":
      return <AskLeave back={back} onClose={onClose} />;
    case "leave":
      return <RequestLeaveDialog open back={back} onClose={onClose} />;
    case "attendance":
      return <AttendanceAgain back={back} onClose={onClose} />;
    case "custom_job":
      return <RequestDialog open back={back} onClose={onClose} />;
    case "chat_group":
      return <NewGroupDialog back={back} onClose={onClose} onMade={onClose} />;
    case "bank":
      return <BankDialog bank={null} admin={admin} back={back} onClose={onClose} />;
  }
}

/**
 * What the approver sent back to this person, above their other requests (owner, 2027-01-01): what to
 * correct, and the form to correct it on. `open` is the one a notification or Pending Tasks names.
 */
export function SentBackList({ open, onOpen }: { open?: number; onOpen: (id?: number) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data, isFetchedAfterMount } = useSentBack();
  // Held while its form is open: once it is sent again it leaves the list.
  const [held, setHeld] = useState<Again | null>(null);
  const drop = useMutation({
    mutationFn: dropSentBack,
    onSuccess: () => toast.success("Removed. Nobody is asked again."),
    onError: (e) => toast.error("Not removed", { description: friendlyError(e) }),
    onSettled: () => refreshSentBack(qc),
  });
  const rows = data?.returns ?? [];
  const named = rows.find((r) => r.id === open);
  // Named by a notification or Pending Tasks: one corrected on the order form goes straight there, and
  // one that can only be dropped is brought into view.
  const going = named?.ask && onOrderForm(named) ? named : undefined;
  const [goingId, goingOrder] = [going?.id, going?.order?.id];
  const stuckId = named && !named.ask ? named.id : undefined;
  useEffect(() => {
    if (goingId && goingOrder) void navigate({ to: "/employee/edit-order/$id", params: { id: String(goingOrder) }, search: { return: goingId }, replace: true });
  }, [goingId, goingOrder, navigate]);
  useEffect(() => {
    if (stuckId) document.getElementById(`sent-back-${stuckId}`)?.scrollIntoView({ block: "center" });
  }, [stuckId]);
  const correct = (b: Again) => {
    if (onOrderForm(b)) void navigate({ to: "/employee/edit-order/$id", params: { id: String(b.order!.id) }, search: { return: b.id } });
    else {
      setHeld(b);
      onOpen(b.id);
    }
  };
  const close = () => {
    setHeld(null);
    onOpen(undefined);
    refreshSentBack(qc);
  };
  const shown = held ?? (named?.ask && !onOrderForm(named) ? (named as Again) : null);

  return (
    <>
      {open && !named && !held && isFetchedAfterMount && <p role="status" className="mb-3 rounded-md border bg-muted/40 px-3 py-2 text-sm">That request was already sent again or dropped.</p>}
      {rows.length > 0 && (
        <section aria-label="Sent back to you" className="mb-4">
          <h2 className="mb-2 text-sm font-semibold">Sent back to you <span className="tabular-nums text-orange-700 dark:text-orange-400">{rows.length}</span></h2>
          <ul className="grid gap-2">
            {rows.map((b) => (
              <li key={b.id} id={`sent-back-${b.id}`} className={cn("surface-panel grid gap-3 border-orange-500/50 p-3 sm:p-4", b.id === open && "ring-2 ring-orange-500")}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{b.label}</Badge>
                  <span className="font-semibold">{b.title}</span>
                  {b.client && b.client !== b.title && <span className="text-sm text-muted-foreground"><ClientName name={b.client} /></span>}
                  <span className="text-xs text-muted-foreground">{format(new Date(b.returned_at), "dd MMM yyyy, HH:mm")}</span>
                </div>
                <SentBackNote back={b} asked />
                <div className="flex flex-wrap gap-2">
                  {b.ask && <Button size="sm" onClick={() => correct(b as Again)}><PencilLine className="mr-1.5 h-4 w-4" aria-hidden /> Correct and send again</Button>}
                  <Button size="sm" variant="outline" disabled={drop.isPending} onClick={() => askConfirm(`Remove this request? ${b.title} is not asked for again.`) && drop.mutate(b.id)}>No longer needed</Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {shown && <AgainForm key={shown.id} back={shown} onClose={close} />}
    </>
  );
}
