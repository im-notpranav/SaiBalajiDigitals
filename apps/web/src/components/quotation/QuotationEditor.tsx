import { NameText } from "@/components/common/NameText";
import { askConfirm } from "@/lib/title-case";
import { useLineRules } from "@/api/rateCards";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  Check,
  ChevronDown,
  ChevronsUpDown,
  ClipboardPaste,
  Copy,
  Download,
  FileSpreadsheet,
  Loader2,
  MoreVertical,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { fetchLead } from "@/api/leads";
import { fetchOfficeTicket } from "@/api/clientRequests";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { LocationCombobox, MediaCombobox } from "@/components/orders/AutocompleteComboboxes";
import { saveFile } from "@/components/recce/RecceFiles";
import { friendlyError } from "@/lib/friendly-error";
import { inr } from "@/lib/format";
import {
  createQuotation,
  fetchClientRates,
  fetchQuotationOptions,
  fetchRecceLines,
  importQuotationLines,
  lineFigures,
  quotationLinesTemplate,
  quoteTotals,
  updateQuotation,
  type QuotableClient,
  type Quotation,
  type QuotationInput,
} from "@/api/quotations";
import { FixThis, type RowProblem } from "@/components/uploads/FixThis";
import { useSavedFix, useSheetFix } from "@/components/uploads/useSheetFix";
import type { FullUploadFix } from "@/api/uploadFixes";
import { detailRoute, num, storeKey, todayIst, type QuoteBase } from "./quote-shared";
import { looksLikeRows, parsePastedLines, type PastedLine } from "./paste-lines";

/**
 * The quotation form (owner, 2026-12-15): lines are grouped by store, so the store name and
 * its area (picked from Locations only) are given once and its media lines sit under it. Works
 * on a phone (each line is a small card, the totals and Save stay at the bottom) and on a PC
 * (one row per line, Enter moves along the row). Lines can also be pasted from Excel, uploaded
 * from the template, duplicated, or taken from Recce measurements.
 */

interface DraftLine {
  key: number;
  description: string;
  width: string;
  height: string;
  qty: string;
  rate: string;
  measurement_no: string | null;
  recce_work_id: number | null;
}

interface DraftStore {
  key: number;
  store_name: string;
  area_name: string;
  lines: DraftLine[];
  open: boolean;
}

/** A line as it comes from a saved quotation, a Recce, an upload or a paste. */
interface FlatLine {
  store_name: string;
  area_name: string;
  description: string;
  width_in: number;
  height_in: number;
  qty: number;
  rate?: number | null;
  measurement_no?: string | null;
  recce_work_id?: number | null;
}

let seq = 0;
const nextKey = () => ++seq;
const str = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "" : String(n));
/** A positive number with at most 2 decimal places, or null. */
const twoPlaces = (v: string) =>
  /^\d+(\.\d{1,2})?$/.test(v.trim()) && Number(v) > 0 ? Number(v) : null;

const blankLine = (over: Partial<Omit<DraftLine, "key">> = {}): DraftLine => ({
  description: "",
  width: "",
  height: "",
  qty: "1",
  rate: "",
  measurement_no: null,
  recce_work_id: null,
  ...over,
  key: nextKey(),
});
const blankStore = (over: Partial<Omit<DraftStore, "key">> = {}): DraftStore => ({
  store_name: "",
  area_name: "",
  lines: [blankLine()],
  open: true,
  ...over,
  key: nextKey(),
});
/** A copy of a line under a new key, without its Recce link. */
const copyOf = ({ key: _key, ...l }: DraftLine) =>
  blankLine({ ...l, measurement_no: null, recce_work_id: null });
const lineIsBlank = (l: DraftLine) => !l.description && !l.width && !l.height && !l.rate;
const storeIsBlank = (s: DraftStore) =>
  !s.store_name.trim() && !s.area_name.trim() && s.lines.every(lineIsBlank);

/** Adds flat lines to the stores, each under the store of the same name and area. */
function groupInto(
  stores: DraftStore[],
  flat: FlatLine[],
  fixArea: (a: string) => string,
): DraftStore[] {
  const out = stores.filter((s) => !storeIsBlank(s)).map((s) => ({ ...s, lines: [...s.lines] }));
  const byKey = new Map(out.map((s) => [storeKey(s.store_name, fixArea(s.area_name)), s]));
  for (const l of flat) {
    const area = fixArea(l.area_name);
    const k = storeKey(l.store_name, area);
    let st = byKey.get(k);
    if (!st) {
      st = blankStore({ store_name: l.store_name.trim(), area_name: area, lines: [] });
      out.push(st);
      byKey.set(k, st);
    }
    st.lines.push(
      blankLine({
        description: l.description,
        width: l.width_in ? str(l.width_in) : "",
        height: l.height_in ? str(l.height_in) : "",
        qty: str(l.qty),
        rate: l.rate != null ? str(l.rate) : "",
        measurement_no: l.measurement_no ?? null,
        recce_work_id: l.recce_work_id ?? null,
      }),
    );
  }
  // A long quotation opens folded, so a phone shows the list of stores, not one long scroll.
  if (out.length > 3) out.forEach((s) => (s.open = false));
  return out.length ? out : [blankStore()];
}

