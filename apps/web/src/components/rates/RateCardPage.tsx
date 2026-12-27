import { ClientName, useShortClient } from "@/components/common/ClientName";
import { ViewTabs } from "@/components/common/ViewTabs";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearch } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronsUpDown,
  Download,
  FileSpreadsheet,
  Loader2,
  Plus,
  Tags,
  Upload,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/PageHeader";
import { EmptyState, ErrorState } from "@/components/layout/PageStates";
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
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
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
  CardHeading,
  ClientRail,
  RateTable,
  RateTableSkeleton,
  istToday as today,
} from "@/components/rates/RateCardBrowser";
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
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import { cn } from "@/lib/utils";

type View = "current" | "waiting" | "changes" | "history";

/**
 * Rate cards: one rate per client and line item, from a date. The admin adds, edits, uploads
 * and approves; a CSM sees the clients they manage, adds rates and uploads a new card; the
 * Operation Manager only looks.
 *
 * 2026-12-20 (owner): the admin approves a client's card once, as one item ("Waiting": one
 * client at a time, approve buttons pinned). After that a CSM's changes go live at once and
 * show under "CSM changes", with an Undo on each.
 *
 * 2026-12-27 (owner): a CSM sees only the clients they own or back up. The clients stand down
 * the left with their rate counts, and one client's card reads as a card (RateCardBrowser).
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
  const clientList = useRateClients(mode !== "view");
  const clients = [...(clientList.data?.clients ?? [])].sort((a, b) =>
    short(a.name).localeCompare(short(b.name), "en", { sensitivity: "base", numeric: true }),
  );
  const picked = clients.find((c) => c.name.toLowerCase() === client.trim().toLowerCase());
  /** A link can name a client this CSM does not look after. */
  const notTheirs = !!client.trim() && !!clientList.data && !picked;
  const { data: standardList } = useQuery({
    queryKey: ["rate-standards"],
    queryFn: fetchRateStandards,
    staleTime: 60_000,
    enabled: mode !== "view",
  });
  const standards = useMemo(
    () =>
      new Map(
        (standardList?.items ?? []).flatMap((i) =>
          i.standard != null ? [[i.media.toLowerCase(), i.standard] as const] : [],
        ),
      ),
    [standardList],
  );
  const inForce = useMemo(() => all.filter((r) => r.in_force), [all]);
  const belowStandard = inForce.filter((r) => r.rate < (standards.get(r.media.name.toLowerCase()) ?? 0)).length;
  const browsing = view === "current" || view === "history";
  const [removing, setRemoving] = useState<RateCard | null>(null);
  // One per client card waiting (2026-12-20).
  const waiting = useWaitingCards(mode !== "view");
  const waitingCount = waiting.data?.cards.length ?? 0;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["rate-cards"] });
    qc.invalidateQueries({ queryKey: ["rate-card-clients"] });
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
            ? "Order lines take the rate in force on the order date."
            : mode === "csm"
              ? "The agreed rates of your own clients. A rate below the standard waits for the admin."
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
              <span>
                Download
                <span className="sr-only sm:not-sr-only">
                  {client.trim() ? " client" : isAdmin ? " all" : " my clients"}
                </span>
              </span>
            </Button>
            {mode !== "view" && (
              <Button variant="outline" onClick={() => setUploading(true)}>
                <Upload className="mr-1.5 h-4 w-4" /> Upload
              </Button>
            )}
          </div>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <ViewTabs
          label="Which rates"
          value={view}
          onChange={setView}
          counts={{ waiting: waitingCount || undefined }}
          views={[
            { key: "current", label: "In force" },
            ...(mode !== "view" ? [{ key: "waiting" as const, label: "Waiting" }] : []),
            ...(isAdmin ? [{ key: "changes" as const, label: "CSM changes" }] : []),
            { key: "history", label: "All history" },
          ]}
        />
        {/* Wide screens pick the client from the list beside the card instead. */}
        <div className={cn("flex w-full gap-2 sm:w-72", browsing && "xl:hidden")}>
          <RateClientPicker
            id="rc-client"
            value={client}
            onChange={setClient}
            className="h-10 min-w-0 flex-1"
            placeholder={isAdmin ? "All clients" : "All my clients"}
          />
          {client && (
            <Button
              variant="ghost"
              size="icon"
              className="h-10 w-10 shrink-0"
              onClick={() => setClient("")}
              aria-label="Show every client"
            >
              <X className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>

      {view === "waiting" ? (
        <WaitingCards isAdmin={isAdmin} client={client} onPick={setClient} onDone={refresh} />
      ) : view === "changes" ? (
        <LiveChanges client={client} onDone={refresh} />
      ) : (
        <div className="grid items-start gap-4 xl:grid-cols-[17rem_minmax(0,1fr)]">
          <ClientRail
            clients={clients}
            loading={clientList.isLoading}
            value={client}
            onPick={setClient}
            showCsm={isAdmin}
          />
          {error ? (
            <ErrorState error={error} onRetry={() => refetch()} />
          ) : notTheirs ? (
            <EmptyState
              icon={Tags}
              title={isAdmin ? "No active client with this name" : "Not one of your clients"}
              description={
                isAdmin
                  ? "It may be archived or renamed in the Master Library."
                  : `${short(client)}'s rate card is kept by its CSM or the admin.`
              }
              action={
                <Button variant="outline" onClick={() => setClient("")}>
                  {isAdmin ? "Show all clients" : "Show my clients"}
                </Button>
              }
            />
          ) : (
            <section className="surface-panel min-w-0 overflow-hidden" aria-label="Rates">
              {isLoading ? (
                <RateTableSkeleton />
              ) : (
                <>
                  <CardHeading
                    picked={picked}
                    clients={clients}
                    rows={inForce}
                    belowStandard={belowStandard}
                    showCsm={isAdmin}
                    onWaiting={() => setView("waiting")}
                  />
                  {rows.length === 0 ? (
                    <EmptyState
                      bare
                      icon={Tags}
                      title={clients.length === 0 && !isAdmin ? "No clients yet" : "No rates yet"}
                      description={
                        clients.length === 0 && !isAdmin
                          ? "Ask the admin to assign your clients to you."
                          : picked?.waiting
                            ? "Its first rates are waiting for approval."
                            : "Add the rates one by one, or upload the rate card sheet."
                      }
                      action={
                        mode !== "view" && clients.length > 0 ? (
                          <div className="flex flex-wrap justify-center gap-2">
                            <Button onClick={() => setAdding(true)}>
                              <Plus className="mr-1.5 h-4 w-4" /> Add rate
                            </Button>
                            <Button variant="outline" onClick={() => setUploading(true)}>
                              <Upload className="mr-1.5 h-4 w-4" /> Upload
                            </Button>
                          </div>
                        ) : undefined
                      }
                    />
                  ) : (
                    <RateTable
                      key={`${view}:${client}`}
                      rows={rows}
                      standards={standards}
                      history={view === "history"}
                      oneClient={!!client.trim()}
                      isAdmin={isAdmin}
                      onPickClient={setClient}
                      onOpenWaiting={(r) => {
                        setClient(r.client.name);
                        setView("waiting");
                      }}
                      onEdit={setEditing}
                      onRemove={setRemoving}
                    />
                  )}
                </>
              )}
            </section>
          )}
        </div>
      )}

      <AlertDialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this rate?</AlertDialogTitle>
            <AlertDialogDescription>
              {removing &&
                `${removing.media.name} at ${short(removing.client.name)}, ${inr(removing.rate)}. Lines already priced keep their rate.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => removing && remove.mutate(removing.id)}
            >
              Remove rate
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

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
          initialClient={picked?.name ?? ""}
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
 * The clients this user may pick: a CSM the clients they own or back up, the admin every
 * client. Blank means every one of them.
 */
const useRateClients = (enabled = true) =>
  useQuery({
    queryKey: ["rate-card-clients"],
    queryFn: fetchRateCardClients,
    staleTime: 60_000,
    enabled,
  });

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
  const { data, isLoading } = useRateClients();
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

/**
 * One client: pick it, download its sheet with every line item, type the new rates, upload. Bulk:
 * one sheet with many clients. Either way only the line items with a rate change (2026-12-27).
 */
function UploadDialog({
  isAdmin,
  initialClient,
  saved,
  onClose,
  onSaved,
}: {
  isAdmin: boolean;
  initialClient: string;
  /** One from Drafts, to finish. */
  saved: FullUploadFix | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const fix = useSheetFix("RATES");
  const [result, setResult] = useState<RateImportResult | null>(null);
  const [auto, setAuto] = useState(true);
  // One from Drafts may hold many clients, so it opens as bulk.
  const [how, setHow] = useState<"one" | "bulk">(saved ? "bulk" : "one");
  const [client, setClient] = useState(initialClient);
  const bulk = how === "bulk";
  const short = useShortClient();
  const run = useMutation({
    /** `from`: a new file, one from Drafts, or null for the open sheet as corrected. */
    mutationFn: async (v: { from: File | FullUploadFix | null; preview: boolean }) => {
      if (!v.from && fix.isEmpty(1)) return null;
      const file = !v.from ? await fix.toFile() : v.from instanceof File ? await fix.open(v.from, (all) => all.slice(0, 1)) : await fix.resume(v.from);
      return importRateCards(file, v.preview, auto, bulk || (v.from && !(v.from instanceof File)) ? undefined : client);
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
            description: `${r.wait_count} of ${r.added} rate${r.added === 1 ? "" : "s"} wait for approval.${r.wait_count < r.added ? " The rest are live." : ""}`,
          });
        else
          toast.success("Rate card updated", {
            description: `${r.added} rate${r.added === 1 ? "" : "s"} live: ${r.added - r.replaced} new, ${r.replaced} updated.`,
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
    setHow("bulk");
    run.mutate({ from: saved, preview: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  const file = fix.sheets ? fix.fileName : "";
  /** A file checked for another client or the other way does not carry over. */
  const startOver = () => {
    fix.close();
    setResult(null);
  };
  const ready = bulk || !!client;
  const download = (what: Promise<void>) =>
    what.catch((e) => toast.error("Download failed", { description: friendlyError(e) }));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92dvh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Upload rates</DialogTitle>
          <DialogDescription>
            {bulk
              ? "One sheet for many clients. Columns: Client, Line item, Rate, Effective from (blank means today). Pick the client and line item from the lists in the template."
              : "The template lists every line item with the client's current rate, the most used first. Type only the new rates; blank means no change."}{" "}
            Rates not in the sheet stay as they are.
            {!isAdmin && " Rates below the standard, or with no standard, wait for the admin."}
          </DialogDescription>
        </DialogHeader>
        <ViewTabs
          label="How to upload"
          className="w-fit"
          value={how}
          onChange={(v) => {
            if (v === how || run.isPending) return;
            startOver();
            setHow(v);
          }}
          views={[
            { key: "one", label: "One client" },
            { key: "bulk", label: "Bulk upload" },
          ]}
        />
        {!bulk && (
          <div className="space-y-1.5">
            <Label htmlFor="upload-client">Client *</Label>
            <RateClientPicker
              id="upload-client"
              value={client}
              onChange={(v) => {
                if (v === client || run.isPending) return;
                startOver();
                setClient(v);
              }}
              className="h-10"
              placeholder="Pick the client first"
            />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={!ready}
            onClick={() => download(downloadRateTemplate(bulk ? undefined : client))}
          >
            <FileSpreadsheet className="mr-1.5 h-4 w-4" /> {bulk ? "Bulk template" : "Download template"}
          </Button>
          {bulk && (
            <Button variant="outline" size="sm" onClick={() => download(downloadRateExport())}>
              <Download className="mr-1.5 h-4 w-4" /> {isAdmin ? "All current rates" : "My clients' current rates"}
            </Button>
          )}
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
          <Button size="sm" onClick={() => fileRef.current?.click()} disabled={!ready || run.isPending}>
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
              <strong>{result.row_count}</strong> rate{result.row_count === 1 ? "" : "s"} to save
              {result.unchanged > 0 && `. ${result.unchanged} already on the card, left as ${result.unchanged === 1 ? "it is" : "they are"}`}
            </p>
            {result.clients.length > 0 && (
              <ul className="rounded-lg border bg-muted/40 p-2 text-xs">
                {result.clients.map((c) => (
                  <li key={c.client}>
                    <strong><ClientName name={c.client} /></strong>: {c.rows - c.replaces} new, {c.replaces} updated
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
              : `${isAdmin ? "Save" : "Send"} ${result?.row_count ?? 0} rate${result?.row_count === 1 ? "" : "s"}${isAdmin || !result?.wait_count ? "" : ` (${result.wait_count} to approve)`}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
