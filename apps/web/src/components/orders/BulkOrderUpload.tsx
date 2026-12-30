import { NameText } from "@/components/common/NameText";
import { askConfirm } from "@/lib/title-case";
import { ClientName, useShortClient } from "@/components/common/ClientName";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, Download, ExternalLink, Loader2, Send, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiErrorMessage, csmLabel, fetchCsmOptions } from "@/api/allocation";
import {
  createBulkOrders,
  downloadOrderTemplate,
  previewBulkOrders,
  type BulkOrder,
} from "@/api/orders";
import {
  MASTER_KIND_LABELS,
  requestNames,
  toastMissingNames,
  type CheckedBulkPreview,
  type MissingName,
} from "@/api/nameRequests";
import { useAuth } from "@/lib/auth-store";
import { inr } from "@/lib/format";
import { friendlyError } from "@/lib/friendly-error";
import { remarkLabel } from "@/lib/constants";
import { saveSheetDrafts } from "@/api/drafts";
import { AutoCreateBox } from "@/components/drafts/Drafts";
import { FixThis } from "@/components/uploads/FixThis";
import { UnfinishedUploads } from "@/components/uploads/UnfinishedUploads";
import { useSavedFix, useSheetFix } from "@/components/uploads/useSheetFix";
import type { FullUploadFix } from "@/api/uploadFixes";
import { ClientCombobox, LocationCombobox, MediaCombobox, RequestNameDialog } from "./AutocompleteComboboxes";

