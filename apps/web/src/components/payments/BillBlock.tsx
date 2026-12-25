import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileWarning } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/api/client";
import { friendlyError } from "@/lib/friendly-error";
import { formatRupees, roleLabel } from "@/api/payments";

/**
 * Payment bill block (role review D11). Field staff paid on two orders with no bill for
 * either, or with one bill waiting more than 21 days, cannot be paid again until a bill is
 * uploaded, whoever asks, unless the admin allows one more. An order has no limit of its own.
 */

export interface WaitingBill {
  id: number;
  order_no: string;
  amount: number;
  paid_at: string | null;
  days: number;
}
export interface BillBlock {
  blocked: boolean;
  reason: string | null;
  waiting: WaitingBill[];
  pass: boolean;
}

export const fetchMyBillBlock = () => apiFetch<BillBlock>("/payment-requests/bill-block");
const fetchBlockedUsers = () =>
  apiFetch<{ users: (BillBlock & { user: { id: number; name: string; role: string } })[] }>(
    "/payment-requests/bill-block/users",
  );
const allowOneMore = (userId: number) =>
  apiFetch<{ ok: true }>(`/payment-requests/bill-block/${userId}/allow`, {
    method: "POST",
    data: {},
  });

const daysText = (d: number) => (d === 1 ? "1 day" : `${d} days`);

/** The requester's own block, above their list. Returns whether "New request" is held back. */
export function useMyBillBlock() {
  const { data } = useQuery({
    queryKey: ["payment-requests", "bill-block"],
    queryFn: fetchMyBillBlock,
  });
  return { block: data, held: !!data?.blocked && !data.pass };
}

export function MyBillBlockBanner({
  block,
  onOpen,
}: {
  block: BillBlock | undefined;
  onOpen: (id: number) => void;
}) {
  if (!block?.blocked) return null;
  return (
    <div className="mb-4 rounded-xl border border-destructive/40 bg-destructive/5 px-3 py-3 text-sm">
      <div className="flex items-start gap-2">
        <FileWarning className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
        <div className="min-w-0">
          <div className="font-medium">
            {block.pass
              ? "The admin allowed you one more request."
              : "New requests are on hold until you upload bills."}
          </div>
          <div className="text-muted-foreground">{block.reason}</div>
          <div className="mt-2 flex flex-wrap gap-2">
            {block.waiting.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => onOpen(w.id)}
                className="rounded-lg border bg-background px-2 py-1 text-xs hover:bg-muted"
              >
                <span className="font-mono font-semibold">{w.order_no}</span> ·{" "}
                {formatRupees(w.amount)} · paid {daysText(w.days)} ago
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The Admin's list of blocked requesters, each with "Allow one more". Nothing shows when none are blocked. */
export function BlockedRequesters() {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ["payment-requests", "bill-block", "users"],
    queryFn: fetchBlockedUsers,
  });
  const allow = useMutation({
    mutationFn: allowOneMore,
    onSuccess: () => {
      toast.success("They can raise one more request");
      qc.invalidateQueries({ queryKey: ["payment-requests", "bill-block"] });
    },
    onError: (err) => toast.error("Couldn't allow it", { description: friendlyError(err) }),
  });
  const users = data?.users ?? [];
  if (users.length === 0) return null;
  return (
    <div className="surface-panel mb-4 p-4">
      <div className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <FileWarning className="h-4 w-4 text-destructive" /> Held for missing bills
      </div>
      <p className="mb-3 text-xs text-muted-foreground">
        These people cannot be paid again until they upload the bills for requests already paid.
        You can allow one more.
      </p>
      <div className="grid gap-2">
        {users.map((u) => (
          <div
            key={u.user.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2"
          >
            <div className="min-w-0 text-sm">
              <span className="font-medium">{u.user.name}</span>
              <span className="ml-2 text-xs text-muted-foreground">{roleLabel(u.user.role)}</span>
              <div className="text-xs text-muted-foreground">
                {u.waiting.length} waiting on bills · oldest paid{" "}
                {daysText(u.waiting[0]?.days ?? 0)} ago
              </div>
            </div>
            {u.pass ? (
              <span className="text-xs text-muted-foreground">One more allowed</span>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="rounded-lg"
                disabled={allow.isPending}
                onClick={() => allow.mutate(u.user.id)}
              >
                Allow one more
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
