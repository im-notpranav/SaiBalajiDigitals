import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Inbox, Settings2, X } from "lucide-react";
import { toast } from "sonner";
import {
  approveChatGroup,
  chatKeys,
  fetchChatGroups,
  rejectChatGroup,
  type ChatGroup,
} from "@/api/chat";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import { GroupDialog } from "./GroupDialogs";

/** Chat groups for the Admin: those waiting, then the ones in use. Never their messages. */
export function ChatGroupsReview({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const {
    data = [],
    isPending,
    error,
    refetch,
  } = useQuery({ queryKey: chatKeys.groups, queryFn: fetchChatGroups, refetchInterval: 60_000 });
  const [rejecting, setRejecting] = useState<ChatGroup | null>(null);
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const decide = useMutation({
    mutationFn: (d: { id: number; reason?: string }) =>
      d.reason ? rejectChatGroup(d.id, d.reason) : approveChatGroup(d.id),
    onSuccess: (_r, d) => {
      toast.success(d.reason ? "Group rejected" : "Group approved");
      setRejecting(null);
      setReason("");
    },
    onError: (e) => toast.error(friendlyError(e)),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["chat"] });
      onDone();
    },
  });
  if (isPending) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  const waiting = data.filter((g) => g.status === "PENDING");
  const active = data.filter((g) => g.status === "ACTIVE");

  return (
    <div className="grid gap-5">
      {!waiting.length ? (
        <EmptyState
          icon={Inbox}
          title="No group waiting"
          description="A new chat group asked for by staff shows here."
        />
      ) : (
        <ul className="grid gap-3">
          {waiting.map((g) => (
            <li key={g.id} className="surface-panel grid gap-3 p-4">
              <div>
                <h3 className="font-semibold">{g.name}</h3>
                <p className="text-sm text-muted-foreground">
                  Asked by {g.owner?.name ?? "someone who left"}
                  {g.owner && `, ${roleLabel(g.owner.role)}`}
                </p>
              </div>
              <p className="text-sm">
                <span className="font-medium">
                  {g.members.length} {g.members.length === 1 ? "member" : "members"}:{" "}
                </span>
                {g.members.map((m) => m.name).join(", ")}
              </p>
              {g.members.some((m) => m.role === "CLIENT") && (
                <p className="rounded-lg bg-warning/15 px-3 py-2 text-sm">
                  <span className="font-medium">Clients in this group: </span>
                  {g.members
                    .filter((m) => m.role === "CLIENT")
                    .map((m) => (m.client ? `${m.name} (${m.client})` : m.name))
                    .join(", ")}
                </p>
              )}
              {g.auto_roles.length > 0 && (
                <p className="text-sm">
                  <span className="font-medium">Joins by itself: </span>every{" "}
                  {g.auto_roles.map(roleLabel).join(", ")}
                </p>
              )}
              <div className="flex flex-wrap gap-2" data-actions>
                <Button disabled={decide.isPending} onClick={() => decide.mutate({ id: g.id })}>
                  <Check className="mr-1.5 h-4 w-4" aria-hidden /> Approve
                </Button>
                <Button
                  variant="outline"
                  disabled={decide.isPending}
                  onClick={() => setRejecting(g)}
                >
                  <X className="mr-1.5 h-4 w-4" aria-hidden /> Reject
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {active.length > 0 && (
        <section>
          <h3 className="mb-2 text-sm font-semibold text-muted-foreground">Groups in use</h3>
          <ul className="surface-panel divide-y p-0">
            {active.map((g) => (
              <li key={g.id}>
                <button
                  type="button"
                  onClick={() => setOpen(g.id)}
                  className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left hover:bg-muted/60"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{g.name}</span>
                    <span className="block truncate text-sm text-muted-foreground">
                      {g.owner?.name ?? "No owner"} · {g.members.length}{" "}
                      {g.members.length === 1 ? "member" : "members"}
                    </span>
                  </span>
                  <Settings2 className="h-4 w-4 text-muted-foreground" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {open !== null && (
        <GroupDialog id={open} onClose={() => setOpen(null)} onGone={() => setOpen(null)} />
      )}
      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject {rejecting?.name}?</DialogTitle>
            <DialogDescription>
              {rejecting?.owner?.name ?? "The person who asked"} is told the reason.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="reject-group">Reason</Label>
            <Textarea
              id="reject-group"
              maxLength={300}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRejecting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={reason.trim().length < 3 || decide.isPending}
              onClick={() => decide.mutate({ id: rejecting!.id, reason: reason.trim() })}
            >
              Reject
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