const PICKERS = { CLIENT: ClientCombobox, LOCATION: LocationCombobox, MEDIA: MediaCombobox };
const COLUMN = { CLIENT: "client", LOCATION: "location", MEDIA: "media" } as const;
/** Worked out by the system, so not asked for in the Fix this block. */
const IGNORED = ["s.no", "order no", "total sft", "amount"];
const same = (a: unknown, b: string) => String(a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

const dayLabel = (d: string) => {
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y}`;
};

const nameId = (m: MissingName) => `${m.kind}:${m.name.trim().toLowerCase()}`;
const rowList = (rows: number[]) => (rows.length === 1 ? `Row ${rows[0]}` : `Rows ${rows.join(", ")}`);

const tripAmount = (t: { km: number; rate: number }) => Math.round(t.km * t.rate * 100) / 100;
const totalsOf = (o: BulkOrder) => {
  const items = o.stores.flatMap((s) => s.items);
  return {
    items: items.length,
    sft: items.reduce((n, i) => n + i.total_sft, 0),
    amount: items.reduce((n, i) => n + i.amount, 0) + (o.transport ? tripAmount(o.transport) : 0),
  };
};

/**
 * Upload the company's order sheet, check each client's order, then save them all. An admin
 * also picks the CSM each order goes to; a CSM's orders are their own.
 */
export function BulkOrderUpload({ pickCsm, ordersLink }: { pickCsm: boolean; ordersLink: "/employee/orders" | "/admin/orders" }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement>(null);
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN";
  const [preview, setPreview] = useState<CheckedBulkPreview | null>(null);
  /** Missing names already asked for from this screen. */
  const [asked, setAsked] = useState<Set<string>>(new Set());
  const [askFor, setAskFor] = useState<MissingName | null>(null);
  const [askingAll, setAskingAll] = useState(false);
  const [csmFor, setCsmFor] = useState<Record<string, number>>({});
  const [created, setCreated] = useState<{ order_no: string; client_name: string }[] | null>(null);
  const short = useShortClient();
  const [auto, setAuto] = useState(true);
  const draftsLink = ordersLink === "/admin/orders" ? "/admin/drafts" : "/employee/drafts";

  const { data: csmData } = useQuery({
    queryKey: ["work-jobs", "csm-options"],
    queryFn: fetchCsmOptions,
    enabled: pickCsm,
  });

  const fix = useSheetFix("ORDERS");
  const savedFix = useSavedFix("ORDERS");

  /** Off the screen; an upload with wrong rows stays in Drafts. */
  const clear = () => {
    fix.close();
    setPreview(null);
    setCsmFor({});
    setAsked(new Set());
    if (fileRef.current) fileRef.current.value = "";
  };

  const read = useMutation({
    /** A new file, one from Drafts, or null: the open sheet again, as corrected. */
    mutationFn: async (from: File | FullUploadFix | null): Promise<CheckedBulkPreview | null> => {
      if (!from && fix.isEmpty(preview?.header_row ?? 1)) return null;
      const file = !from ? await fix.toFile() : from instanceof File ? await fix.open(from, (all) => all.slice(0, 1)) : await fix.resume(from);
      return previewBulkOrders(file);
    },
    onMutate: (from) => {
      if (!from) return;
      setPreview(null);
      setCreated(null);
      setCsmFor({});
      setAsked(new Set());
    },
    onSuccess: (p) => {
      // Every row was removed or submitted.
      if (!p) {
        void fix.finish();
        return clear();
      }
      // A sheet from before 2026-12-29 has no transportation columns: they are added, so the red block can ask for them.
      if (!((p.cols.km ?? -1) >= 0) && p.errors.some((e) => e.message.startsWith("This store is Out of Base City"))) {
        const at = Math.max(...fix.rows().map((r) => r.length));
        fix.setCell(p.header_row, at, "Transport Km");
        fix.setCell(p.header_row, at + 1, "Transport Rate");
        read.mutate(null);
        return;
      }
      setPreview(p);
      const all = [...p.orders, ...(p.held ?? [])];
      fix.checked(p.wrong_rows + all.filter((o) => o.owner_problem).length);
      // Each client's own CSM is picked for the admin by default.
      setCsmFor((picked) => ({ ...Object.fromEntries(all.filter((o) => o.client_csm).map((o) => [o.client_name, o.client_csm!.id])), ...picked }));
    },
    onError: (err, from) => {
      if (from instanceof File) void fix.finish();
      toast.error("Could not read the file", { description: friendlyError(err, "Please try again.") });
    },
  });
  const resumed = useRef(0);
  useEffect(() => {
    if (!savedFix || resumed.current === savedFix.id) return;
    resumed.current = savedFix.id;
    read.mutate(savedFix);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedFix]);

  const rowsOf = (list: BulkOrder[]) => {
    // By the name as typed on the sheet, which may differ in capitals from the order's.
    const at = preview!.cols.client!;
    const typed = list.map((o) => String(fix.rows()[o.first_row - 1]?.[at] ?? o.client_name));
    return (row: unknown[], n: number) => n > preview!.header_row && typed.some((name) => same(row[at], name));
  };
  /** Takes clients off the sheet once submitted or not wanted, and checks what is left. */
  const takeOff = (list: BulkOrder[]) => {
    fix.clearRows(rowsOf(list));
    read.mutate(null);
  };

  const save = useMutation({
    mutationFn: async () => {
      const withCsm = <T extends BulkOrder>(list: T[]) => list.map((o) => ({ ...o, csm_user_id: pickCsm ? csmFor[o.client_name] : undefined }));
      const { orders: made } = ready.length ? await createBulkOrders(withCsm(ready)) : { orders: [] };
      // The orders are saved by now, so a failure here must not read as "nothing was saved".
      const kept = readyHeld.length ? await saveSheetDrafts(withCsm(readyHeld), auto, fix.fileName || undefined).then((r) => r.drafts.length).catch((e) => (made.length ? friendlyError(e) : Promise.reject(e))) : 0;
      return { made, kept };
    },
    onSuccess: ({ made, kept }) => {
      if (typeof kept === "string") {
        setCreated(made);
        toast.error(`${made.length} order(s) created, but the draft was not saved`, { description: kept });
        takeOff(ready);
        qc.invalidateQueries({ queryKey: ["orders"] });
        return;
      }
      setCreated((before) => (made.length ? [...(before ?? []), ...made] : before));
      qc.invalidateQueries({ queryKey: ["drafts"] });
      toast.success([made.length && `${made.length} order(s) created`, kept && `${kept} saved as draft`].filter(Boolean).join(", "), kept ? { action: { label: "See drafts", onClick: () => void navigate({ to: draftsLink }) } } : undefined);
      qc.invalidateQueries({ queryKey: ["orders"] });
      qc.invalidateQueries({ queryKey: ["order-sequence"] });
      // Clients with a row still to fix stay on the screen; with none left it clears itself.
      takeOff([...ready, ...readyHeld]);
    },
    onError: (err) => {
      if (!toastMissingNames(err, { isAdmin })) toast.error("Nothing was saved", { description: apiErrorMessage(err, "Please try again.") });
    },
  });

  const handleTemplate = async () => {
    try {
      await downloadOrderTemplate();
    } catch (err: any) {
      toast.error("Could not download template", { description: err?.message });
    }
  };

  const orders = preview?.orders ?? [];
  const held = preview?.held ?? [];
  const everyOrder = [...orders, ...held];
  /** A client this person may not order for (D8), or a CSM picked who does not own it. */
  const ownerIssue = (o: (typeof orders)[number]) => {
    if (o.owner_problem) return o.owner_problem;
    const picked = csmFor[o.client_name];
    if (!pickCsm || !picked) return null;
    // The client's CSM in the branch of the one picked.
    const branch = csmData?.csms.find((c) => c.id === picked)?.branch_id;
    const own = o.client_csms?.find((r) => r.branch_id === branch);
    if (!own?.csm || picked === own.csm.id || picked === own.backup?.id) return null;
    return `${short(o.client_name)} is ${own.csm.name}'s client${own.backup ? ` (backup ${own.backup.name})` : ""}. Pick them.`;
  };
  // A client that is not theirs holds back only its own order, as a wrong row does.
  const ready = orders.filter((o) => !ownerIssue(o));
  const readyHeld = held.filter((o) => !ownerIssue(o));
  const everyCsmPicked = !pickCsm || [...ready, ...readyHeld].every((o) => csmFor[o.client_name]);
  const busy = save.isPending || read.isPending;
  const canSave = ready.length + readyHeld.length > 0 && everyCsmPicked && !busy;
  // A client naming something not in Master Library waits whole as a draft; the others are created.
  const missingNames = preview?.missing_names ?? [];
  const rejectedRows = preview?.rejected_rows ?? [];
  const rejectedCount = preview?.rejected_count ?? rejectedRows.length;
  const notAsked = missingNames.filter((m) => !asked.has(nameId(m)));
  const markAsked = (names: MissingName[]) => setAsked((prev) => new Set([...prev, ...names.map(nameId)]));
  const askAll = async () => {
    setAskingAll(true);
    try {
      await requestNames(notAsked);
      markAsked(notAsked);
    } finally {
      setAskingAll(false);
    }
  };

  return (
    <div className="space-y-4">
      <section className="surface-panel p-4">
        <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
          <Button variant="outline" onClick={handleTemplate}>
            <Download className="mr-2 h-4 w-4" /> Download template
          </Button>
          <input
            ref={fileRef}
            type="file"
            aria-label="Excel file to upload"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={read.isPending || save.isPending}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) read.mutate(file);
            }}
            className="block w-full min-w-0 text-sm sm:w-auto sm:flex-1 file:mr-3 file:rounded-lg file:border file:bg-muted file:px-3 file:py-1.5 file:text-sm"
          />
          {read.isPending && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </div>
        <details className="mt-3 border-t pt-3">
          <summary className="cursor-pointer text-sm font-medium text-primary">How it works</summary>
          <ul className="mt-2 list-disc pl-5 text-sm text-muted-foreground space-y-1">
            <li>One row is one item. Each <strong>Client Name</strong> becomes one order.</li>
            <li>The first date on a client's rows is the order date.</li>
            <li>S.No, Order No, Total SFT and Amount in the file are ignored. The system gives the number and works out the SFT and Amount.</li>
            <li>A new client, location or line item keeps that client's order as a <strong>draft</strong> until the admin approves the name.</li>
            <li>When a store is <strong>Out of Base City</strong>, enter Transport Km (up and down, for all such stores) and Transport Rate once for that client.</li>
            <li>A row with a mistake is left out and shown in red. Its client's order can be submitted once you <strong>fix</strong> it.</li>
            <li>Nothing is saved until you check the orders below and press create.</li>
          </ul>
        </details>
      </section>

      {created && (
        <section className="rounded-xl border border-success/30 bg-success/5 p-4 text-sm">
          <div className="flex items-center gap-2 font-semibold text-success">
            <CheckCircle2 className="h-5 w-5" /> {created.length} order(s) created
          </div>
          <ul className="mt-2 space-y-0.5 text-muted-foreground">
            {created.map((o) => (
              <li key={o.order_no}>
                <span className="font-medium text-foreground">{o.order_no}</span> <ClientName name={o.client_name} />
              </li>
            ))}
          </ul>
          <Link to={ordersLink} className="mt-2 inline-block font-medium text-primary underline-offset-4 hover:underline">
            Go to orders
          </Link>
        </section>
      )}

      {!preview && !read.isPending && <UnfinishedUploads kind="ORDERS" />}

      {preview && (
        <FixThis
          fix={fix}
          problems={preview.errors}
          wrongRows={preview.wrong_rows}
          headerRow={preview.header_row}
          hide={IGNORED}
          onCheck={() => read.mutate(null)}
          checking={busy}
          blocks={
            preview.blocks_all ? (
              "A row with no client name could belong to any order, so no order can be submitted until it is right."
            ) : (
              <>
                <strong>{preview.blocked_clients.map((c) => short(c)).join(", ")}</strong> cannot be submitted until {preview.wrong_rows === 1 ? "this row is" : "these rows are"} right.
                {everyOrder.length > 0 && " The other clients below can."}
              </>
            )
          }
        />
      )}

      {rejectedCount > 0 && (
        <section className="overflow-hidden rounded-xl border border-warning/30 bg-warning/5">
          <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-5 w-5 text-warning" /> {held.length} order(s) wait for the admin: names not in Master Library
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {isAdmin ? "Add these names in Master Library, or pick the right one here. " : "Request each name, or pick the right one here. "}
                The orders are saved as drafts, so you do not upload the sheet again.
              </p>
            </div>
            {isAdmin ? (
              <Button asChild variant="outline" size="sm" className="shrink-0">
                <a href="/admin/master-library" target="_blank" rel="noopener">
                  <ExternalLink className="mr-2 h-4 w-4" /> Open Master Library
                </a>
              </Button>
            ) : (
              notAsked.length > 1 && (
                <Button variant="outline" size="sm" className="shrink-0" onClick={askAll} disabled={askingAll}>
                  {askingAll ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
                  Request all {notAsked.length}
                </Button>
              )
            )}
          </div>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-24">Type</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Sheet rows</TableHead>
                  <TableHead className="min-w-[13rem]">Use a name from the list</TableHead>
                  {!isAdmin && <TableHead className="w-32 text-right">Ask the admin</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {missingNames.map((m) => {
                  const Picker = PICKERS[m.kind];
                  return (
                  <TableRow key={nameId(m)}>
                    <TableCell className="text-muted-foreground">{MASTER_KIND_LABELS[m.kind]}</TableCell>
                    <TableCell className="font-medium">{m.name}</TableCell>
                    <TableCell className="text-sm">{rowList(m.rows)}</TableCell>
                    <TableCell>
                      <Picker
                        value=""
                        disabled={busy}
                        className="h-9"
                        onChange={(v) => {
                          if (!v) return;
                          for (const row of m.rows) fix.setCell(row, preview!.cols[COLUMN[m.kind]]!, v);
                          read.mutate(null);
                        }}
                      />
                    </TableCell>
                    {!isAdmin && (
                      <TableCell className="text-right">
                        {asked.has(nameId(m)) ? (
                          <span className="text-xs text-muted-foreground">Requested</span>
                        ) : (
                          <Button variant="ghost" size="sm" className="h-8 text-primary" onClick={() => setAskFor(m)}>
                            Request it
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          {rejectedRows.length > 0 && (
            <details className="border-t border-warning/20 px-4 py-3">
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Show each row</summary>
              <ul className="mt-2 space-y-0.5 text-sm">
                {rejectedRows.map((r) => (
                  <li key={r.row}>
                    <span className="font-medium">Row {r.row}</span>
                    <span className="text-muted-foreground">
                      {" "}· {r.missing.map((m) => `${MASTER_KIND_LABELS[m.kind]} '${m.name}'`).join(", ")}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}

      {askFor && (
        <RequestNameDialog
          kind={askFor.kind}
          open
          initialName={askFor.name}
          onOpenChange={(o) => !o && setAskFor(null)}
          onSent={() => markAsked([askFor])}
        />
      )}

      {everyOrder.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            Check {everyOrder.length} order(s)
          </h3>
          {everyOrder.map((o) => {
            const totals = totalsOf(o);
            const waits = held.some((h) => h === o);
            return (
              <div key={o.client_name} className="surface-panel p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 font-semibold">
                      <ClientName name={o.client_name} />
                      {waits && <span className="rounded-full bg-brand-orange/15 px-2 py-0.5 text-xs font-medium text-brand-orange">Draft</span>}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {waits ? "Number given after approval" : o.expected_order_no ? `About ${o.expected_order_no}` : "Number given on saving"} · {dayLabel(o.date)} · {o.stores.length} store(s) · {totals.items} item(s)
                    </div>
                    <div className="mt-1 text-sm">
                      {totals.sft.toFixed(2)} SFT · <span className="font-medium">{inr(totals.amount)}</span>
                    </div>
                    {o.transport && (
                      <div className="mt-1 text-xs text-muted-foreground">
                        Transportation: {o.transport.km} km x {inr(o.transport.rate)} = <span className="font-medium text-foreground">{inr(tripAmount(o.transport))}</span>
                      </div>
                    )}
                    {ownerIssue(o) && <div className="mt-1 text-xs text-destructive">{ownerIssue(o)}</div>}
                    {o.has_other_dates && (
                      <div className="mt-1 text-xs text-warning">
                        This client's rows have more than one date. The order keeps {dayLabel(o.date)} only.
                      </div>
                    )}
                  </div>
                  <div className="flex items-start gap-2">
                  {pickCsm && (
                    <div className="w-full sm:w-56">
                      <Select
                        value={csmFor[o.client_name] ? String(csmFor[o.client_name]) : undefined}
                        onValueChange={(v) => setCsmFor((m) => ({ ...m, [o.client_name]: Number(v) }))}
                      >
                        <SelectTrigger aria-label={`CSM for ${short(o.client_name)}`}>
                          <SelectValue placeholder="Pick a CSM" />
                        </SelectTrigger>
                        <SelectContent>
                          {(csmData?.csms ?? []).map((c) => (
                            <SelectItem key={c.id} value={String(c.id)}>{csmLabel(c)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="shrink-0 text-destructive"
                      aria-label={`Remove ${short(o.client_name)} from this upload`}
                      disabled={busy}
                      onClick={() => askConfirm(`Remove ${short(o.client_name)} from this upload? Its order will not be created.`) && takeOff([o])}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <details className="mt-3">
                  <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Show the rows</summary>
                  <div className="mt-2 overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Location</TableHead>
                          <TableHead>Store Name</TableHead>
                          <TableHead>Media</TableHead>
                          <TableHead className="text-right">W</TableHead>
                          <TableHead className="text-right">H</TableHead>
                          <TableHead className="text-right">Qty</TableHead>
                          <TableHead className="text-right">SFT</TableHead>
                          <TableHead className="text-right">Rate</TableHead>
                          <TableHead className="text-right">Amount</TableHead>
                          <TableHead>Remark</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {o.stores.flatMap((s) =>
                          s.items.map((it, i) => (
                            <TableRow key={`${s.store_name}-${s.location}-${i}`}>
                              <TableCell><NameText>{s.location}</NameText></TableCell>
                              <TableCell>{s.store_name}</TableCell>
                              <TableCell><NameText>{it.media}</NameText></TableCell>
                              <TableCell className="text-right">{it.width_inches || "–"}</TableCell>
                              <TableCell className="text-right">{it.height_inches || "–"}</TableCell>
                              <TableCell className="text-right">{it.qty}</TableCell>
                              <TableCell className="text-right">{it.total_sft.toFixed(2)}</TableCell>
                              <TableCell className="text-right">{it.rate}</TableCell>
                              <TableCell className="text-right">{inr(it.amount)}</TableCell>
                              <TableCell className="text-muted-foreground">
                                {it.remarks ? `${remarkLabel(it.remarks as Parameters<typeof remarkLabel>[0])}${it.remarks_other_text ? `: ${it.remarks_other_text}` : ""}` : "—"}
                              </TableCell>
                            </TableRow>
                          )),
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </details>
              </div>
            );
          })}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-end">
            {!everyCsmPicked && (
              <span className="text-xs text-muted-foreground">Pick a CSM for every order first.</span>
            )}
            {readyHeld.length > 0 && <AutoCreateBox value={auto} onChange={setAuto} className="sm:mr-auto" />}
            <Button variant="outline" onClick={clear} disabled={save.isPending}>Cancel</Button>
            <Button onClick={() => save.mutate()} disabled={!canSave}>
              {save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
              {[ready.length > 0 && `Create ${ready.length} order(s)`, readyHeld.length > 0 && `${ready.length ? "save" : "Save"} ${readyHeld.length} draft(s)`].filter(Boolean).join(" and ") || "Create orders"}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
