import { NameText } from "@/components/common/NameText";
import { useTableTools } from "@/components/common/TableTools";
import { useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  ChevronRight,
  Clock,
  Download,
  FileSignature,
  FileSpreadsheet,
  FileText,
  Presentation,
  Link2,
  Loader2,
  MapPin,
  Search,
  Share2,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { rowOpen } from "@/hooks/useRowLink";
import { friendlyError } from "@/lib/friendly-error";
import { isReadOnlyRole, useAuth } from "@/lib/auth-store";
import { EditTaskDialog } from "./RecceTaskUpload";
import { CloseRecceDialog, ClosedBadge, ClosedLine, ReopenRecce } from "./CloseRecce";
import { Corrections, DueDate } from "./RecceTaskBits";
import { InstallBadge, InstallSection, afterStamp } from "./InstallSection";
import { RecceFiles, saveFile, shareFile } from "./RecceFiles";
import {
  deleteRecce,
  exportReccesPdf,
  exportReccesPptx,
  fetchRecceFile,
  type ReportKind,
  exportReccesXlsx,
  fetchRecce,
  fetchRecceSettings,
  fetchRecces,
  linkRecceOrder,
  saveRecceContacts,
  saveRecceHouseAdmin,
  saveRecceSettings,
  type RecceContacts,
  type RecceSocial,
  type RecceRow,
} from "@/api/recces";

/**
 * Recces for the office (owner, 2026-12-12): the Admin sees all, a CSM the recces of their
 * clients. Open one to make its PDF or PPT (for 60 days after submit), download or share it, or
 * link it to the order made from it. Tick several for one merged PDF or one Excel file.
 */

const MAX_EXPORT = 100;
const MAX_EXPORT_PDF = 30;

export const recceDate = (s: string | null) =>
  s
    ? new Date(s).toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "–";

const shortDate = (s: string) =>
  new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/** Not submitted, PDF/PPT can be made (until the photos go), or photos cleared after 60 days. */
export function RecceStatusBadge({
  row,
}: {
  row: Pick<RecceRow, "status" | "can_make" | "clears_at">;
}) {
  if (row.status === "DRAFT") {
    return (
      <Badge variant="outline" className="whitespace-nowrap text-muted-foreground">
        Not submitted
      </Badge>
    );
  }
  return row.can_make ? (
    <Badge
      variant="outline"
      className="whitespace-nowrap border-emerald-300 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
    >
      {row.clears_at ? `PDF/PPT until ${shortDate(row.clears_at)}` : "PDF/PPT ready to make"}
    </Badge>
  ) : (
    <Badge variant="outline" className="whitespace-nowrap text-muted-foreground">
      <Clock className="mr-1 h-3 w-3" /> Photos cleared
    </Badge>
  );
}

export function NewAreaBadge() {
  return (
    <Badge
      variant="outline"
      className="whitespace-nowrap border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
      title="This area is not in the Locations list yet. The Admin approves it before an order is linked."
    >
      New area
    </Badge>
  );
}

/** What was given to Pasters and Helpers and has not come back yet. */
function AssignedRecces() {
  const { user } = useAuth();
  const canChange = !isReadOnlyRole(user?.role);
  const [editing, setEditing] = useState<RecceRow | null>(null);
  const { data } = useQuery({
    queryKey: ["recces", "assigned"],
    queryFn: () => fetchRecces({ assigned: "1", page_size: 200 }),
  });
  if (!data?.recces.length) return null;
  return (
    <section className="surface-panel overflow-hidden">
      <h2 className="border-b px-4 py-3 text-sm font-semibold">
        Assigned, not submitted yet ({data.total})
      </h2>
      <ul className="max-h-72 divide-y overflow-y-auto text-sm">
        {data.recces.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
            <div className="min-w-0 flex-1 basis-48">
              <div className="font-medium">{r.store_name}</div>
              <div className="text-xs text-muted-foreground">
                {[r.client_label, r.area_name].filter(Boolean).join(" · ")}
              </div>
              <DueDate due={r.due_date} />
              <Corrections changes={r.changes} />
            </div>
            <div className="text-right">
              <div>{r.creator.name}</div>
              <div className="text-xs text-muted-foreground">Given {shortDate(r.created_at)}</div>
            </div>
            {canChange && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setEditing(r)}
                aria-label={`Change the Recce of ${r.store_name}`}
              >
                Change
              </Button>
            )}
          </li>
        ))}
      </ul>
      {editing && <EditTaskDialog key={editing.id} recce={editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

/** A made export, kept on screen with Download and Share so the page is never left. */
function ExportReady({ file, onClose }: { file: File; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Export ready</DialogTitle>
          <DialogDescription className="break-all">{file.name}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button variant="outline" className="h-11" onClick={() => saveFile(file)}>
            <Download className="mr-1.5 h-4 w-4" /> Download
          </Button>
          <Button
            className="h-11"
            onClick={() => shareFile(file, file.name).catch((e) => toast.error(friendlyError(e)))}
          >
            <Share2 className="mr-1.5 h-4 w-4" /> Share
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RecceOffice() {
  const { user } = useAuth();
  const navigate = useNavigate();
  // The Admin and CSMs turn picked Recces into a quotation (owner, 2026-12-14).
  const canQuote = user?.role === "ADMIN" || user?.role === "CSM";
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<"all" | "waiting" | "closed" | "available" | "cleared">("all");
  const [closing, setClosing] = useState<RecceRow | null>(null);
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState<"pdf" | "pptx" | "xlsx" | null>(null);
  const [ready, setReady] = useState<File | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const list = useQuery({
    queryKey: ["recces", "office", { search, show, page }],
    queryFn: () =>
      fetchRecces({
        q: search,
        status: "SUBMITTED",
        files: show === "available" || show === "cleared" ? show : "",
        order: show === "waiting" || show === "closed" ? show : "",
        page,
        page_size: 50,
      }),
    placeholderData: keepPreviousData,
  });
  const t = useTableTools(list.data?.recces, {
    Recce: (r) => r.recce_no ?? "",
    Store: (r) => r.store_name,
    Client: (r) => r.client_label,
    Paster: (r) => r.creator.name,
    Submitted: { date: (r) => r.submitted_at },
    SFT: { number: (r) => r.total_sft },
    Order: (r) => r.order?.order_no ?? (r.closed ? "Closed" : "Not linked"),
  });
  const rows = t.rows;
  const pages = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.page_size)) : 1;
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const pickedRows = rows.filter((r) => picked.has(r.id));
  const pdfable = pickedRows.filter((r) => r.can_make).length;

  const toggle = (id: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else if (n.size < MAX_EXPORT) n.add(id);
      else toast.error(`Up to ${MAX_EXPORT} Recces at a time.`);
      return n;
    });
  const toggleAll = () =>
    setPicked((s) => {
      const n = new Set(s);
      if (allPicked) rows.forEach((r) => n.delete(r.id));
      else rows.slice(0, Math.max(0, MAX_EXPORT - n.size)).forEach((r) => n.add(r.id));
      return n;
    });
  // In the order the rows are shown, so the merged PDF reads top to bottom like the list.
  const pickedIds = () => [
    ...pickedRows.map((r) => r.id),
    ...[...picked].filter((id) => !rows.some((r) => r.id === id)),
  ];

  const exportPdf = async () => {
    const ids = pickedIds();
    if (ids.length > MAX_EXPORT_PDF) {
      toast.error(`One PDF can hold up to ${MAX_EXPORT_PDF} Recces. Use Excel for more.`);
      return;
    }
    setBusy("pdf");
    try {
      const out = await exportReccesPdf(ids);
      if (out.skipped) {
        toast.info(
          `${out.skipped} picked Recce${out.skipped === 1 ? " was" : "s were"} left out: their photos were cleared after 60 days.`,
        );
      }
      setReady(out.file);
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };
  const exportPptx = async () => {
    const ids = pickedIds();
    if (ids.length > MAX_EXPORT_PDF) {
      toast.error(`One PPT can hold up to ${MAX_EXPORT_PDF} Recces. Use Excel for more.`);
      return;
    }
    setBusy("pptx");
    try {
      const out = await exportReccesPptx(ids);
      if (out.skipped) {
        toast.info(
          `${out.skipped} picked Recce${out.skipped === 1 ? " was" : "s were"} left out: their photos were cleared after 60 days.`,
        );
      }
      setReady(out.file);
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };
  /** One Recce's PDF or PPT straight from its row (owner, 2026-12-13), for the Admin and CSMs. */
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const rowFile = async (id: number, kind: ReportKind) => {
    setRowBusy(`${id}-${kind}`);
    try {
      saveFile(await fetchRecceFile(id, kind));
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setRowBusy(null);
    }
  };
  const exportXlsx = async () => {
    setBusy("xlsx");
    try {
      setReady(await exportReccesXlsx(pickedIds()));
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <AssignedRecces />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            className="h-10 pl-9"
            placeholder="Search Recce no, store, area, client or paster"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
        <Select
          value={show}
          onValueChange={(v) => {
            setShow(v as typeof show);
            setPage(1);
          }}
        >
          <SelectTrigger className="h-10 sm:w-64" aria-label="Which Recces to show">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Recces</SelectItem>
            <SelectItem value="waiting">Waiting for an order</SelectItem>
            <SelectItem value="closed">Closed without an order</SelectItem>
            <SelectItem value="available">PDF/PPT can be made</SelectItem>
            <SelectItem value="cleared">Photos cleared (details only)</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {picked.size > 0 && (
        <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border bg-card p-2.5 shadow-sm">
          <span className="px-1 text-sm font-medium">{picked.size} picked</span>
          <Button
            size="sm"
            onClick={exportPdf}
            disabled={!!busy || pdfable === 0}
            title="Only Recces submitted today still have photos"
          >
            {busy === "pdf" ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <FileText className="mr-1.5 h-4 w-4" />
            )}
            {busy === "pdf"
              ? "Making PDF…"
              : `One PDF${pdfable < pickedRows.length ? ` (${pdfable} from today)` : ""}`}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={exportPptx}
            disabled={!!busy || pdfable === 0}
            title="Only Recces that still have photos"
          >
            {busy === "pptx" ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <Presentation className="mr-1.5 h-4 w-4" />
            )}
            {busy === "pptx" ? "Making PPT…" : "One PPT"}
          </Button>
          <Button size="sm" variant="outline" onClick={exportXlsx} disabled={!!busy}>
            {busy === "xlsx" ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <FileSpreadsheet className="mr-1.5 h-4 w-4" />
            )}
            Excel
          </Button>
          {canQuote && (
            <Button
              size="sm"
              variant="outline"
              disabled={!!busy}
              title="The picked Recces' measurements become quotation lines. Pick Recces of one client."
              onClick={() =>
                navigate({
                  to: user?.role === "ADMIN" ? "/admin/quotations/new" : "/employee/quotations/new",
                  search: { recces: pickedIds().join(",") },
                })
              }
            >
              <FileSignature className="mr-1.5 h-4 w-4" />
              Make quotation
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
            Clear
          </Button>
        </div>
      )}

      {list.isLoading ? (
        <LoadingState label="Loading Recces…" />
      ) : list.error ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : rows.length === 0 && !t.narrowed ? (
        <div className="surface-panel p-10 text-center text-sm text-muted-foreground">
          {search
            ? "No matching Recces."
            : show === "closed"
              ? "No Recce was closed without an order."
              : show === "waiting"
                ? "No Recce waits for an order."
                : "No submitted recces here yet. Pasters submit them from their phones."}
        </div>
      ) : (
        <div className="surface-panel overflow-x-auto">
          {t.narrowed && <div className="border-b p-2">{t.clearFilters}</div>}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    checked={allPicked}
                    onCheckedChange={toggleAll}
                    aria-label="Pick all Recces on this page"
                  />
                </TableHead>
                <TableHead>Recce{t.filter("Recce")}</TableHead>
                <TableHead>Store{t.filter("Store")}</TableHead>
                <TableHead className="hidden lg:table-cell">Client{t.filter("Client")}</TableHead>
                <TableHead className="hidden md:table-cell">Paster{t.filter("Paster")}{t.filter("Submitted")}</TableHead>
                <TableHead className="text-right">Measurements · SFT{t.filter("SFT")}</TableHead>
                <TableHead className="hidden md:table-cell">Order{t.filter("Order")}</TableHead>
                <TableHead>Files</TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow
                  key={r.id}
                  data-focus={r.id}
                  data-state={picked.has(r.id) ? "selected" : undefined}
                  {...rowOpen(() => setOpen(r.id))}
                >
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Checkbox
                      checked={picked.has(r.id)}
                      onCheckedChange={() => toggle(r.id)}
                      aria-label={`Pick ${r.recce_no}`}
                    />
                  </TableCell>
                  <TableCell>
                    <div className="font-mono text-sm font-semibold">{r.recce_no ?? "–"}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {r.closed && <ClosedBadge />}
                      <RecceStatusBadge row={r} />
                      <InstallBadge state={r.install} />
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="font-medium">{r.store_name}</div>
                    <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                      <NameText>{r.area_name}</NameText> {r.area_is_new && <NewAreaBadge />}
                    </div>
                    <div className="text-xs text-muted-foreground lg:hidden">{r.client_label}</div>
                    {/* The Order column, where this stands on a computer, is hidden on a phone. */}
                    <div className="md:hidden">
                      <OrderState row={r} onClose={setClosing} phone />
                    </div>
                  </TableCell>
                  <TableCell className="hidden lg:table-cell">{r.client_label}</TableCell>
                  <TableCell className="hidden md:table-cell">
                    <div>{r.creator.name}</div>
                    <div className="text-xs text-muted-foreground">{recceDate(r.submitted_at)}</div>
                  </TableCell>
                  <TableCell className="text-right">
                    <div>{r.works}</div>
                    <div className="text-xs font-semibold">{r.total_sft.toFixed(2)}</div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <OrderState row={r} onClose={setClosing} />
                  </TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    {r.can_make ? (
                      <div className="flex gap-1">
                        {(
                          [
                            ["pdf", "PDF", FileText],
                            ["pptx", "PPT", Presentation],
                          ] as const
                        ).map(([kind, text, Icon]) => (
                          <Button
                            key={kind}
                            size="sm"
                            variant="outline"
                            className="h-8 px-2"
                            disabled={!!rowBusy}
                            onClick={() => void rowFile(r.id, kind)}
                            aria-label={`Download the ${text} of ${r.recce_no}`}
                          >
                            {rowBusy === `${r.id}-${kind}` ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Icon className="h-3.5 w-3.5" />
                            )}
                            <span className="ml-1 text-xs">{text}</span>
                          </Button>
                        ))}
                      </div>
                    ) : (
                      <span className="text-xs text-muted-foreground">Details only</span>
                    )}
                  </TableCell>
                  <TableCell>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button
            size="sm"
            variant="outline"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            Previous
          </Button>
          <span className="text-muted-foreground">
            Page {page} of {pages}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={page >= pages}
            onClick={() => setPage((p) => p + 1)}
          >
            Next
          </Button>
        </div>
      )}

      {open !== null && (
        <RecceDialog
          id={open}
          onClose={() => setOpen(null)}
          onDeleted={() => {
            setPicked((s) => {
              const n = new Set(s);
              n.delete(open);
              return n;
            });
            setOpen(null);
          }}
        />
      )}
      {closing && (
        <CloseRecceDialog
          id={closing.id}
          name={[closing.recce_no, closing.store_name].filter(Boolean).join(", ")}
          onClose={() => setClosing(null)}
        />
      )}
      {ready && <ExportReady file={ready} onClose={() => setReady(null)} />}
    </div>
  );
}

/** What became of a recce: its order, why it was closed, or the button that closes it. */
function OrderState({
  row: r,
  onClose,
  phone,
}: {
  row: RecceRow;
  onClose: (r: RecceRow) => void;
  phone?: boolean;
}) {
  if (r.order) return phone ? null : <span className="font-mono text-sm">{r.order.order_no}</span>;
  if (r.closed) return <ClosedLine closed={r.closed} />;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!phone && <span className="text-xs text-muted-foreground">Not linked</span>}
      {r.may_close && (
        <Button
          size="sm"
          variant="outline"
          className="h-8 px-2.5 text-xs"
          aria-label={`Close ${r.recce_no ?? "this Recce"} without an order`}
          onClick={(e) => {
            // The row under it opens the recce.
            e.stopPropagation();
            onClose(r);
          }}
        >
          Close
        </Button>
      )}
    </div>
  );
}