const NUM_FIELDS = [
  { key: "width", label: "W (in)" },
  { key: "height", label: "H (in)" },
  { key: "qty", label: "Qty" },
  { key: "rate", label: "Rate" },
] as const;
type NumField = (typeof NUM_FIELDS)[number]["key"];

/** Line columns on a PC: description, W, H, Qty, Rate, SFT, Amount, actions. */
const LINE_GRID = "md:grid-cols-[minmax(0,1fr)_76px_76px_64px_96px_64px_112px_76px]";

interface Problem {
  message: string;
  /** The element to bring into view: an id, or a line field's data-qf. */
  target: string;
  store?: number;
}

const findTarget = (t: string) =>
  document.getElementById(t) ?? document.querySelector<HTMLElement>(`[data-qf="${t}"]`);

export function QuotationEditor({
  base,
  quotation,
  recceIds,
  leadId,
  requestId,
  onSaved,
  onCancel,
}: {
  base: QuoteBase;
  quotation?: Quotation;
  recceIds?: number[];
  /** A new quotation for this lead: no client is picked, it is in the lead's company name. */
  leadId?: number;
  /** A new quotation for this client request: its client and store are filled in. */
  requestId?: number;
  /** Editing on the quotation's page: back to the page after saving or cancelling. */
  onSaved?: (q: Quotation) => void;
  onCancel?: () => void;
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const options = useQuery({ queryKey: ["quotation-options"], queryFn: fetchQuotationOptions });
  const [clientId, setClientId] = useState<number | null>(quotation?.client_id ?? null);
  const [date, setDate] = useState(quotation?.quote_date ?? todayIst());
  const [attnTitle, setAttnTitle] = useState<"Mr." | "Ms.">(quotation?.attn_title ?? "Mr.");
  const [attnName, setAttnName] = useState(quotation?.attn_name ?? "");
  const [address, setAddress] = useState(quotation?.to_address ?? "");
  const [gstin, setGstin] = useState(quotation?.to_gstin ?? "");
  const [subject, setSubject] = useState(quotation?.subject ?? "");
  const [billOpen, setBillOpen] = useState(false);
  const [stores, setStores] = useState<DraftStore[]>(() =>
    quotation ? groupInto([], quotation.items, (a) => a.trim()) : [blankStore()],
  );
  // The sheet's wrong rows wait in the red block, and the quotation with them (owner, 2026-12-25).
  const sheetFix = useSheetFix("QUOTATION");
  const savedFix = useSavedFix("QUOTATION");
  const [sheetErrors, setSheetErrors] = useState<RowProblem[]>([]);
  const [checkingSheet, setCheckingSheet] = useState(false);
  const wrongRows = new Set(sheetErrors.map((e) => e.row)).size;
  /** Rows already on the form, so checking the sheet again adds only the corrected ones. */
  const takenRows = useRef(new Set<number>());
  const [tried, setTried] = useState(false);
  const [paste, setPaste] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const focusNext = useRef<string | null>(null);

  const areaMap = useMemo(
    () => new Map((options.data?.areas ?? []).map((a) => [a.trim().toLowerCase(), a])),
    [options.data],
  );
  const mediaSet = useMemo(
    () => new Set((options.data?.media ?? []).map((m) => m.trim().toLowerCase())),
    [options.data],
  );
  const fixArea = (a: string) => areaMap.get(a.trim().toLowerCase()) ?? a.trim();
  const areaKnown = (a: string) => areaMap.has(a.trim().toLowerCase());

  const rates = useQuery({
    queryKey: ["quotation-rates", clientId],
    queryFn: () => fetchClientRates(clientId!),
    enabled: !!clientId,
  });
  const cardRate = (description: string) => rates.data?.rates[description.trim().toLowerCase()];

  const clients = options.data?.clients ?? [];
  const pickClient = (id: number) => {
    setClientId(id);
    const c = clients.find((x) => x.id === id);
    if (!c) return;
    setAddress(c.address ?? "");
    setGstin(c.gstin ?? "");
    setAttnName(c.contact_person ?? "");
  };

  // Lines from the picked Recces (owner: "a recce can also be converted into estimation").
  const fromRecces = useQuery({
    queryKey: ["quotation-recce-lines", recceIds?.join(",") ?? ""],
    queryFn: () => fetchRecceLines(recceIds!),
    enabled: !quotation && !!recceIds?.length,
    retry: false,
  });
  const filledFromRecces = useRef(false);
  useEffect(() => {
    if (!fromRecces.data || filledFromRecces.current || !options.data) return;
    filledFromRecces.current = true;
    if (fromRecces.data.client_id) pickClient(fromRecces.data.client_id);
    setStores(groupInto([], fromRecces.data.lines, fixArea));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromRecces.data, options.data]);

  const request = useQuery({ queryKey: ["office-ticket", requestId], queryFn: () => fetchOfficeTicket(requestId!), enabled: !quotation && !!requestId });
  const filledFromRequest = useRef(false);
  useEffect(() => {
    if (!request.data || filledFromRequest.current || !options.data) return;
    filledFromRequest.current = true;
    pickClient(request.data.client.id);
    const { store_name: store, area_name: area } = request.data;
    if (store && !recceIds?.length) setStores((ss) => ss.map((s, i) => (i === 0 && !s.store_name ? { ...s, store_name: store, area_name: s.area_name || fixArea(area ?? "") } : s)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request.data, options.data]);

  // A lead's quotation: made for the lead, from its Recce, or being edited.
  const forLead = clientId ? null : (quotation?.lead?.id ?? fromRecces.data?.lead_id ?? (recceIds?.length ? null : leadId) ?? null);
  const lead = useQuery({
    queryKey: ["lead", forLead],
    queryFn: () => fetchLead(forLead!),
    enabled: !quotation && !!forLead,
    staleTime: 60_000,
  });
  const company = quotation?.client_name ?? lead.data?.company_name;
  const filledFromLead = useRef(false);
  useEffect(() => {
    if (!lead.data || quotation || filledFromLead.current) return;
    filledFromLead.current = true;
    setAttnName((n) => n || lead.data.contact_name);
    setBillOpen(true);
  }, [lead.data, quotation]);

  // Card rates fill every line that has no rate yet, once the client's card arrives.
  useEffect(() => {
    if (!rates.data) return;
    const card = rates.data.rates;
    setStores((ss) =>
      ss.map((s) => ({
        ...s,
        lines: s.lines.map((l) => {
          const r = card[l.description.trim().toLowerCase()];
          return !l.rate && r ? { ...l, rate: String(r) } : l;
        }),
      })),
    );
  }, [rates.data]);

  // Focus asked for by Enter, "Add line" or a picked media, once the field is on screen.
  useEffect(() => {
    const id = focusNext.current;
    if (!id) return;
    focusNext.current = null;
    const el = findTarget(id);
    el?.focus();
    el?.scrollIntoView({ block: "nearest" });
  });

  /* ---------------------------------------------------------------- changes */

  const setStore = (key: number, patch: Partial<DraftStore>) =>
    setStores((ss) => ss.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  const setLine = (sk: number, lk: number, patch: Partial<DraftLine>) =>
    setStores((ss) =>
      ss.map((s) =>
        s.key === sk
          ? { ...s, lines: s.lines.map((l) => (l.key === lk ? { ...l, ...patch } : l)) }
          : s,
      ),
    );
  /** A blank line at the end of the store, or a copy of `after` just below it. */
  const addLine = (sk: number, after?: DraftLine) => {
    const line = after ? copyOf(after) : blankLine();
    setStores((ss) =>
      ss.map((s) => {
        if (s.key !== sk) return s;
        const at = after ? s.lines.findIndex((l) => l.key === after.key) + 1 : s.lines.length;
        const lines = [...s.lines];
        lines.splice(at, 0, line);
        return { ...s, open: true, lines };
      }),
    );
    focusNext.current = after ? `${line.key}:width` : `qd-${line.key}`;
  };
  const removeLine = (sk: number, lk: number) =>
    setStores((ss) =>
      ss.map((s) => (s.key === sk ? { ...s, lines: s.lines.filter((l) => l.key !== lk) } : s)),
    );
  const addStore = () => {
    const st = blankStore();
    setStores((ss) => [...ss, st]);
    focusNext.current = `qsn-${st.key}`;
  };
  const copyStore = (s: DraftStore) => {
    const st = blankStore({ lines: s.lines.map(copyOf) });
    setStores((ss) => {
      const out = [...ss];
      out.splice(ss.findIndex((x) => x.key === s.key) + 1, 0, st);
      return out;
    });
    focusNext.current = `qsn-${st.key}`;
    toast.success("Lines copied to a new store. Write its name and pick its area.");
  };
  const removeStore = (s: DraftStore) => {
    if (
      !storeIsBlank(s) &&
      !askConfirm(`Remove ${s.store_name.trim() || "this store"} and its ${s.lines.length} line(s)?`)
    )
      return;
    setStores((ss) => {
      const out = ss.filter((x) => x.key !== s.key);
      return out.length ? out : [blankStore()];
    });
  };
  const addFlat = (flat: FlatLine[], what: string) => {
    setStores((ss) =>
      groupInto(
        ss,
        flat.map((l) => ({ ...l, rate: l.rate ?? cardRate(l.description) ?? null })),
        fixArea,
      ),
    );
    toast.success(`${flat.length} line${flat.length === 1 ? "" : "s"} added from ${what}.`);
  };

  /** Enter moves along the row; on Rate it goes to the next line, adding one at the end. */
  const onEnter =
    (s: DraftStore, l: DraftLine, f: NumField) => (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      const i = NUM_FIELDS.findIndex((x) => x.key === f);
      if (i < NUM_FIELDS.length - 1) {
        findTarget(`${l.key}:${NUM_FIELDS[i + 1].key}`)?.focus();
        return;
      }
      const next = s.lines[s.lines.findIndex((x) => x.key === l.key) + 1];
      if (next) findTarget(`qd-${next.key}`)?.focus();
      else addLine(s.key);
    };

  /* ---------------------------------------------------------------- figures and checks */

  const rules = useLineRules();
  const view = stores.map((s) => {
    const lines = s.lines.map((l) => {
      const w = twoPlaces(l.width);
      const h = twoPlaces(l.height);
      const q = twoPlaces(l.qty);
      const r = twoPlaces(l.rate);
      const piece = rules.perPiece(l.description);
      const noSize = piece && !l.width.trim() && !l.height.trim();
      const fig = (noSize || (w && h)) && q && r ? lineFigures(w ?? 0, h ?? 0, q, r, piece) : null;
      return { ...l, fig, ok: !!(fig && l.description.trim()) };
    });
    return {
      ...s,
      lines,
      areaOk: !!s.area_name.trim() && areaKnown(s.area_name),
      amount: quoteTotals(lines.map((l) => l.fig?.amount ?? 0)).total,
    };
  });
  const allLines = view.flatMap((s) => s.lines);
  const sums = quoteTotals(allLines.map((l) => l.fig?.amount ?? 0));

  const problem: Problem | null = (() => {
    if (!clientId && !forLead) return { message: "Pick the client.", target: "q-client" };
    if (!subject.trim()) return { message: "Write the subject.", target: "q-subject" };
    if (!allLines.length) return { message: "Add at least one line.", target: "q-stores" };
    if (allLines.length > 300)
      return { message: "A quotation can have at most 300 lines.", target: "q-stores" };
    for (const [i, s] of view.entries()) {
      const at = `Store ${i + 1}`;
      if (!s.store_name.trim())
        return { message: `${at}: write the store name.`, target: `qsn-${s.key}`, store: s.key };
      if (!s.area_name.trim())
        return { message: `${at}: pick the area.`, target: `qsa-${s.key}`, store: s.key };
      if (!s.areaOk)
        return {
          message: `${at}: "${s.area_name}" is not in Locations. Pick it from the list, or request it.`,
          target: `qsa-${s.key}`,
          store: s.key,
        };
      if (!s.lines.length)
        return {
          message: `${at}: add a line, or remove the store.`,
          target: `qs-${s.key}`,
          store: s.key,
        };
      for (const [j, l] of s.lines.entries()) {
        if (!l.description.trim())
          return {
            message: `${at}, line ${j + 1}: pick the media.`,
            target: `qd-${l.key}`,
            store: s.key,
          };
        if (!l.fig)
          return {
            message: `${at}, line ${j + 1}: ${rules.perPiece(l.description) ? "Qty and Rate must be more than 0. Type both sizes, or leave both empty." : "W, H, Qty and Rate must be more than 0, up to 2 decimals."}`,
            target: `${l.key}:${NUM_FIELDS.find((f) => !twoPlaces(l[f.key]) && !(rules.perPiece(l.description) && !l[f.key].trim() && (f.key === "width" || f.key === "height") && !l.width.trim() && !l.height.trim()))?.key ?? "width"}`,
            store: s.key,
          };
      }
    }
    return null;
  })();

  const save = useMutation({
    mutationFn: () => {
      const body: QuotationInput = {
        ...(forLead ? { client_id: null, lead_id: forLead } : { client_id: clientId! }),
        ...(requestId && !quotation ? { request_id: requestId } : {}),
        to_address: address.trim(),
        to_gstin: gstin.trim(),
        attn_title: attnTitle,
        attn_name: attnName.trim(),
        subject: subject.trim(),
        quote_date: date,
        items: stores.flatMap((s) =>
          s.lines.map((l) => ({
            store_name: s.store_name.trim(),
            area_name: fixArea(s.area_name),
            description: l.description.trim(),
            width_in: Number(l.width),
            height_in: Number(l.height),
            qty: Number(l.qty),
            rate: Number(l.rate),
            measurement_no: l.measurement_no,
            recce_work_id: l.recce_work_id,
          })),
        ),
      };
      return quotation ? updateQuotation(quotation.id, body) : createQuotation(body);
    },
    onSuccess: (q) => {
      toast.success(quotation ? `Quotation ${q.quote_no} saved.` : `Quotation ${q.quote_no} made.`);
      qc.invalidateQueries({ queryKey: ["quotations"] });
      qc.setQueryData(["quotation", q.id], q);
      void sheetFix.finish();
      if (quotation && onSaved) onSaved(q);
      else navigate({ to: detailRoute(base), params: { id: String(q.id) } });
    },
    onError: (e) => toast.error(friendlyError(e)),
  });

  /** Saves, or shows what to fix and brings it into view. */
  const trySave = () => {
    if (wrongRows > 0) {
      toast.error("Correct the rows in the red Fix this block first.");
      return;
    }
    if (!problem) {
      save.mutate();
      return;
    }
    setTried(true);
    toast.error(problem.message);
    if (problem.store) setStore(problem.store, { open: true });
    requestAnimationFrame(() => {
      const el = findTarget(problem.target);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
      el?.focus({ preventScroll: true });
    });
  };

  /** Reads a new file, one from Drafts, or (null) the open sheet as corrected, into the form. */
  const upload = async (from: File | FullUploadFix | null) => {
    setCheckingSheet(true);
    try {
      if (!from && sheetFix.isEmpty(1)) {
        void sheetFix.finish();
        setSheetErrors([]);
        return;
      }
      const file = !from
        ? await sheetFix.toFile()
        : from instanceof File
          ? await sheetFix.open(from, (all) => all.slice(0, 1))
          : await sheetFix.resume(from);
      const out = await importQuotationLines(file);
      if (from) takenRows.current = new Set();
      const errors = out.errors ?? [];
      setSheetErrors(errors);
      sheetFix.checked(new Set(errors.map((e) => e.row)).size);
      const fresh = out.lines.filter((l) => !takenRows.current.has(l.row));
      for (const l of fresh) takenRows.current.add(l.row);
      if (fresh.length) addFlat(fresh, "the sheet");
      else if (!errors.length && from) toast.error("No lines found in the sheet.");
    } catch (e) {
      if (from instanceof File) {
        void sheetFix.finish();
        setSheetErrors([]);
      }
      toast.error(friendlyError(e));
    } finally {
      setCheckingSheet(false);
    }
  };
  // Once the areas are loaded, so the sheet's lines are matched to them.
  const resumedFix = useRef(0);
  useEffect(() => {
    if (!savedFix || !options.data || resumedFix.current === savedFix.id) return;
    resumedFix.current = savedFix.id;
    void upload(savedFix);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedFix, options.data]);

  if (options.isLoading) return <LoadingState label="Loading…" />;
  if (options.error) return <ErrorState error={options.error} onRetry={() => options.refetch()} />;
  if (fromRecces.error)
    return <ErrorState title="Couldn't take the Recces" error={fromRecces.error} />;
  if (fromRecces.isLoading) return <LoadingState label="Taking the Recce measurements…" />;
  if (lead.error) return <ErrorState error={lead.error} onRetry={() => lead.refetch()} />;
  if (lead.isLoading) return <LoadingState label="Loading the lead…" />;

  const client = clients.find((c) => c.id === clientId);
  const showBill = billOpen || ((!!clientId || !!forLead) && !address.trim());
  const red = (bad: boolean) => (bad ? "border-destructive focus-visible:ring-destructive" : "");
  const allOpen = stores.every((s) => s.open);

  return (
    <div
      className="space-y-4"
      onPaste={(e) => {
        // Rows copied from Excel open the paste preview instead of landing in one box.
        const text = e.clipboardData.getData("text");
        if (!looksLikeRows(text)) return;
        e.preventDefault();
        setPaste(text);
      }}
    >
      {/* ------------------------------------------------ the client and the header */}
      <section className="surface-panel space-y-4 p-3 sm:p-4">
        <div className="grid gap-1.5">
          {forLead ? (
            <>
              <p className="text-sm font-medium">Lead</p>
              <p className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm">
                <span className="font-semibold">{company}</span> · {quotation?.lead?.lead_no ?? lead.data?.lead_no}
                <span className="block text-xs text-muted-foreground">Not a client yet. The client is picked or added when the order is made.</span>
              </p>
            </>
          ) : (
            <>
              <Label htmlFor="q-client">Client</Label>
              <ClientPicker
                clients={clients}
                value={clientId}
                onPick={pickClient}
                disabled={!!fromRecces.data}
                invalid={tried && !clientId}
              />
            </>
          )}
          {!forLead && clients.length === 0 && (
            <p className="text-xs text-muted-foreground">No clients are assigned to you yet.</p>
          )}
        </div>

        {(clientId || forLead) && (
          <div className="rounded-lg border bg-muted/30 p-3">
            {showBill ? (
              <div className="grid gap-3 sm:grid-cols-[1fr_220px]">
                <div className="grid gap-1.5">
                  <Label htmlFor="q-address">Billing address</Label>
                  <Textarea
                    id="q-address"
                    rows={3}
                    value={address}
                    maxLength={500}
                    placeholder="Shown under the client's name on the PDF"
                    onChange={(e) => setAddress(e.target.value)}
                  />
                </div>
                <div className="grid content-start gap-1.5">
                  <Label htmlFor="q-gst">Client GST No</Label>
                  <Input
                    id="q-gst"
                    value={gstin}
                    maxLength={20}
                    autoCapitalize="characters"
                    onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  />
                  {billOpen && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="justify-self-start"
                      onClick={() => setBillOpen(false)}
                    >
                      Done
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-3 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">M/s. {client?.name ?? company}</p>
                  <p className="whitespace-pre-line text-muted-foreground">{address}</p>
                  <p className="text-muted-foreground">GST: {gstin || "—"}</p>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={() => setBillOpen(true)}>
                  <Pencil className="mr-1.5 h-3.5 w-3.5" />
                  Edit
                </Button>
              </div>
            )}
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-[170px_1fr]">
          <div className="grid gap-1.5">
            <Label htmlFor="q-date">Date</Label>
            <Input id="q-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="q-attn">Kind Attn.</Label>
            <div className="flex gap-2">
              <Select value={attnTitle} onValueChange={(v) => setAttnTitle(v as "Mr." | "Ms.")}>
                <SelectTrigger className="w-[78px] shrink-0" aria-label="Mr. or Ms.">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Mr.">Mr.</SelectItem>
                  <SelectItem value="Ms.">Ms.</SelectItem>
                </SelectContent>
              </Select>
              <Input
                id="q-attn"
                placeholder="Contact person"
                value={attnName}
                maxLength={100}
                autoCapitalize="words"
                onChange={(e) => setAttnName(e.target.value)}
              />
            </div>
          </div>
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="q-subject">Subject</Label>
          <Input
            id="q-subject"
            placeholder={`e.g. ${client?.short_name || client?.name || "Samsung"} Install Branding Estimation`}
            value={subject}
            maxLength={300}
            className={red(tried && !subject.trim())}
            onChange={(e) => setSubject(e.target.value)}
          />
        </div>
      </section>

      {/* ------------------------------------------------ stores and their lines */}
      <section id="q-stores" className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="mr-auto text-sm font-semibold">
            Stores and lines
            <span className="ml-2 font-normal text-muted-foreground">
              {stores.length} store{stores.length === 1 ? "" : "s"} · {allLines.length} line
              {allLines.length === 1 ? "" : "s"}
            </span>
          </h3>
          {stores.length > 1 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setStores((ss) => ss.map((s) => ({ ...s, open: !allOpen })))}
            >
              {allOpen ? "Fold all" : "Open all"}
            </Button>
          )}
          <Button type="button" size="sm" variant="outline" onClick={() => setPaste("")}>
            <ClipboardPaste className="mr-1.5 h-4 w-4" />
            <span className="hidden sm:inline">Paste from Excel</span>
            <span className="sm:hidden">Paste</span>
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" size="sm" variant="outline">
                <FileSpreadsheet className="mr-1.5 h-4 w-4" />
                Excel
                <ChevronDown className="ml-1 h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => fileRef.current?.click()}>
                <Upload className="mr-2 h-4 w-4" />
                Upload lines (.xlsx)
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  if (!clientId && !forLead) return toast.error("Pick the client first. Its name is filled in on the sheet.");
                  quotationLinesTemplate(clientId ? { client_id: clientId } : { lead_id: forLead! }).then(
                    saveFile,
                    (e) => toast.error(friendlyError(e)),
                  );
                }}
              >
                <Download className="mr-2 h-4 w-4" />
                Download the template
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
        </div>

        <FixThis
          fix={sheetFix}
          problems={sheetErrors}
          onCheck={() => void upload(null)}
          checking={checkingSheet || save.isPending}
          blocks={`The other rows are on the form. This quotation cannot be saved until ${wrongRows === 1 ? "this row is" : "these rows are"} right.`}
        />

        {view.map((s, i) => {
          const badName = tried && !s.store_name.trim();
          const badArea = (!!s.area_name.trim() && !s.areaOk) || (tried && !s.area_name.trim());
          const needsFix = badArea || s.lines.some((l) => !l.ok && !lineIsBlank(l));
          return (
            <div key={s.key} id={`qs-${s.key}`} className="surface-panel overflow-hidden">
              <div className="flex items-center gap-2 border-b bg-muted/30 px-3 py-2">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  aria-expanded={s.open}
                  onClick={() => setStore(s.key, { open: !s.open })}
                >
                  <ChevronDown
                    className={cn("h-4 w-4 shrink-0 transition-transform", !s.open && "-rotate-90")}
                  />
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                    {i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {s.store_name.trim() || "New store"}
                      {s.area_name && (
                        <span className="font-normal text-muted-foreground"> · <NameText>{s.area_name}</NameText></span>
                      )}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {s.lines.length} line{s.lines.length === 1 ? "" : "s"} · {inr(s.amount)}
                      {needsFix && <span className="ml-1.5 text-destructive">· needs a fix</span>}
                    </span>
                  </span>
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8"
                      aria-label={`Store ${i + 1} actions`}
                    >
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => addLine(s.key)}>
                      <Plus className="mr-2 h-4 w-4" />
                      Add a line
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => copyStore(s)}>
                      <Copy className="mr-2 h-4 w-4" />
                      Copy lines to a new store
                    </DropdownMenuItem>
                    <DropdownMenuItem className="text-destructive" onSelect={() => removeStore(s)}>
                      <Trash2 className="mr-2 h-4 w-4" />
                      Remove store
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {s.open && (
                <div className="space-y-3 p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="grid gap-1.5">
                      <Label htmlFor={`qsn-${s.key}`} className="text-xs">
                        Store name
                      </Label>
                      <Input
                        id={`qsn-${s.key}`}
                        value={s.store_name}
                        maxLength={100}
                        placeholder="e.g. Big C Mobiles"
                        className={red(badName)}
                        onChange={(e) => setStore(s.key, { store_name: e.target.value })}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor={`qsa-${s.key}`} className="text-xs">
                        Area (from Locations)
                      </Label>
                      <LocationCombobox
                        id={`qsa-${s.key}`}
                        value={s.area_name}
                        onChange={(v) => setStore(s.key, { area_name: v })}
                        className={red(badArea)}
                      />
                      {!!s.area_name.trim() && !s.areaOk && (
                        <p className="text-xs text-destructive">
                          &ldquo;<NameText>{s.area_name}</NameText>&rdquo; is not in Locations. Pick it from the list, or
                          request it.
                        </p>
                      )}
                    </div>
                  </div>

                  <div
                    className={cn(
                      "hidden gap-2 px-0.5 text-xs text-muted-foreground md:grid",
                      LINE_GRID,
                    )}
                  >
                    <span>Media / description</span>
                    <span className="text-center">W (in)</span>
                    <span className="text-center">H (in)</span>
                    <span className="text-center">Qty</span>
                    <span className="text-right">Rate</span>
                    <span className="text-right">SFT</span>
                    <span className="text-right">Amount</span>
                    <span />
                  </div>

                  <div className="divide-y md:space-y-2 md:divide-y-0">
                    {s.lines.map((l, j) => {
                      const card = cardRate(l.description);
                      const unknownMedia =
                        !!l.description.trim() && !mediaSet.has(l.description.trim().toLowerCase());
                      return (
                        <div
                          key={l.key}
                          className={cn(
                            "grid grid-cols-4 gap-2 py-3 first:pt-0 last:pb-0 md:items-start md:py-0",
                            LINE_GRID,
                          )}
                        >
                          <div className="col-span-4 min-w-0 md:col-span-1">
                            <MediaCombobox
                              id={`qd-${l.key}`}
                              value={l.description}
                              onChange={(v) => {
                                const r = cardRate(v);
                                setLine(s.key, l.key, {
                                  description: v,
                                  ...(r ? { rate: String(r) } : {}),
                                });
                                focusNext.current = `${l.key}:width`;
                              }}
                              className={red(tried && !l.description.trim())}
                            />
                            {(l.measurement_no || unknownMedia) && (
                              <p className="mt-0.5 text-[11px] leading-tight">
                                {l.measurement_no && (
                                  <span className="text-muted-foreground">{l.measurement_no} </span>
                                )}
                                {unknownMedia && (
                                  <span className="text-amber-700 dark:text-amber-400">
                                    Not in the Media list: pick one before making an order.
                                  </span>
                                )}
                              </p>
                            )}
                          </div>
                          {NUM_FIELDS.map((f) => {
                            const v = l[f.key];
                            const bad = (!!v && !twoPlaces(v)) || (tried && !twoPlaces(v));
                            return (
                              <label key={f.key} className="grid min-w-0 content-start gap-0.5">
                                <span className="text-[11px] text-muted-foreground md:sr-only">
                                  {f.label}
                                  <span className="sr-only">
                                    , store {i + 1} line {j + 1}
                                  </span>
                                </span>
                                <Input
                                  data-qf={`${l.key}:${f.key}`}
                                  inputMode="decimal"
                                  enterKeyHint={f.key === "rate" ? "done" : "next"}
                                  className={cn(
                                    "px-2",
                                    f.key === "rate" ? "text-right" : "text-center",
                                    red(bad),
                                  )}
                                  value={v}
                                  onFocus={(e) => e.currentTarget.select()}
                                  onKeyDown={onEnter(s, l, f.key)}
                                  onChange={(e) =>
                                    setLine(s.key, l.key, { [f.key]: e.target.value })
                                  }
                                />
                                {f.key === "rate" && card != null && Number(l.rate) !== card && (
                                  <button
                                    type="button"
                                    className="text-right text-[10px] text-primary underline"
                                    onClick={() => setLine(s.key, l.key, { rate: String(card) })}
                                  >
                                    Card {card}
                                  </button>
                                )}
                              </label>
                            );
                          })}
                          <div className="hidden pt-2 text-right text-sm tabular-nums md:block">
                            {l.fig ? num(l.fig.total_sft) : "—"}
                          </div>
                          <div className="hidden pt-2 text-right text-sm font-medium tabular-nums md:block">
                            {l.fig ? inr(l.fig.amount) : "—"}
                          </div>
                          <div className="col-span-4 flex items-center justify-between md:col-span-1 md:justify-end">
                            <span className="text-sm tabular-nums md:hidden">
                              {l.fig ? (
                                <>
                                  <span className="text-muted-foreground">
                                    {num(l.fig.total_sft)} sft ·{" "}
                                  </span>
                                  <span className="font-medium">{inr(l.fig.amount)}</span>
                                </>
                              ) : (
                                <span className="text-muted-foreground">Line {j + 1}</span>
                              )}
                            </span>
                            <div className="flex">
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="h-9 w-9"
                                aria-label={`Duplicate store ${i + 1} line ${j + 1}`}
                                title="Duplicate line"
                                onClick={() => addLine(s.key, l)}
                              >
                                <Copy className="h-4 w-4" />
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="h-9 w-9 text-muted-foreground hover:text-destructive"
                                aria-label={`Remove store ${i + 1} line ${j + 1}`}
                                title="Remove line"
                                onClick={() => removeLine(s.key, l.key)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between border-t pt-2">
                    <Button type="button" size="sm" variant="ghost" onClick={() => addLine(s.key)}>
                      <Plus className="mr-1.5 h-4 w-4" />
                      Add line
                    </Button>
                    <span className="text-sm">
                      <span className="text-muted-foreground">Store total </span>
                      <span className="font-medium tabular-nums">{inr(s.amount)}</span>
                    </span>
                  </div>
                </div>
              )}
            </div>
          );
        })}

        <Button
          type="button"
          variant="outline"
          className="h-11 w-full border-dashed"
          onClick={addStore}
        >
          <Plus className="mr-1.5 h-4 w-4" />
          Add store
        </Button>
      </section>

      {/* ------------------------------------------------ totals and Save, always in reach */}
      <div className="sticky bottom-0 z-20 -mx-4 border-t bg-card/95 px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.06)] backdrop-blur sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-muted-foreground">
              Total {inr(sums.total)} + GST 18% {inr(sums.gst)}
            </p>
            <p className="text-base font-semibold tabular-nums">{inr(sums.grand_total)}</p>
            {quotation && quotation.status !== "DRAFT" && (
              <p className="truncate text-[11px] text-amber-700">
                Saving makes Rev {quotation.revision + 1} and marks it Sent again.
              </p>
            )}
            {tried && problem && (
              <button
                type="button"
                className="block max-w-full truncate text-left text-xs text-destructive underline"
                onClick={trySave}
              >
                {problem.message}
              </button>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => (onCancel ? onCancel() : history.back())}
          >
            Cancel
          </Button>
          <Button type="button" onClick={trySave} disabled={save.isPending || wrongRows > 0}>
            {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            {!quotation
              ? "Save quotation"
              : quotation.status === "DRAFT"
                ? "Save"
                : `Save Rev ${quotation.revision + 1}`}
          </Button>
        </div>
      </div>

      {paste !== null && (
        <PasteDialog
          initial={paste}
          known={areaKnown}
          onClose={() => setPaste(null)}
          onAdd={(lines) => {
            addFlat(lines, "the paste");
            setPaste(null);
          }}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ client picker */

function ClientPicker({
  clients,
  value,
  onPick,
  disabled,
  invalid,
}: {
  clients: QuotableClient[];
  value: number | null;
  onPick: (id: number) => void;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const current = clients.find((c) => c.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id="q-client"
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          disabled={disabled}
          className={cn(
            "h-10 w-full justify-between px-3 font-normal",
            invalid && "border-destructive",
          )}
        >
          <span className={cn("truncate", !current && "text-muted-foreground")}>
            {current ? current.name : "Search and pick the client"}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[var(--radix-popover-trigger-width)] min-w-[260px] p-0"
        align="start"
      >
        <Command>
          <CommandInput placeholder="Search by name or short name" />
          <CommandList>
            <CommandEmpty>No client matches.</CommandEmpty>
            <CommandGroup>
              {clients.map((c) => (
                <CommandItem
                  key={c.id}
                  value={`${c.name} ${c.short_name ?? ""} #${c.id}`}
                  onSelect={() => {
                    onPick(c.id);
                    setOpen(false);
                  }}
                >
                  <Check
                    className={cn(
                      "mr-2 h-4 w-4 shrink-0",
                      value === c.id ? "opacity-100" : "opacity-0",
                    )}
                  />
                  <span className="flex-1 truncate">{c.name}</span>
                  {c.short_name && (
                    <span className="ml-2 shrink-0 text-xs text-muted-foreground">
                      {c.short_name}
                    </span>
                  )}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/* ------------------------------------------------------------------ paste from Excel */

function PasteDialog({
  initial,
  known,
  onClose,
  onAdd,
}: {
  initial: string;
  known: (area: string) => boolean;
  onClose: () => void;
  onAdd: (lines: PastedLine[]) => void;
}) {
  const [text, setText] = useState(initial);
  const rules = useLineRules();
  const out = useMemo(() => parsePastedLines(text, rules.perPiece), [text, rules]);
  const unknown = [
    ...new Set(out.lines.filter((l) => !known(l.area_name)).map((l) => l.area_name)),
  ];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Paste lines from Excel</DialogTitle>
          <DialogDescription>
            In Excel or Google Sheets, select rows with the columns Store Name, Area Name,
            Description, W, H, Qty and Rate (Rate may be left empty: the card rate fills it), copy
            them, and paste here.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          autoFocus
          rows={6}
          className="font-mono text-xs"
          placeholder={"Big C Mobiles\tWarangal\tACP Led Sign Board\t120\t48\t1\t750"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        {out.lines.length > 0 && (
          <div className="max-h-52 overflow-auto rounded-md border text-xs">
            <table className="w-full">
              <thead className="bg-muted/50 text-left text-muted-foreground">
                <tr>
                  <th className="px-2 py-1">Store</th>
                  <th className="px-2 py-1">Area</th>
                  <th className="px-2 py-1">Description</th>
                  <th className="px-2 py-1 text-right">W × H × Qty</th>
                  <th className="px-2 py-1 text-right">Rate</th>
                </tr>
              </thead>
              <tbody>
                {out.lines.slice(0, 50).map((l) => (
                  <tr key={l.row} className="border-t">
                    <td className="px-2 py-1">{l.store_name}</td>
                    <td className={cn("px-2 py-1", !known(l.area_name) && "text-destructive")}>
                      <NameText>{l.area_name}</NameText>
                    </td>
                    <td className="px-2 py-1">{l.description}</td>
                    <td className="whitespace-nowrap px-2 py-1 text-right">
                      {num(l.width_in)} × {num(l.height_in)} × {num(l.qty)}
                    </td>
                    <td className="px-2 py-1 text-right">{l.rate ?? "card"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {unknown.length > 0 && (
          <p className="text-xs text-destructive">
            Not in Locations: {unknown.slice(0, 6).join(", ")}
            {unknown.length > 6 ? ` and ${unknown.length - 6} more` : ""}. These come in marked red,
            for you to pick the right area.
          </p>
        )}
        {out.problems.length > 0 && (
          <div role="status" className="rounded-xl border-2 border-destructive bg-destructive/10 p-3 text-sm">
            <p className="font-semibold text-destructive">Fix this in the box above, or delete the row there</p>
            <ul className="mt-1 text-xs">
              {out.problems.slice(0, 5).map((p) => <li key={p}>{p}</li>)}
              {out.problems.length > 5 && <li>And {out.problems.length - 5} more.</li>}
            </ul>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!out.lines.length || out.problems.length > 0} onClick={() => onAdd(out.lines)}>
            Add {out.lines.length || ""} line{out.lines.length === 1 ? "" : "s"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
