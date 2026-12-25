import { ClientName, useShortClient } from "@/components/common/ClientName";
import { NoMatch, useTableTools } from "@/components/common/TableTools";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import {
  Check,
  ChevronsUpDown,
  Download,
  FileSpreadsheet,
  Loader2,
  Pencil,
  Plus,
  Tags,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/PageHeader";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { AutoCreateBox } from "@/components/drafts/Drafts";
import { FixThis } from "@/components/uploads/FixThis";
import { useSavedFix, useSheetFix } from "@/components/uploads/useSheetFix";
import type { FullUploadFix } from "@/api/uploadFixes";
import { MediaCombobox } from "@/components/orders/AutocompleteComboboxes";
import {
  LiveChanges,
  WaitingCards,
  useWaitingCards,
  waitingCardsKey,
} from "@/components/rates/WaitingCards";
import {
  createRateCard,
  deleteRateCard,
  downloadRateExport,
  downloadRateTemplate,
  fetchRateCardClients,
  fetchRateCards,
  fetchRateStandards,
  importRateCards,
  updateRateCard,
  type RateCard,
  type RateImportResult,
} from "@/api/rateCards";
import { rowOpen } from "@/hooks/useRowLink";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

type View = "current" | "waiting" | "changes" | "history";
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const STATUS_STYLE: Record<string, string> = {
  PENDING: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  ACTIVE: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  REJECTED: "bg-destructive/10 text-destructive",
  REPLACED: "bg-muted text-muted-foreground",
};

/**
 * Rate cards: one rate per client and line item, from a date. The admin adds, edits, uploads
 * and approves; a CSM sees the clients they manage, adds rates and uploads a new card; the
 * Operation Manager only looks.
 *
 * 2026-12-20 (owner): the admin approves a client's card once, as one item ("Waiting": one
 * client at a time, approve buttons pinned). After that a CSM's changes go live at once and
 * show under "CSM changes", with an Undo on each.
 */
export function RateCardPage({ mode }: { mode: "admin" | "csm" | "view" }) {
  const short = useShortClient();
  const qc = useQueryClient();
  // A notification opens the page on one client's card, or on what waits for approval.
  const search = useSearch({ strict: false }) as { client?: unknown; view?: unknown };
  const asView = (v: unknown): View | null =>
    v === "current" || v === "waiting" || v === "changes" || v === "history" ? v : null;
  const [client, setClient] = useState(() =>
    typeof search.client === "string" ? search.client : "",
  );
  const [view, setView] = useState<View>(() => asView(search.view) ?? "current");
  useEffect(() => {
    if (typeof search.client === "string") setClient(search.client);
    const v = asView(search.view);
    if (v) setView(v);
  }, [search.client, search.view]);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<RateCard | null>(null);
  const [uploading, setUploading] = useState(false);
  // An upload opened from Drafts shows its dialog by itself.
  const savedFix = useSavedFix("RATES");
  useEffect(() => {
    if (savedFix) setUploading(true);
  }, [savedFix]);
  const [doneFix, setDoneFix] = useState(0);
  const isAdmin = mode === "admin";

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["rate-cards", client.trim().toLowerCase()],
    queryFn: () => fetchRateCards({ client: client.trim() || undefined }),
  });
  const all = useMemo(() => data?.rates ?? [], [data]);
  const rows = useMemo(
    () =>
      view === "current"
        ? all.filter((r) => r.in_force || (r.status === "ACTIVE" && r.effective_from > today()))
        : all,
    [all, view],
  );
  const statusOf = (r: RateCard) =>
    r.status === "ACTIVE"
      ? r.in_force
        ? "in force"
        : r.effective_from > today()
          ? "upcoming"
          : "older"
      : r.status === "PENDING"
        ? "waiting"
        : r.status.toLowerCase();
  const t = useTableTools(
    rows,
    {
      Client: (r) => r.client.name,
      "Line item": (r) => r.media.name,
      Rate: { number: (r) => r.rate, unit: "₹" },
      From: { date: (r) => r.effective_from },
      Status: statusOf,
      By: (r) => r.creator?.name ?? "",
    },
    { more: (r) => `${r.client.code ?? ""} ${r.rate} ${r.note ?? ""}`, placeholder: "Search client, line item or rate" },
  );
  /** What a click on a rate opens: the waiting card, or the admin's edit window. */
  const openRate = (r: RateCard) =>
    mode === "view"
      ? null
      : r.status === "PENDING"
        ? () => {
            setClient(r.client.name);
            setView("waiting");
          }
        : isAdmin && r.status === "ACTIVE"
          ? () => setEditing(r)
          : null;
  // One per client card waiting (2026-12-20).
  const waiting = useWaitingCards(mode !== "view");
  const waitingCount = waiting.data?.cards.length ?? 0;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["rate-cards"] });
    qc.invalidateQueries({ queryKey: ["rate-card-lookup"] });
    qc.invalidateQueries({ queryKey: ["rate-card-count"] });
    qc.invalidateQueries({ queryKey: waitingCardsKey });
  };
  const remove = useMutation({
    mutationFn: (id: number) => deleteRateCard(id),
    onSuccess: () => {
      refresh();
      toast.success("Rate removed");
    },
    onError: (e) => toast.error("Not removed", { description: friendlyError(e) }),
  });

  return (
    <>
      <PageHeader
        title="Rate Cards"
        description={
          isAdmin
            ? "The agreed rate per client and line item. Order lines take the rate in force on the order date."
            : mode === "csm"
              ? "The agreed rate per line item for the clients you manage. A rate at or above the standard is live at once; a lower one waits for the admin."
              : "The agreed rate per client and line item."
        }
        crumbs={[{ label: isAdmin ? "Money" : "Orders" }, { label: "Rate Cards" }]}
        actions={
          <div className="flex flex-wrap gap-2">
            {mode !== "view" && (
              <Button onClick={() => setAdding(true)}>
                <Plus className="mr-1.5 h-4 w-4" /> Add rate
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() =>
                downloadRateExport(client.trim() || undefined).catch((e) =>
                  toast.error("Download failed", { description: friendlyError(e) }),
                )
              }
            >
              <Download className="mr-1.5 h-4 w-4" />{" "}
              {client.trim() ? "Download client" : isAdmin ? "Download all" : "Download my clients"}
            </Button>
            {mode !== "view" && (
              <Button variant="outline" onClick={() => setUploading(true)}>
                <Upload className="mr-1.5 h-4 w-4" /> Upload
              </Button>
            )}
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="w-full max-w-sm space-y-1">
          <Label htmlFor="rc-client" className="text-xs text-muted-foreground">
            Client
          </Label>
          <div className="flex gap-2">
            <RateClientPicker
              id="rc-client"
              value={client}
              onChange={setClient}
              className="h-9 flex-1"
              placeholder="All my clients"
            />
            {client && (
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9"
                onClick={() => setClient("")}
                aria-label="Show every client"
              >
                <X className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
        <div
          className="inline-flex rounded-lg bg-muted p-1 text-sm"
          role="tablist"
          aria-label="Which rates"
        >
          {(
            [
              ["current", "In force"],
              ...(mode !== "view"
                ? ([["waiting", `Waiting${waitingCount ? ` (${waitingCount})` : ""}`]] as const)
                : []),
              ...(isAdmin ? ([["changes", "CSM changes"]] as const) : []),
              ["history", "All history"],
            ] as const
          ).map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn(
                "rounded-md px-3 py-1.5 font-medium",
                view === v ? "bg-background shadow-sm" : "text-muted-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {view === "waiting" ? (
        <WaitingCards isAdmin={isAdmin} client={client} onPick={setClient} onDone={refresh} />
      ) : view === "changes" ? (
        <LiveChanges client={client} onDone={refresh} />
      ) : isLoading ? (
        <LoadingState />
      ) : error ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Tags}
          title="No rates yet"
          description={
            client ? `No rates for ${client} here.` : "Add a rate, or upload the rate card sheet."
          }
        />
      ) : (
        <div className="surface-panel overflow-x-auto">
          <div className="border-b p-3">{t.bar}</div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Client{t.filter("Client")}</TableHead>
                <TableHead>Line item{t.filter("Line item")}</TableHead>
                <TableHead className="text-right">Rate (₹/sft){t.filter("Rate")}</TableHead>
                <TableHead>From{t.filter("From")}</TableHead>
                <TableHead>Status{t.filter("Status")}</TableHead>
                <TableHead>By{t.filter("By")}</TableHead>
                {mode !== "view" && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {t.rows.length === 0 && <NoMatch cols={7} />}
              {t.rows.map((r) => (
                <TableRow key={r.id} {...rowOpen(openRate(r))}>
                  <TableCell className="font-medium">
                    <ClientName name={r.client.name} />
                    {r.client.code && (
                      <span className="ml-1 text-xs text-muted-foreground">{r.client.code}</span>
                    )}
                  </TableCell>
                  <TableCell>{r.media.name}</TableCell>
                  <TableCell className="text-right font-semibold tabular-nums">
                    {inr(r.rate)}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {format(new Date(r.effective_from), "dd MMM yyyy")}
                  </TableCell>
                  <TableCell>
                    <span
                      className={cn(
                        "rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase",
                        STATUS_STYLE[r.status],
                      )}
                    >
                      {statusOf(r)}
                    </span>
                    {r.decision_note && (
                      <div
                        className="mt-0.5 max-w-[220px] truncate text-[11px] text-muted-foreground"
                        title={r.decision_note}
                      >
                        {r.decision_note}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {r.creator?.name ?? "—"}
                    {r.note && (
                      <div className="max-w-[200px] truncate" title={r.note}>
                        {r.note}
                      </div>
                    )}
                  </TableCell>
                  {mode !== "view" && (
                    <TableCell className="text-right">
                      {r.status === "PENDING" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-7"
                          onClick={() => {
                            setClient(r.client.name);
                            setView("waiting");
                          }}
                        >
                          {isAdmin ? "Review card" : "See card"}
                        </Button>
                      ) : isAdmin && r.status === "ACTIVE" ? (
                        <div className="flex justify-end gap-1">
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7"
                            onClick={() => setEditing(r)}
                            aria-label={`Edit ${r.media.name} rate`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-destructive"
                            aria-label={`Remove ${r.media.name} rate`}
                            onClick={() => {
                              if (
                                window.confirm(
                                  `Remove ${r.media.name} at ${short(r.client.name)} (${inr(r.rate)})? Lines already priced keep their rate.`,
                                )
                              )
                                remove.mutate(r.id);
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      ) : null}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {adding && (
        <RateDialog
          isAdmin={isAdmin}
          initialClient={client}
          onClose={() => setAdding(false)}
          onSaved={refresh}
        />
      )}
      {editing && (
        <RateDialog isAdmin rate={editing} onClose={() => setEditing(null)} onSaved={refresh} />
      )}
      {uploading && (
        <UploadDialog
          isAdmin={isAdmin}
          saved={savedFix && savedFix.id !== doneFix ? savedFix : null}
          onClose={() => {
            // Opened once from the address; the Upload button then starts afresh.
            setDoneFix(savedFix?.id ?? 0);
            setUploading(false);
          }}
          onSaved={refresh}
        />
      )}
    </>
  );
}

function RateDialog({
  isAdmin,
  rate,
  initialClient = "",
  onClose,
  onSaved,
}: {
  isAdmin: boolean;
  rate?: RateCard;
  initialClient?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const short = useShortClient();
  const [client, setClient] = useState(rate?.client.name ?? initialClient);
  const [media, setMedia] = useState(rate?.media.name ?? "");
  const [value, setValue] = useState(rate ? String(rate.rate) : "");
  const [from, setFrom] = useState(rate?.effective_from ?? today());
  const [note, setNote] = useState(rate?.note ?? "");
  const { data: standards } = useQuery({ queryKey: ["rate-standards"], queryFn: fetchRateStandards, staleTime: 60_000 });
  const std = standards?.items.find((i) => i.media.toLowerCase() === media.trim().toLowerCase());
  const below = std?.standard != null && Number(value) > 0 && Number(value) < std.standard;
  const save = useMutation({
    mutationFn: () =>
      rate
        ? updateRateCard(rate.id, {
            rate: Number(value),
            effective_from: from,
            note: note.trim() || null,
          })
        : createRateCard({
            client_name: client.trim(),
            media: media.trim(),
            rate: Number(value),
            effective_from: from,
            note: note.trim() || null,
          }),
    onSuccess: (res) => {
      const r = res as { live?: boolean };
      onSaved();
      toast.success(
        rate
          ? "Rate updated"
          : isAdmin || r.live !== false
            ? "Rate added, live now"
            : "Rate added to the card waiting for approval",
        !rate && !isAdmin && r.live === false
          ? {
              description:
                std?.standard != null
                  ? `It is below the standard ${inr(std.standard)}, so the admin approves it.`
                  : "This line item has no standard rate yet, so the admin approves it once.",
            }
          : undefined,
      );
      onClose();
    },
    onError: (e) => toast.error("Not saved", { description: friendlyError(e) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {rate ? `Edit ${rate.media.name} at ${short(rate.client.name)}` : "Add a rate"}
          </DialogTitle>
          <DialogDescription>
            {isAdmin
              ? "It prices order lines from the date you give."
              : "Live at once at or above the standard rate. A lower rate waits for the admin."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!rate && (!client.trim() || !media.trim()))
              return void toast.error("Pick the client and the line item.");
            if (!rate && std?.varies)
              return void toast.error(`${std.media} varies by job. Type its rate on each order.`);
            if (!(Number(value) > 0)) return void toast.error("Enter the rate.");
            save.mutate();
          }}
        >
          {!rate && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="rate-client">Client *</Label>
                <RateClientPicker
                  id="rate-client"
                  value={client}
                  onChange={setClient}
                  className="h-9"
                  placeholder="Pick the client"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="rate-media">Line item *</Label>
                <MediaCombobox id="rate-media" value={media} onChange={setMedia} className="h-9" />
                {std?.varies && (
                  <p className="text-xs text-warning">This rate varies by job, so it is not kept on a rate card.</p>
                )}
              </div>
            </>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="rate-value">Rate (₹ per sft) *</Label>
              <Input
                id="rate-value"
                inputMode="decimal"
                value={value}
                onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, ""))}
              />
              {std?.standard != null && (
                <p className={cn("text-xs", below ? "text-orange-600 dark:text-orange-400" : "text-muted-foreground")}>
                  Standard {inr(std.standard)}
                  {below && !isAdmin ? ". Below it, the admin approves." : ""}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="rate-from">From</Label>
              <Input
                id="rate-from"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rate-note">Note</Label>
            <Textarea
              id="rate-note"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Agreed in the October meeting"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {rate ? "Save" : "Add"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The clients this user may pick: a CSM the clients they manage (and the Sai Balaji Digitals
 * companies), the admin every client. Blank means every one of them.
 */
function RateClientPicker({
  id,
  value,
  onChange,
  className,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  className?: string;
  placeholder: string;
}) {
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ["rate-card-clients"],
    queryFn: fetchRateCardClients,
    staleTime: 60_000,
  });
  const short = useShortClient();
  const clients = [...(data?.clients ?? [])].sort((a, b) => short(a.name).localeCompare(short(b.name), "en", { sensitivity: "base", numeric: true }));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn("w-full justify-between px-3 font-normal", className)}
        >
          <span
            className={cn("block flex-1 truncate text-left", !value && "text-muted-foreground")}
          >
            {value ? short(value) : placeholder}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[var(--radix-popover-trigger-width)] min-w-[260px] p-0"
        align="start"
      >
        <Command>
          <CommandInput placeholder="Search client" />
          <CommandList>
            {isLoading ? (
              <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : clients.length === 0 ? (
              <div className="px-3 py-4 text-center text-sm text-muted-foreground">
                No clients are assigned to you yet. Ask the admin.
              </div>
            ) : (
              <CommandGroup>
                {clients.map((c) => (
                  <CommandItem
                    key={c.id}
                    value={`${c.name} ${short(c.name)} ${c.code ?? ""}`}
                    onSelect={() => {
                      onChange(c.name);
                      setOpen(false);
                    }}
                  >
                    <Check
                      className={cn(
                        "mr-2 h-4 w-4 shrink-0",
                        value === c.name ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <span className="flex-1 truncate">{short(c.name)}</span>
                    <span className="ml-2 shrink-0 text-xs text-muted-foreground">
                      {c.code ?? ""}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function UploadDialog({
  isAdmin,
  saved,
  onClose,
  onSaved,
}: {
  isAdmin: boolean;
  /** One from Drafts, to finish. */
  saved: FullUploadFix | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const fix = useSheetFix("RATES");
  const [result, setResult] = useState<RateImportResult | null>(null);
  const [auto, setAuto] = useState(true);
  const short = useShortClient();
  const run = useMutation({
    /** `from`: a new file, one from Drafts, or null for the open sheet as corrected. */
    mutationFn: async (v: { from: File | FullUploadFix | null; preview: boolean }) => {
      if (!v.from && fix.isEmpty(1)) return null;
      const file = !v.from ? await fix.toFile() : v.from instanceof File ? await fix.open(v.from, (all) => all.slice(0, 1)) : await fix.resume(v.from);
      return importRateCards(file, v.preview, auto);
    },
    onSuccess: (r): void => {
      // Every row was removed or saved.
      if (!r) {
        void fix.finish();
        return onClose();
      }
      if (!r.applied) {
        setResult(r);
        fix.checked(r.wrong_rows);
        return;
      }
      if (r.applied) {
        onSaved();
        const done = new Set([...r.clients, ...r.held].map((c) => c.client.trim().toLowerCase()));
        fix.clearRows((row, n) => n > 1 && done.has(String(row[r.client_col] ?? "").trim().toLowerCase()));
        if (r.drafts.length) toast.success(`${r.drafts.length} rate card${r.drafts.length === 1 ? "" : "s"} saved as a draft`, { description: "Request the new names on the Drafts page." });
        // The clients with a row still to fix stay here; with none left the dialog closes.
        const next = (): void => {
          if (r.wrong_rows > 0) return run.mutate({ from: null, preview: true });
          void fix.finish();
          onClose();
        };
        if (r.added === 0) return next();
        if (r.waiting)
          toast.success("Sent to the admin", {
            description: `${r.wait_count} of ${r.added} rate${r.added === 1 ? "" : "s"} wait for approval. The rest are live.`,
          });
        else
          toast.success("Rate card replaced", {
            description: `${r.added} rate${r.added === 1 ? "" : "s"} live, ${r.replaced} old kept as history.`,
          });
        next();
      }
    },
    onError: (e, v) => {
      if (v.from instanceof File) {
        void fix.finish();
        setResult(null);
      }
      toast.error("Upload failed", { description: friendlyError(e) });
    },
  });
  const resumed = useRef(0);
  useEffect(() => {
    if (!saved || resumed.current === saved.id) return;
    resumed.current = saved.id;
    run.mutate({ from: saved, preview: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  const file = fix.sheets ? fix.fileName : "";
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Upload a new rate card</DialogTitle>
          <DialogDescription>
            Columns: Client, Line item, Rate, Effective from (blank means today). Each client in the
            sheet gets these rows as its whole new card; its old rates are kept as history. Tip:
            download the client first, change it, upload it back.
            {!isAdmin && " Only rates below the standard wait for the admin."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              downloadRateTemplate().catch((e) =>
                toast.error("Download failed", { description: friendlyError(e) }),
              )
            }
          >
            <FileSpreadsheet className="mr-1.5 h-4 w-4" /> Template
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              e.target.value = "";
              if (!f) return;
              setResult(null);
              run.mutate({ from: f, preview: true });
            }}
          />
          <Button size="sm" onClick={() => fileRef.current?.click()} disabled={run.isPending}>
            <Upload className="mr-1.5 h-4 w-4" /> {file ? "Pick another file" : "Pick the file"}
          </Button>
          {file && <span className="truncate text-xs text-muted-foreground">{file}</span>}
          {run.isPending && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </div>
        {result && !result.applied && (
          <div className="space-y-2 text-sm">
            <FixThis
              fix={fix}
              problems={result.errors}
              wrongRows={result.wrong_rows}
              onCheck={() => run.mutate({ from: null, preview: true })}
              checking={run.isPending}
              blocks={
                result.blocks_all ? (
                  "A row with no client could belong to any card, so nothing can be submitted until it is right."
                ) : (
                  <>
                    <strong>{result.blocked_clients.map(short).join(", ")}</strong> cannot be submitted until {result.wrong_rows === 1 ? "this row is" : "these rows are"} right.
                    {result.clients.length + result.held.length > 0 && " The other clients below can."}
                  </>
                )
              }
            />
            <p>
              <strong>{result.row_count}</strong> row{result.row_count === 1 ? "" : "s"} ready
            </p>
            {result.clients.length > 0 && (
              <ul className="rounded-lg border bg-muted/40 p-2 text-xs">
                {result.clients.map((c) => (
                  <li key={c.client}>
                    <strong><ClientName name={c.client} /></strong>: {c.rows} new rate{c.rows === 1 ? "" : "s"}
                    {c.replaces > 0
                      ? `, replacing ${c.replaces} current rate${c.replaces === 1 ? "" : "s"}`
                      : ", no card yet"}
                    {!isAdmin && (c.waits > 0 ? `. ${c.waits} need approval` : ". All live at once")}
                  </li>
                ))}
              </ul>
            )}
            {result.held.length > 0 && (
              <div className="rounded-lg border border-orange-500/30 bg-orange-500/5 p-2 text-xs">
                <ul>
                  {result.held.map((h) => (
                    <li key={h.client}>
                      <strong>{h.client}</strong>: {h.rows} rate{h.rows === 1 ? "" : "s"} saved as a draft until the admin approves {h.missing.map((m) => m.name).join(", ")}
                    </li>
                  ))}
                </ul>
                <AutoCreateBox what="rate card" value={auto} onChange={setAuto} />
              </div>
            )}
            {result.skipped.length > 0 && (
              <ul className="max-h-32 overflow-y-auto rounded-lg border border-orange-500/30 bg-orange-500/5 p-2 text-xs">
                {result.skipped.map((e) => (
                  <li key={e.row}>
                    Row {e.row} left out. {e.message}
                  </li>
                ))}
              </ul>
            )}
            {result.rows.length > 0 && (
              <ul className="max-h-48 overflow-y-auto rounded-lg border p-2 text-xs tabular-nums">
                {result.rows.map((r) => (
                  <li key={r.row}>
                    {r.client} · {r.media} · {inr(r.rate)} from {r.effective_from}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={
              !file || !result || (result.row_count === 0 && result.held.length === 0) || run.isPending
            }
            onClick={() => run.mutate({ from: null, preview: false })}
          >
            {result && result.row_count === 0 && result.held.length > 0
              ? "Save as draft"
              : `${isAdmin ? "Replace" : "Send"} ${result?.row_count ?? 0} row${result?.row_count === 1 ? "" : "s"}${isAdmin || !result?.wait_count ? "" : ` (${result.wait_count} to approve)`}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
