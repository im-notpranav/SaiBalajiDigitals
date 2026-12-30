import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, Paperclip, RotateCw, Search } from "lucide-react";
import { toast } from "sonner";
import { EMAIL_STATUS_LABELS, fetchEmailLog, retryEmail, type EmailStatus } from "@/api/emails";
import { formatWhen } from "@/api/payments";
import { PageHeader } from "@/components/layout/PageHeader";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_portal/admin/emails")({
  head: () => ({ meta: [{ title: "Emails — SBD BMS" }] }),
  component: EmailsPage,
});

const STYLES: Record<EmailStatus, string> = {
  QUEUED: "bg-blue-500/10 text-blue-700 dark:text-blue-400",
  SENT: "bg-success/15 text-success",
  FAILED: "bg-destructive/10 text-destructive",
};
const FILTERS: (EmailStatus | "")[] = ["", "QUEUED", "SENT", "FAILED"];

/** Every email the software sent, or could not (2026-12-30). */
function EmailsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [status, setStatus] = useState<EmailStatus | "">("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);
  const log = useQuery({ queryKey: ["emails", status, q, page], queryFn: () => fetchEmailLog({ status, q, page }), placeholderData: keepPreviousData, refetchInterval: 15_000 });
  const retry = useMutation({
    mutationFn: retryEmail,
    onSuccess: (res) => {
      toast.success(res.message);
      qc.invalidateQueries({ queryKey: ["emails"] });
    },
    onError: (err) => toast.error("Could not send it again", { description: friendlyError(err) }),
  });
  const data = log.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  return (
    <>
      <PageHeader title="Emails" description="Every email sent to clients and staff." crumbs={[{ label: "Setup" }, { label: "Emails" }]} />
      {data && !data.ready && (
        <div className="mb-3 flex items-start gap-2 rounded-xl border border-orange-500/40 bg-orange-500/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-orange-600 dark:text-orange-400" aria-hidden />
          <span>Email is not set up on the server yet, so nothing is sent.</span>
        </div>
      )}
      <div className="grid gap-3">
        <div className="surface-panel flex flex-wrap items-center gap-2 p-3">
          {FILTERS.map((s) => (
            <button
              key={s || "all"}
              type="button"
              aria-pressed={status === s}
              onClick={() => {
                setStatus(s);
                setPage(1);
              }}
              className={cn("rounded-full border px-3 py-1 text-xs font-medium", status === s ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted")}
            >
              {s ? EMAIL_STATUS_LABELS[s] : "All"}
              {s && data ? <span className="ml-1 opacity-70">{data.counts_30d[s]}</span> : null}
            </button>
          ))}
          <div className="relative ml-auto w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search emails" placeholder="Address, subject or sender" className="pl-9" />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">Counts are for the last 30 days. Sent means the mail server took it; if an address does not exist, the reply saying so comes to the sending mailbox.</p>
        <div className="surface-panel overflow-hidden">
          {log.isLoading ? (
            <LoadingState bare label="Loading emails…" />
          ) : !data ? (
            <ErrorState bare title="Couldn't load emails" error={log.error} onRetry={() => log.refetch()} />
          ) : !data.emails.length ? (
            <div className="p-8 text-center text-muted-foreground">{status || q ? "No email matches." : "No emails yet."}</div>
          ) : (
            <ul className="divide-y">
              {data.emails.map((m) => (
                <li key={m.id} className="grid gap-1.5 p-3 text-sm sm:grid-cols-[1fr_auto] sm:gap-4">
                  <div className="min-w-0">
                    <div className="as-typed break-words font-medium">{m.subject}</div>
                    <div className="text-xs text-muted-foreground">
                      To <span className="as-typed break-all">{[m.to_email, ...m.cc].join(", ")}</span>
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {formatWhen(m.created_at)} · {m.sender ? `by ${m.sender.name}` : "Automatic"}
                      {m.attempts > 1 ? ` · ${m.attempts} tries` : ""}
                    </div>
                    {m.files.length > 0 && (
                      <div className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                        <Paperclip className="h-3 w-3 shrink-0" aria-hidden /> <span className="as-typed break-all">{m.files.join(", ")}</span>
                      </div>
                    )}
                    {m.error && <div className={cn("mt-0.5 text-xs", m.status === "FAILED" ? "text-destructive" : "text-orange-700 dark:text-orange-400")}>{m.error}</div>}
                  </div>
                  <div className="flex items-start gap-2 sm:flex-col sm:items-end">
                    <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", STYLES[m.status])}>{EMAIL_STATUS_LABELS[m.status]}</span>
                    {m.can_retry && user?.role === "ADMIN" && (
                      <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(m.id)}>
                        {retry.isPending && retry.variables === m.id ? <Loader2 className="animate-spin" aria-hidden /> : <RotateCw aria-hidden />} Send again
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
        {data && data.total > data.page_size && (
          <div className="flex items-center justify-end gap-2 text-sm">
            <span className="text-muted-foreground">Page {data.page} of {pages} · {data.total} emails</span>
            <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Newer</Button>
            <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Older</Button>
          </div>
        )}
      </div>
    </>
  );
}
