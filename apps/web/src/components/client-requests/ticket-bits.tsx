import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { format } from "date-fns";
import { Loader2, MapPin, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { StepDialog } from "@/components/leads/LeadDetailPage";
import { ticketPhotoUrl, type TicketSide, type TicketStatus } from "@/api/clientRequests";
import { cn } from "@/lib/utils";

export const when = (iso: string) => format(new Date(iso), "dd MMM yyyy, h:mm a");

export const STATUS_LABELS: Record<TicketStatus, string> = {
  OPEN: "Waiting",
  IN_PROGRESS: "In progress",
  RESOLVED: "Resolved",
  DECLINED: "Declined",
  CANCELLED: "Cancelled",
};
const STATUS_STYLE: Record<TicketStatus, string> = {
  OPEN: "border-brand-orange/50 bg-brand-orange/20 text-orange-800 dark:text-orange-300",
  IN_PROGRESS: "border-primary/50 bg-primary/15 text-blue-800 dark:text-blue-300",
  RESOLVED: "border-success/50 bg-success/15 text-emerald-800 dark:text-emerald-300",
  DECLINED: "border-destructive/40 bg-destructive/10 text-destructive",
  CANCELLED: "border-border bg-muted text-muted-foreground",
};
export const TicketBadge = ({ status }: { status: TicketStatus }) => (
  <span className={cn("inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold", STATUS_STYLE[status])}>{STATUS_LABELS[status]}</span>
);

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="surface-panel p-4">
      <h2 className="mb-3 text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export const mapUrl = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;
/** The point the client shared, opened in Google Maps. */
export const MapLink = ({ lat, lng }: { lat: number; lng: number }) => (
  <a href={mapUrl(lat, lng)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline">
    <MapPin className="h-3.5 w-3.5" aria-hidden /> Open in Maps
  </a>
);

/** Label and value pairs; the empty ones are left out. */
export function Facts({ rows }: { rows: [label: string, value: ReactNode, wide?: boolean][] }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2">
      {rows
        .filter(([, v]) => v != null && v !== "" && v !== false)
        .map(([label, value, wide]) => (
          <div key={label} className={cn(wide && "sm:col-span-2")}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="whitespace-pre-line break-words text-sm font-medium">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

export function TicketPhotos({ side, id, photos }: { side: TicketSide; id: number; photos: number[] }) {
  return (
    <ul className="flex flex-wrap gap-2">
      {photos.map((p, i) => (
        <li key={p}>
          <a href={ticketPhotoUrl(side, id, p)} target="_blank" rel="noopener noreferrer" className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <img src={ticketPhotoUrl(side, id, p)} alt={`Photo ${i + 1}`} loading="lazy" className="h-24 w-24 rounded-lg border object-cover" />
          </a>
        </li>
      ))}
    </ul>
  );
}

export function TicketHistory({ rows }: { rows: { id: number; text: string; at: string; by?: string | null; for_client?: boolean }[] }) {
  return (
    <Panel title="History">
      <ol className="grid gap-2 border-l-2 border-primary/30 pl-4 text-sm">
        {[...rows].reverse().map((h) => (
          <li key={h.id}>
            <p className="break-words">{h.text}</p>
            <p className="text-xs text-muted-foreground">
              {when(h.at)}
              {h.by && ` · ${h.by}`}
              {h.for_client === false && " · not shown to the client"}
            </p>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

/** The messages between the client and us. `send` answers false when it was not sent. */
export function TicketThread({
  note,
  messages,
  open,
  send,
}: {
  note: string;
  messages: { id: number; mine: boolean; author: string; body: string; at: string }[];
  open: boolean;
  send: (body: string) => Promise<unknown>;
}) {
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [messages.length]);
  const go = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim() || sending) return;
    setSending(true);
    try {
      await send(body.trim());
      setBody("");
    } catch {
      // Said by the step itself; what was typed stays.
    } finally {
      setSending(false);
    }
  };
  return (
    <section className="surface-panel flex flex-col p-4 lg:sticky lg:top-20">
      <h2 className="text-base font-semibold">Messages</h2>
      <p className="mb-3 text-xs text-muted-foreground">{note}</p>
      <div ref={box} className="grid max-h-[26rem] min-h-16 content-start gap-2 overflow-y-auto pr-1">
        {messages.length === 0 && <p className="text-sm text-muted-foreground">No messages yet.</p>}
        {messages.map((m) => (
          <div key={m.id} className={cn("max-w-[88%] rounded-xl px-3 py-2 text-sm", m.mine ? "justify-self-end bg-primary/15" : "justify-self-start bg-brand-orange/15")}>
            <p className="text-xs font-semibold">{m.mine ? "You" : m.author}</p>
            <p className="whitespace-pre-line break-words">{m.body}</p>
            <p className="text-[11px] text-muted-foreground">{when(m.at)}</p>
          </div>
        ))}
      </div>
      {open && (
        <form onSubmit={go} className="mt-3 flex items-end gap-2">
          <Textarea
            rows={2}
            maxLength={2000}
            value={body}
            aria-label="Message"
            placeholder="Write a message"
            onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) void go(e);
            }}
          />
          <Button type="submit" size="icon" aria-label="Send" disabled={!body.trim() || sending}>
            {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </Button>
        </form>
      )}
    </section>
  );
}

/** A step that needs only a few words: the reason, or what was done. */
export function WordsDialog({
  title,
  description,
  label,
  action,
  danger,
  step,
  onClose,
}: {
  title: string;
  description: string;
  label: string;
  action: string;
  danger?: boolean;
  step: { mutate: (text: string) => void; isPending: boolean };
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  return (
    <StepDialog title={title} description={description} action={action} danger={danger} ready={text.trim().length >= 3} step={{ isPending: step.isPending, mutate: () => step.mutate(text.trim()) }} onClose={onClose}>
      <div className="grid gap-1.5">
        <Label htmlFor="ticket-words">{label} *</Label>
        <Textarea id="ticket-words" rows={4} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
    </StepDialog>
  );
}

export function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (p: number) => void }) {
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-end gap-2 text-sm">
      <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <span>
        Page {page} of {pages}
      </span>
      <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </Button>
    </div>
  );
}
