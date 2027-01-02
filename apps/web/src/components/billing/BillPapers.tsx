import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Download, FileText, Loader2, Paperclip, X } from "lucide-react";
import { toast } from "sonner";
import {
  addPaper,
  fetchOrderPapers,
  openPaper,
  PAPER_ACCEPT,
  PAPER_KINDS,
  PAPER_MAX,
  PAPERS_PER_BOX,
  removePaper,
  type BillPaper,
  type PaperKind,
} from "@/api/accounts";
import { formatBytes } from "@/api/payments";
import { Button } from "@/components/ui/button";
import { OfOrder } from "@/components/orders/OfOrder";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";

/**
 * The papers of a bill request (owner, 2026-12-29): PO, Work Details, Annexure and Others, each
 * optional and each taking several files.
 */

export type PickedPapers = Record<PaperKind, File[]>;
export const noPapers = (): PickedPapers => ({ PO: [], WORK_DETAILS: [], ANNEXURE: [], OTHER: [] });

/** The files that may go up; the others are named with the reason. */
function usable(files: File[], room: number): File[] {
  const big = files.filter((f) => f.size > PAPER_MAX);
  if (big.length) toast.error("Files can be up to 10 MB", { description: big.map((f) => f.name).join(", ") });
  const ok = files.filter((f) => f.size <= PAPER_MAX);
  if (ok.length > room) toast.error(`A box takes up to ${PAPERS_PER_BOX} files`);
  return ok.slice(0, Math.max(0, room));
}

/** Sends every picked file, one after another. Returns what could not be sent, and why. */
export async function sendPapers(requestId: number, picked: PickedPapers): Promise<string[]> {
  const failed: string[] = [];
  for (const { key } of PAPER_KINDS)
    for (const file of picked[key]) await addPaper(requestId, key, file).catch((err) => failed.push(`${file.name}: ${friendlyError(err)}`));
  return failed;
}

interface BoxFile {
  key: string | number;
  name: string;
  size: number;
  download?: boolean;
  onOpen?: () => void;
  onRemove?: () => void;
}

