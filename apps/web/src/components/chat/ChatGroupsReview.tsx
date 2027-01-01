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
import { AnswerDialog, answered, SendBackButton, type Answer } from "@/components/approvals/AnswerDialog";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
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
  const [answering, setAnswering] = useState<{ g: ChatGroup; how: Answer } | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const decide = useMutation({
    mutationFn: (d: { g: ChatGroup; how?: Answer; reason?: string }) =>
      d.how ? rejectChatGroup(d.g.id, d.reason!, d.how === "back") : approveChatGroup(d.g.id),
    onSuccess: (_r, d) => {
      toast.success(d.how ? answered(d.how, d.g.owner?.name) : "Group approved");
      setAnswering(null);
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
                <Button disabled={decide.isPending} onClick={() => decide.mutate({ g })}>
                  <Check className="mr-1.5 h-4 w-4" aria-hidden /> Approve
                </Button>
                <SendBackButton disabled={decide.isPending} onClick={() => setAnswering({ g, how: "back" })} />
                <Button
                  variant="outline"
                  disabled={decide.isPending}
                  onClick={() => setAnswering({ g, how: "reject" })}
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
      {answering && (
        <AnswerDialog how={answering.how} what={answering.g.name} who={answering.g.owner?.name} busy={decide.isPending} onSend={(reason) => decide.mutate({ ...answering, reason })} onClose={() => setAnswering(null)} />
      )}
    </div>
  );
}