/** One recce in the office: details, the PDF/PPT with Download and Share, order link, delete. */
function RecceDialog({
  id,
  onClose,
  onDeleted,
}: {
  id: number;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const admin = user?.role === "ADMIN";
  const readOnly = isReadOnlyRole(user?.role);
  const recce = useQuery({ queryKey: ["recce", id], queryFn: () => fetchRecce(id) });
  const r = recce.data;
  const [orderNo, setOrderNo] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [closing, setClosing] = useState(false);

  const link = useMutation({
    mutationFn: (value: string | null) => linkRecceOrder(id, value),
    onSuccess: (out) => {
      toast.success(out.order ? `Linked to ${out.order.order_no}.` : "Unlinked.");
      qc.setQueryData(["recce", id], out);
      qc.invalidateQueries({ queryKey: ["recces"] });
      setOrderNo(null);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const del = useMutation({
    mutationFn: () => deleteRecce(id),
    onSuccess: () => {
      toast.success("Recce deleted.");
      qc.invalidateQueries({ queryKey: ["recces"] });
      onDeleted();
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const shown = orderNo ?? r?.order?.order_no ?? "";

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        {!r ? (
          recce.error ? (
            <ErrorState error={recce.error} onRetry={() => recce.refetch()} bare />
          ) : (
            <LoadingState bare />
          )
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                <span className="font-mono">{r.recce_no}</span>
                {r.closed && <ClosedBadge />}
                <RecceStatusBadge row={r} />
                {r.area_is_new && <NewAreaBadge />}
              </DialogTitle>
              <DialogDescription>
                {r.store_name}, <NameText>{r.area_name}</NameText> · {r.client_label} · by {r.creator.name},{" "}
                {recceDate(r.submitted_at)}
              </DialogDescription>
            </DialogHeader>

            <RecceFiles key={afterStamp(r)} recce={r} />

            <InstallSection recce={r} />

            <div className="grid gap-x-4 gap-y-1.5 rounded-lg border p-3 text-sm sm:grid-cols-[8rem_1fr]">
              <span className="text-muted-foreground">Address</span>
              <span>{r.address || "–"}</span>
              <span className="text-muted-foreground">Location</span>
              <span>
                {r.lat != null && r.lng != null ? (
                  <a
                    className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
                    href={`https://www.google.com/maps?q=${r.lat},${r.lng}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <MapPin className="h-3.5 w-3.5" /> {r.lat.toFixed(6)}, {r.lng.toFixed(6)}
                  </a>
                ) : (
                  "–"
                )}
              </span>
              <span className="text-muted-foreground">Manager</span>
              <span>
                {r.manager_name}
                {r.manager_name && r.manager_phone && " · "}
                {r.manager_phone && (
                  <a className="text-primary underline-offset-2 hover:underline" href={`tel:${r.manager_phone}`}>
                    {r.manager_phone}
                  </a>
                )}
                {!r.manager_name && !r.manager_phone && "–"}
              </span>
              {r.changes.length > 0 && (
                <>
                  <span className="text-muted-foreground">Corrected</span>
                  <Corrections changes={r.changes} />
                </>
              )}
              <span className="text-muted-foreground">Works</span>
              <span>
                {r.works.length} works · {r.total_qty} pieces · <b>{r.total_sft.toFixed(2)} SFT</b>
              </span>
              {r.notes && (
                <>
                  <span className="text-muted-foreground">Notes</span>
                  <span className="whitespace-pre-wrap">{r.notes}</span>
                </>
              )}
            </div>

            <ul className="divide-y rounded-lg border text-sm">
              {r.works.map((w) => (
                <li key={w.id} className="flex items-center gap-3 px-3 py-2">
                  <span className="w-6 font-mono text-xs text-muted-foreground">
                    {String(w.seq).padStart(2, "0")}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium"><NameText>{w.media_name}</NameText></div>
                    <div className="truncate text-xs text-muted-foreground">
                      {w.placement || "No placement noted"}
                    </div>
                  </div>
                  <div className="text-right text-xs">
                    <div className="whitespace-nowrap">
                      {w.width_in} × {w.height_in} in × {w.qty}
                    </div>
                    <div className="font-semibold">{w.sft.toFixed(2)} SFT</div>
                  </div>
                </li>
              ))}
            </ul>

            {r.closed && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
                <ClosedLine closed={r.closed} />
                {r.may_close && <ReopenRecce id={r.id} />}
              </div>
            )}

            {/* A closed one takes no order until it is opened again. */}
            {!readOnly && !r.closed && (
              <form
                className="space-y-1.5 rounded-lg border p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (shown.trim()) link.mutate(shown.trim());
                }}
              >
                <Label htmlFor="rc-order" className="flex items-center gap-1.5">
                  <Link2 className="h-4 w-4" /> Order made from this recce
                </Label>
                {r.area_is_new && (
                  <p className="text-xs text-amber-700 dark:text-amber-400">
                    The area "<NameText>{r.area_name}</NameText>" is new. Linking an order sends it to the Admin for
                    approval in the Master Library first.
                  </p>
                )}
                <div className="flex gap-2">
                  <Input
                    id="rc-order"
                    className="font-mono uppercase"
                    placeholder="ORD260001"
                    value={shown}
                    maxLength={30}
                    onChange={(e) => setOrderNo(e.target.value)}
                  />
                  <Button type="submit" disabled={!shown.trim() || link.isPending}>
                    {link.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Link
                  </Button>
                  {r.order && (
                    <Button
                      type="button"
                      variant="ghost"
                      className="text-destructive"
                      onClick={() => link.mutate(null)}
                      disabled={link.isPending}
                    >
                      Unlink
                    </Button>
                  )}
                </div>
                {!r.order && r.may_close && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 text-sm">
                    <span className="text-muted-foreground">No order will come from it?</span>
                    <Button type="button" size="sm" variant="outline" onClick={() => setClosing(true)}>
                      Close this Recce
                    </Button>
                  </div>
                )}
              </form>
            )}
            {closing && (
              <CloseRecceDialog
                id={r.id}
                name={[r.recce_no, r.store_name].filter(Boolean).join(", ")}
                onClose={() => setClosing(false)}
              />
            )}

            {admin && (
              <div className="flex justify-end">
                {confirmDelete ? (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span>Delete this Recce for good?</span>
                    <Button variant="outline" size="sm" onClick={() => setConfirmDelete(false)}>
                      Keep
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => del.mutate()}
                      disabled={del.isPending}
                    >
                      {del.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                      Delete
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-destructive"
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 className="mr-1.5 h-4 w-4" /> Delete Recce
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Admin set-up: the hidden copy address every submitted recce's PDF goes to (owner, 2026-12-12). */
export function RecceCopyEmailCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["recce-settings"], queryFn: fetchRecceSettings });
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? data?.copy_email ?? "";
  const valid = shown.trim() === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(shown.trim());
  const save = useMutation({
    mutationFn: () => saveRecceSettings(shown.trim()),
    onSuccess: (r) => {
      toast.success(
        r.copy_email ? "Recce copies will go to this address." : "Recce copies turned off.",
      );
      setDraft(null);
      qc.invalidateQueries({ queryKey: ["recce-settings"] });
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Recce copy email</h3>
      <p className="mb-4 text-xs text-muted-foreground">
        The PDF of every submitted Recce is also emailed here, and on the 1st of each month the
        month before as Excel plus a summary PDF. Pasters and CSMs are not told. This email is the
        lasting copy: the server deletes Recce photos 60 days after submit. Leave it empty to send
        nothing.
      </p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && draft !== null) save.mutate();
        }}
      >
        <div className="grid min-w-64 flex-1 gap-1.5">
          <Label htmlFor="recce-copy">Email address</Label>
          <Input
            id="recce-copy"
            type="email"
            placeholder="Not set"
            value={shown}
            maxLength={200}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
        <Button
          type="submit"
          className="rounded-xl"
          disabled={
            !valid || draft === null || draft.trim() === (data?.copy_email ?? "") || save.isPending
          }
        >
          Save
        </Button>
      </form>
      {!valid && (
        <div className="mt-2 text-xs text-destructive">
          Enter a valid email address, or leave it empty.
        </div>
      )}
    </div>
  );
}

const CONTACT_FIELDS: {
  key: keyof RecceContacts;
  label: string;
  placeholder: string;
  max: number;
}[] = [
  { key: "company", label: "Company name", placeholder: "Sai Balaji Digitals Pvt Ltd", max: 120 },
  { key: "phone", label: "Phone", placeholder: "+91 …", max: 120 },
  { key: "email", label: "Email", placeholder: "name@example.com", max: 120 },
  { key: "website", label: "Website", placeholder: "www.example.com", max: 120 },
  { key: "address", label: "Address", placeholder: "Office address", max: 300 },
];

/**
 * Admin set-up: the contact details on the "Thank you" page at the end of every recce PDF and
 * PPT (owner, 2026-12-12). Empty fields are left off the page.
 */
const SOCIAL_FIELDS: { key: keyof RecceSocial; label: string; placeholder: string }[] = [
  { key: "instagram", label: "Instagram", placeholder: "https://www.instagram.com/…" },
  { key: "x", label: "X (Twitter)", placeholder: "https://x.com/…" },
  { key: "linkedin", label: "LinkedIn", placeholder: "https://www.linkedin.com/company/…" },
  { key: "youtube", label: "YouTube", placeholder: "https://www.youtube.com/@…" },
  { key: "facebook", label: "Facebook", placeholder: "https://www.facebook.com/…" },
];
const NO_SOCIAL: RecceSocial = { instagram: "", x: "", linkedin: "", youtube: "", facebook: "" };
/** Empty, or a link the server will accept ("instagram.com/x" gets https:// added there). */
const socialOk = (v: string) => v.trim() === "" || /^(https?:\/\/)?[^\s.]+\.\S+$/i.test(v.trim());

/**
 * The Admin who stands in for the CSM when the client has none of its own, such as clients
 * whose CSM is "Sai Balaji Digitals" (owner, 2026-12-13). Saves as soon as it is picked.
 */
export function RecceHouseAdminCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["recce-settings"], queryFn: fetchRecceSettings });
  const save = useMutation({
    mutationFn: (id: number) => saveRecceHouseAdmin(id),
    onSuccess: () => {
      toast.success("Saved. New Recce PDFs and PPTs will show this person.");
      qc.invalidateQueries({ queryKey: ["recce-settings"] });
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const current = data?.house_admin_id ?? 0;
  const admins = data?.admins ?? [];
  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Recce contact for clients without a CSM</h3>
      <p className="mb-4 text-xs text-muted-foreground">
        For clients whose CSM is &ldquo;Sai Balaji Digitals&rdquo; (no CSM of their own), this Admin
        is shown as the client&rsquo;s CSM in the Recce PDF and PPT, and is told when a Recce is
        submitted.
      </p>
      <Label htmlFor="recce-house-admin" className="mb-1.5 block">
        Admin
      </Label>
      <Select
        value={String(current)}
        disabled={!data || save.isPending}
        onValueChange={(v) => {
          const id = Number(v);
          if (id !== current) save.mutate(id);
        }}
      >
        <SelectTrigger id="recce-house-admin" className="h-10 sm:w-72">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="0">Nobody (leave it out)</SelectItem>
          {admins.map((a) => (
            <SelectItem key={a.id} value={String(a.id)}>
              {a.name}
            </SelectItem>
          ))}
          {current > 0 && !admins.some((a) => a.id === current) && (
            <SelectItem value={String(current)} disabled>
              No longer an active Admin
            </SelectItem>
          )}
        </SelectContent>
      </Select>
    </div>
  );
}

export function RecceContactsCard() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["recce-settings"], queryFn: fetchRecceSettings });
  const [draft, setDraft] = useState<RecceContacts | null>(null);
  const [socialDraft, setSocialDraft] = useState<RecceSocial | null>(null);
  const savedSocial = data?.social;
  const shownSocial: RecceSocial = socialDraft ?? savedSocial ?? NO_SOCIAL;
  const linksOk = SOCIAL_FIELDS.every((f) => socialOk(shownSocial[f.key]));
  const saved = data?.contacts;
  const shown: RecceContacts = draft ??
    saved ?? { company: "", phone: "", email: "", website: "", address: "" };
  const emailOk =
    shown.email.trim() === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(shown.email.trim());
  const companyOk = shown.company.trim().length >= 2;
  const changed =
    (!!draft && !!saved && CONTACT_FIELDS.some((f) => draft[f.key].trim() !== saved[f.key])) ||
    (!!socialDraft &&
      !!savedSocial &&
      SOCIAL_FIELDS.some((f) => socialDraft[f.key].trim() !== savedSocial[f.key]));
  const save = useMutation({
    mutationFn: () =>
      saveRecceContacts(
        {
          company: shown.company.trim(),
          phone: shown.phone.trim(),
          email: shown.email.trim(),
          website: shown.website.trim(),
          address: shown.address.trim(),
        },
        {
          instagram: shownSocial.instagram.trim(),
          x: shownSocial.x.trim(),
          linkedin: shownSocial.linkedin.trim(),
          youtube: shownSocial.youtube.trim(),
          facebook: shownSocial.facebook.trim(),
        },
      ),
    onSuccess: () => {
      toast.success("Contact details saved. New PDFs and PPTs will show them.");
      setDraft(null);
      setSocialDraft(null);
      qc.invalidateQueries({ queryKey: ["recce-settings"] });
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 text-sm font-semibold">Recce report contact details</h3>
      <p className="mb-4 text-xs text-muted-foreground">
        Shown on the &ldquo;Thank you&rdquo; page at the end of every Recce PDF and PPT. Empty
        fields are left off the page. The client&rsquo;s CSM (or, for clients without one, the Admin
        picked below) is added by itself.
      </p>
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && emailOk && companyOk && linksOk) save.mutate();
        }}
      >
        {CONTACT_FIELDS.map((f) => (
          <div key={f.key} className="grid gap-1.5">
            <Label htmlFor={`recce-contact-${f.key}`}>{f.label}</Label>
            <Input
              id={`recce-contact-${f.key}`}
              type={f.key === "email" ? "email" : "text"}
              placeholder={f.placeholder}
              value={shown[f.key]}
              maxLength={f.max}
              onChange={(e) => setDraft({ ...shown, [f.key]: e.target.value })}
            />
          </div>
        ))}
        <div className="mt-2">
          <p className="text-sm font-medium">Social pages</p>
          <p className="text-xs text-muted-foreground">
            Shown as clickable icons under &ldquo;Follow us&rdquo;. Leave one empty to hide its
            icon.
          </p>
        </div>
        {SOCIAL_FIELDS.map((f) => (
          <div key={f.key} className="grid gap-1.5">
            <Label htmlFor={`recce-social-${f.key}`}>{f.label}</Label>
            <Input
              id={`recce-social-${f.key}`}
              type="text"
              inputMode="url"
              placeholder={f.placeholder}
              value={shownSocial[f.key]}
              maxLength={200}
              aria-invalid={!socialOk(shownSocial[f.key])}
              onChange={(e) => setSocialDraft({ ...shownSocial, [f.key]: e.target.value })}
            />
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            className="rounded-xl"
            disabled={!changed || !emailOk || !companyOk || !linksOk || save.isPending}
          >
            Save
          </Button>
          {!companyOk && <span className="text-xs text-destructive">Enter the company name.</span>}
          {!emailOk && (
            <span className="text-xs text-destructive">
              Enter a valid email, or leave it empty.
            </span>
          )}
          {!linksOk && (
            <span className="text-xs text-destructive">
              Enter full social links, like https://instagram.com/yourpage, or leave them empty.
            </span>
          )}
        </div>
      </form>
    </div>
  );
}