/** One box of files: pick, open and remove. */
export function FileBox({ label, files, busy, onAdd, taken = 0 }: { label: string; files: BoxFile[]; busy?: boolean; onAdd?: (files: File[]) => void; /** Files that count against the limit though they are not shown. */ taken?: number }) {
  return (
    <div className="min-w-0 rounded-lg border p-2.5" role="group" aria-label={label}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">{label}{files.length > 0 && ` (${files.length})`}</span>
        {onAdd && (
          <label className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-dashed px-2 py-1 text-xs font-medium hover:bg-muted focus-within:ring-2 focus-within:ring-ring has-[:disabled]:cursor-default has-[:disabled]:opacity-60">
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Paperclip className="h-3.5 w-3.5 text-primary" aria-hidden />} Add files
            <input
              type="file"
              multiple
              accept={PAPER_ACCEPT}
              disabled={busy}
              aria-label={`Add files to ${label}`}
              className="sr-only"
              onChange={(e) => {
                const picked = usable([...(e.target.files ?? [])], PAPERS_PER_BOX - files.length - taken);
                e.target.value = "";
                if (picked.length) onAdd(picked);
              }}
            />
          </label>
        )}
      </div>
      {files.length > 0 && (
        <ul className="mt-1.5 space-y-1">
          {files.map((f) => (
            <li key={f.key} className="flex items-center gap-1.5 text-xs">
              {f.onOpen ? (
                <button type="button" onClick={f.onOpen} title={f.name} className="flex min-w-0 flex-1 items-center gap-1.5 rounded text-left text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {f.download ? <Download className="h-3.5 w-3.5 shrink-0" aria-hidden /> : <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden />}
                  <span className="as-typed truncate">{f.name}</span>
                  <span className="sr-only">{f.download ? "Download" : "Open"}</span>
                </button>
              ) : (
                <span className="as-typed min-w-0 flex-1 truncate" title={f.name}>{f.name}</span>
              )}
              <span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(f.size)}</span>
              {f.onRemove && (
                <Button type="button" size="icon" variant="ghost" className="h-6 w-6 shrink-0" disabled={busy} onClick={f.onRemove} aria-label={`Remove ${f.name}`}>
                  <X className="h-3.5 w-3.5" aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Files picked for a request not sent yet. */
export function PickPapers({ value, onChange, busy }: { value: PickedPapers; onChange: (next: PickedPapers) => void; busy?: boolean }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-xs font-medium">Papers for Accounts <span className="font-normal text-muted-foreground">(Optional)</span></legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {PAPER_KINDS.map(({ key, label }) => (
          <FileBox
            key={key}
            label={label}
            busy={busy}
            files={value[key].map((f, i) => ({ key: `${i}-${f.name}`, name: f.name, size: f.size, onRemove: () => onChange({ ...value, [key]: value[key].filter((_, at) => at !== i) }) }))}
            onAdd={(files) => onChange({ ...value, [key]: [...value[key], ...files] })}
          />
        ))}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Photos, PDF, Word, Excel or PowerPoint, up to 10 MB each.</p>
    </fieldset>
  );
}

/** The papers already on a request; with `canEdit`, they can be added to and removed until the bill is made. */
export function RequestPapers({ requestId, papers, canEdit }: { requestId: number; papers: BillPaper[]; canEdit: boolean }) {
  const qc = useQueryClient();
  const refresh = () => {
    for (const key of ["order-papers", "bill-requests"]) qc.invalidateQueries({ queryKey: [key] });
  };
  const add = useMutation({
    mutationFn: ({ kind, files }: { kind: PaperKind; files: File[] }) => sendPapers(requestId, { ...noPapers(), [kind]: files }),
    onSuccess: (failed, { files }) => {
      if (failed.length) toast.error("Not attached", { description: failed.join(" ") });
      if (failed.length < files.length) toast.success("Files attached");
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: number) => removePaper(requestId, id),
    onError: (err) => toast.error("Not removed", { description: friendlyError(err) }),
    onSettled: refresh,
  });
  const open = (p: BillPaper) => openPaper(requestId, p).catch((err) => toast.error("Couldn't open the file", { description: friendlyError(err) }));
  const busy = add.isPending || remove.isPending;
  const boxes = PAPER_KINDS.map((k) => ({ ...k, files: papers.filter((p) => p.kind === k.key) })).filter((k) => canEdit || k.files.length);
  if (!boxes.length) return <p className="text-xs text-muted-foreground">No papers attached.</p>;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {boxes.map(({ key, label, files }) => (
        <FileBox
          key={key}
          label={label}
          busy={busy}
          files={files.map((p) => ({
            key: p.id,
            name: p.file_name,
            size: p.size_bytes,
            download: !p.mime.startsWith("image/") && p.mime !== "application/pdf",
            onOpen: () => open(p),
            onRemove: canEdit ? () => askConfirm(`Remove ${p.file_name}?`) && remove.mutate(p.id) : undefined,
          }))}
          onAdd={canEdit ? (picked) => add.mutate({ kind: key, files: picked }) : undefined}
        />
      ))}
    </div>
  );
}

/** Every paper sent with the order's bill requests, the newest request first. Shows nothing when there are none. */
export function OrderPapers({ orderId, readOnly, of }: { orderId: number; readOnly?: boolean; /** Names the order in the heading. */ of?: { order_no: string; client_name?: string | null; cash_name?: string | null } }) {
  const { data } = useQuery({ queryKey: ["order-papers", orderId], queryFn: () => fetchOrderPapers(orderId) });
  const groups = (data ?? []).filter((g) => g.papers.length || (g.can_edit && !readOnly));
  if (!groups.length) return null;
  return (
    <div className="mt-3 space-y-3 border-t pt-3">
      {groups.map((g) => (
        <section key={g.id} aria-label="Papers for Accounts">
          <h3 className="mb-1.5 text-xs font-semibold">
            Papers for Accounts
            {of && <OfOrder orderNo={of.order_no} client={of.client_name} person={of.cash_name} className="text-xs" />}
            <span className="font-normal text-muted-foreground"> · {g.invoice_no ? `Bill ${g.invoice_no}` : `Requested ${format(new Date(g.created_at), "dd MMM yyyy")}`}</span>
          </h3>
          <RequestPapers requestId={g.id} papers={g.papers} canEdit={g.can_edit && !readOnly} />
        </section>
      ))}
    </div>
  );
}
