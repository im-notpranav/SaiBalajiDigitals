import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Mail } from "lucide-react";
import { fetchStatements, type StatementClient } from "@/api/emails";
import { ClientName } from "@/components/common/ClientName";
import { SendEmailDialog } from "@/components/common/SendEmailDialog";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { inr } from "@/lib/format";

/** Picks a client with unpaid invoices, then emails them the statement. */
export function StatementButton() {
  const [open, setOpen] = useState(false);
  const [client, setClient] = useState<StatementClient | null>(null);
  return (
    <>
      <Button variant="outline" className="rounded-xl" onClick={() => setOpen(true)}>
        <Mail aria-hidden /> Email statement
      </Button>
      {open && <PickClient onClose={() => setOpen(false)} onPick={(c) => { setOpen(false); setClient(c); }} />}
      {client && <SendEmailDialog about={{ kind: "statement", id: client.client_id }} title="Email statement of unpaid invoices" onClose={() => setClient(null)} />}
    </>
  );
}

function PickClient({ onClose, onPick }: { onClose: () => void; onPick: (c: StatementClient) => void }) {
  const { data, error, refetch } = useQuery({ queryKey: ["emails", "statements"], queryFn: fetchStatements });
  const [q, setQ] = useState("");
  const rows = (data?.clients ?? []).filter((c) => c.client_name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Email a statement</DialogTitle>
          <DialogDescription>Pick the client. You check the email before it goes.</DialogDescription>
        </DialogHeader>
        {!data ? (
          error ? <ErrorState bare title="Couldn't load the clients" error={error} onRetry={() => refetch()} /> : <LoadingState bare label="Loading clients…" />
        ) : !data.clients.length ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No client has an unpaid invoice.</p>
        ) : (
          <>
            <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search client" aria-label="Search client" />
            <ul className="min-h-0 flex-1 divide-y overflow-y-auto rounded-lg border">
              {rows.length === 0 && <li className="p-6 text-center text-sm text-muted-foreground">No client matches.</li>}
              {rows.map((c) => (
                <li key={c.client_id}>
                  <button type="button" onClick={() => onPick(c)} className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm hover:bg-blue-500/5 focus-visible:bg-blue-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className="min-w-0">
                      <span className="block font-medium"><ClientName name={c.client_name} /></span>
                      <span className="block text-xs text-muted-foreground">
                        {c.bills} {c.bills === 1 ? "invoice" : "invoices"}
                        {c.last_sent_at && ` · Last sent ${format(new Date(c.last_sent_at), "dd MMM yyyy")}`}
                        {!c.has_email && <span className="text-orange-600 dark:text-orange-400"> · No email saved</span>}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block font-semibold tabular-nums">{inr(c.total)}</span>
                      {c.overdue > 0 && <span className="block text-xs tabular-nums text-orange-600 dark:text-orange-400">{inr(c.overdue)} overdue</span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
