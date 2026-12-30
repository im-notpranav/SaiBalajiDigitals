import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Paperclip, Send } from "lucide-react";
import { toast } from "sonner";
import { EMAIL_STATUS_LABELS, fetchEmailDraft, sendClientEmail, type EmailAbout, type EmailDraft } from "@/api/emails";
import { formatWhen } from "@/api/payments";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { friendlyError } from "@/lib/friendly-error";

/** Checks the address and words, then emails a quotation or an invoice to the client. */
export function SendEmailDialog({ about, title, onClose, onSent }: { about: EmailAbout; title: string; onClose: () => void; onSent?: () => void }) {
  const draft = useQuery({ queryKey: ["email-draft", about.kind, about.id], queryFn: () => fetchEmailDraft(about), gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false, retry: false });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Check the address before you send. The client's reply comes to the name under the email.</DialogDescription>
        </DialogHeader>
        {draft.data ? (
          <EmailForm about={about} draft={draft.data} onClose={onClose} onSent={onSent} />
        ) : draft.error ? (
          <ErrorState bare title="Couldn't open the email" error={draft.error} onRetry={() => draft.refetch()} />
        ) : (
          <LoadingState bare label="Loading email…" />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EmailForm({ about, draft, onClose, onSent }: { about: EmailAbout; draft: EmailDraft; onClose: () => void; onSent?: () => void }) {
  const qc = useQueryClient();
  const [to, setTo] = useState(draft.to);
  const [cc, setCc] = useState(draft.cc.join(", "));
  const [subject, setSubject] = useState(draft.subject);
  const [message, setMessage] = useState(draft.message);
  const send = useMutation({
    mutationFn: () => sendClientEmail(about, { to: to.trim(), cc: cc.split(/[,;\s]+/).filter(Boolean), subject, message }),
    onSuccess: (res) => {
      toast.success(res.message, { description: "You will be told if it cannot be delivered." });
      qc.invalidateQueries({ queryKey: ["emails"] });
      onSent?.();
      onClose();
    },
    onError: (err) => toast.error("Not sent", { description: friendlyError(err) }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!send.isPending) send.mutate();
  };
  const last = draft.sent[0];
  return (
    <form onSubmit={submit} className="space-y-3">
      {!draft.ready && (
        <p role="alert" className="rounded-lg border border-orange-500/40 bg-orange-500/10 px-3 py-2 text-sm">Email is not set up on the server yet, so nothing can be sent.</p>
      )}
      {last && (
        <p className="rounded-lg border border-blue-500/30 bg-blue-500/5 px-3 py-2 text-xs">
          Last emailed {formatWhen(last.created_at)} to <span className="as-typed">{last.to_email}</span>
          {last.sender ? ` by ${last.sender.name}` : ""}: {EMAIL_STATUS_LABELS[last.status]}.
          {last.status === "FAILED" && last.error ? <span className="text-destructive"> {last.error}</span> : null}
        </p>
      )}
      <div className="space-y-1">
        <Label htmlFor="send-to">To</Label>
        <Input id="send-to" type="email" className="as-typed" value={to} onChange={(e) => setTo(e.target.value)} required maxLength={200} autoComplete="off" placeholder="name@company.com" />
        {!draft.to && <p className="text-xs text-muted-foreground">No email is saved for this client. Add it in Master Library to have it filled in next time.</p>}
      </div>
      <div className="space-y-1">
        <Label htmlFor="send-cc">Copy to <span className="font-normal text-muted-foreground">(Optional, separate with commas)</span></Label>
        <Input id="send-cc" className="as-typed" value={cc} onChange={(e) => setCc(e.target.value)} autoComplete="off" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="send-subject">Subject</Label>
        <Input id="send-subject" className="as-typed" value={subject} onChange={(e) => setSubject(e.target.value)} required maxLength={200} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="send-message">Message</Label>
        <Textarea id="send-message" className="as-typed" rows={8} value={message} onChange={(e) => setMessage(e.target.value)} required maxLength={3000} />
      </div>
      <p className="flex items-center gap-2 text-sm">
        <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="as-typed min-w-0 break-all">{draft.file}</span>
      </p>
      <DialogFooter className="gap-2 sm:space-x-0">
        <Button type="button" variant="outline" disabled={send.isPending} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={send.isPending || !draft.ready}>
          {send.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />} Send
        </Button>
      </DialogFooter>
    </form>
  );
}
