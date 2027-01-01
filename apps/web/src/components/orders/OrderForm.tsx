import { SumInput } from "@/components/ui/sum-input";
import { useMemo, useState, useEffect, useRef } from "react";
import { motion } from "framer-motion";
import { Trash2, Plus, Send, Upload, FileSpreadsheet, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { downloadOrderTemplate } from "@/api/orders";
import { lookupRates, useLineRules } from "@/api/rateCards";
import { useQuery } from "@tanstack/react-query";
import { inr } from "@/lib/format";
import {
  LOSS_REMARK_TYPES,
  ADJUSTMENT_REMARK_TYPES,
  NORMAL_REMARK_LABEL,
  isLossRemark,
  isAmountRemark,
  remarkNeedsReason,
  lineBillable,
} from "@/lib/constants";
import type { CreateOrderInput, CreateOrderItemInput, Order, UserRole } from "@sb-oms/shared-types";
import { ClientCombobox, LocationCombobox, MediaCombobox } from "./AutocompleteComboboxes";
import { CashCustomerFields } from "./CashCustomerFields";
import { NO_PERSON, isSharedCash, personProblem, samePerson, type CashPerson } from "@/lib/cash-customer";
import { useTakesLinePo } from "@/components/common/ClientName";
import { fetchClientOwners } from "@/api/nameRequests";
import { OrderBlockNotice, useOrderBlock } from "./OrderBlockNotice";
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
import { FixThis } from "@/components/uploads/FixThis";
import { useSavedFix, useSheetFix } from "@/components/uploads/useSheetFix";
import type { FullUploadFix } from "@/api/uploadFixes";
import { REDO_LABEL, RECCE_REASON, isRecceItem, redoUnbilled } from "@/lib/redo";
import { EMPTY_TRANSPORT, TRANSPORT_NOTE, TRANSPORT_PICKED_NOTE, TransportFields, transportAmount, transportOf, useFarLocations, type TransportText } from "./Transport";
import { lineSft, sizeForSft } from "@/lib/custom-sft";
import { parseOrderSheet, type ParsedStore, type SheetParseResult } from "@/lib/order-sheet";

interface Line {
  id: string;
  originalId?: number;
  media: string;
  /** The line's own PO, shown only for a client that takes one per line. */
  po_number: string;
  /** Raw text as typed, so a partial decimal ("48.") survives re-render. */
  width_inches: string;
  /** Raw text as typed, so a partial decimal ("36.") survives re-render. */
  height_inches: string;
  /** Custom SFT as typed, for the whole line: the size follows it. Undefined while the size is typed. */
  customSft?: string;
  /** The size before Custom SFT was opened: its shape is kept, and closing the box brings it back. */
  sizeBefore?: { width: string; height: string };
  /** Whole units only - the field is step="1" and the importer rejects fractions. */
  qty: number;
  /** Raw text as typed (e.g. "12.5"), so a partial decimal survives re-render. */
  rate: string;
  remarks?: string | null;
  remarks_other_text?: string | null;
  /** Extra / Less figure as typed. For Less in "new amount" mode it is the amount after discount. */
  adjustment_amount: string;
  /** How a Less Amount is typed: the discount itself, or the new line amount. */
  lessMode: "discount" | "newAmount";
  /** The saved remark was confirmed by an admin (a saved line only). */
  confirmed?: boolean;
  /** Revised only: what the saved line came to before its first correction. */
  original_amount?: number | null;
  /**
   * A new line whose rate differs from the rate card: true puts the typed rate on the card too
   * ("Update rate card": live for an admin, sent to the admin for a CSM). Default: this order only.
   */
  updateCard?: boolean;
  /** A line made again (reprint or warranty): shown, and changed only through its own request. */
  redo?: string;
  /** Such a line that is not edited here: waiting, rejected or warranty work. */
  fixed?: boolean;
  /** Such a line waiting or rejected: in no total. */
  unbilled?: boolean;
}

/** A recce line item makes its line a Recce order by itself (owner, 2026-12-29); another item takes that off. */
const recceRemark = (l: Pick<Line, "remarks" | "remarks_other_text" | "originalId">, media: string): Partial<Line> => {
  if (l.originalId) return {};
  if (isRecceItem(media)) return l.remarks ? {} : { remarks: "Recce", remarks_other_text: RECCE_REASON };
  return l.remarks === "Recce" && l.remarks_other_text === RECCE_REASON ? { remarks: null, remarks_other_text: null } : {};
};

/**
 * Keep only digits and a single decimal point, capped at two decimal places
 * (these columns are DECIMAL(10,2), so anything finer would be lost on save).
 */
function sanitizeDecimal(raw: string): string {
  let v = raw.replace(/[^\d.]/g, "");
  const dot = v.indexOf(".");
  if (dot !== -1) {
    const intPart = v.slice(0, dot);
    const decPart = v.slice(dot + 1).replace(/\./g, "").slice(0, 2);
    v = `${intPart}.${decPart}`;
  }
  return v;
}

/** Tidy the field on blur: "12." -> "12", ".5" -> "0.5". Typed precision is kept. */
function normalizeDecimal(v: string): string {
  if (v === "" || v === ".") return "";
  let out = v.endsWith(".") ? v.slice(0, -1) : v;
  if (out.startsWith(".")) out = `0${out}`;
  return out;
}

/** Numeric value of a decimal text field; blank or partial input counts as 0. */
function numOf(v: string): number {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

/** Moves the size with a custom SFT or its qty. A size typed by hand ends the custom SFT. */
function withCustomSft(old: Line, next: Line): Line {
  if (next.customSft === undefined) return next;
  if (numOf(next.width_inches) !== numOf(old.width_inches) || numOf(next.height_inches) !== numOf(old.height_inches)) {
    return { ...next, customSft: undefined, sizeBefore: undefined };
  }
  if (next.customSft === old.customSft && next.qty === old.qty) return next;
  // Just opened, or the qty is being retyped: nothing to work out yet.
  if (old.customSft === undefined || !(next.qty > 0)) return next;
  const before = next.sizeBefore ?? { width: next.width_inches, height: next.height_inches };
  const size = sizeForSft(numOf(next.customSft), next.qty, { width: numOf(before.width), height: numOf(before.height) });
  return { ...next, width_inches: size ? String(size.width) : before.width, height_inches: size ? String(size.height) : before.height };
}

/** One store's block: its own address, its own PO, and its own line items nested inside. */
interface StoreBlock {
  id: string;
  /** OrderStore.id when this block is an existing store being edited. */
  originalId?: number;
  store_name: string;
  location: string;
  po_number: string;
  /** Direct install: its lines are fitted with no printing. Set here for new stores only. */
  no_printing: boolean;
  lines: Line[];
}

const blankLine = (): Line => ({
  id: crypto.randomUUID(), media: "", po_number: "", width_inches: "", height_inches: "", qty: 1, rate: "",
  remarks: null, remarks_other_text: null, adjustment_amount: "", lessMode: "discount",
});

/** Id of the blank line an "Add Line Item" shortcut opens the form with. */
const NEW_LINE_ID = "shortcut-new-line";

const blankStore = (): StoreBlock => ({
  id: crypto.randomUUID(), store_name: "", location: "", po_number: "", no_printing: false, lines: [blankLine()],
});

const toLine = (item: any): Line => ({
  id: crypto.randomUUID(),
  originalId: item.id,
  media: item.media,
  po_number: item.po_number ?? "",
  width_inches: !Number(item.width_inches) ? "" : String(item.width_inches),
  height_inches: !Number(item.height_inches) ? "" : String(item.height_inches),
  qty: Number(item.qty),
  rate: item.rate == null ? "" : String(item.rate),
  remarks: item.remarks ?? null,
  remarks_other_text: item.remarks_other_text ?? null,
  adjustment_amount: item.adjustment_amount == null ? "" : String(item.adjustment_amount),
  lessMode: "discount",
  confirmed: !!item.remarks_confirmed,
  original_amount: item.original_amount ?? null,
  ...(item.redo_state && { redo: `${REDO_LABEL[item.redo_kind as keyof typeof REDO_LABEL]}${item.redo_state === "PENDING" ? ", waiting" : item.redo_state === "REJECTED" ? ", wasted" : ""}`, unbilled: redoUnbilled(item), fixed: redoUnbilled(item) || item.redo_kind === "WARRANTY" }),
});
/** A row of a sheet, which names no remark. */
const toNewLine = (item: any): Line => {
  const line = toLine(item);
  return { ...line, ...recceRemark(line, line.media) };
};

/**
 * What makes a store distinct within an order: its name AND its location. A chain has
 * the same name in several places, so the name on its own does not identify a store.
 */
const storeKey = (name: string, location: string) =>
  `${name.trim().toLowerCase()}\u0000${location.trim().toLowerCase()}`;

/** A line the user has actually started filling in. */
const lineHasContent = (l: Line) =>
  l.media.trim() !== "" || numOf(l.width_inches) > 0 || numOf(l.height_inches) > 0;

/** A store parsed from a sheet becomes a form block, with fresh ids. */
const toStoreBlock = (s: ParsedStore): StoreBlock => ({
  id: crypto.randomUUID(),
  store_name: s.store_name,
  location: s.location,
  po_number: s.po_number,
  no_printing: false,
  // A store whose rows all failed validation still gets an editable block.
  lines: s.items.length > 0 ? s.items.map(toNewLine) : [blankLine()],
});

/** Existing order -> store blocks. Falls back to the flat item list for older payloads. */
function storeBlocksOf(order?: Order): StoreBlock[] {
  if (!order) return [blankStore()];
  if (order.stores?.length) {
    return order.stores.map((s) => ({
      id: crypto.randomUUID(),
      originalId: s.id,
      store_name: s.store_name,
      location: s.location,
      po_number: s.po_number ?? "",
      no_printing: !!s.no_printing,
      // Transportation has its own place at the end of the form.
      lines: (s.items ?? []).filter((i) => !i.is_transport).map(toLine),
    }));
  }
  return [{
    id: crypto.randomUUID(),
    store_name: "",
    location: "",
    po_number: "",
    no_printing: false,
    lines: order.items?.length ? order.items.map(toLine) : [blankLine()],
  }];
}

/** Small caps titles for the form's sections. */
const sectionTitle = "text-xs font-semibold uppercase tracking-wider text-muted-foreground";
/** Field labels: small, so the boxes carry the weight. */
const fieldLabel = "text-xs font-medium text-muted-foreground";

/** A small line-item input. The field name is a placeholder, so it vanishes on typing and the whole box holds the value. */
function LineInput({ className, ...props }: React.ComponentProps<typeof Input>) {
  return (
    <Input
      type="text"
      autoComplete="off"
      {...props}
      // No number spinners: they ate the room the value needs.
      className={`h-9 tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none ${className ?? ""}`}
    />
  );
}

export interface OrderFormProps {
  defaultValues?: Order;
  /** What the boxes start with when that differs from the saved order: a change sent back to correct. */
  draft?: Order;
  /** A new order's client and first store, filled in to start with. */
  start?: { client_name: string; store_name: string; location?: string };
  onSubmit: (data: CreateOrderInput) => Promise<void>;
  isSubmitting?: boolean;
  userRole?: UserRole | string;
  /** Billing has started: header fields stay open, line items freeze. */
  lineItemsLocked?: boolean;
  /** Opened from an "Add Line Item" shortcut: start with a blank line on the last store, in view. */
  startWithNewLine?: boolean;
  /**
   * A CSM editing a saved order: saved lines open for change and removal, and the page sends
   * the essentials (rate, size, qty, lines, client, store, location) to the admin for approval.
   */
  requestMode?: boolean;
  /** A saved cash order: this person may change who it is for. */
  canEditPerson?: boolean;
  /** Bumped by the page's "Add line item" shortcut: each new value adds a blank line on the last store. */
  addLineSignal?: number;
}

/** A saved line as the form compares it: what would count as a change needing approval. */
const savedLineChanged = (l: Line, item: any) =>
  !!item &&
  (l.media !== item.media ||
    numOf(l.width_inches) !== Number(item.width_inches) ||
    numOf(l.height_inches) !== Number(item.height_inches) ||
    Number(l.qty) !== Number(item.qty) ||
    numOf(l.rate) !== Number(item.rate));

export function OrderForm({ defaultValues, draft = defaultValues, start, onSubmit, isSubmitting = false, userRole, lineItemsLocked = false, startWithNewLine = false, requestMode = false, canEditPerson = true, addLineSignal = 0 }: OrderFormProps) {
  const [clientName, setClientName] = useState(draft?.client_name || start?.client_name || "");
  /** Who the order is for, when its client is the one every CSM's cash customers share. */
  const [person, setPerson] = useState<CashPerson>(() => {
    const c = defaultValues?.cash_contact;
    return c && isSharedCash(defaultValues?.client_name) ? { name: c.name ?? "", phone: c.phone ?? "", area: c.area ?? "" } : NO_PERSON;
  });
  const sharedCash = isSharedCash(clientName);
  const [poNumber, setPoNumber] = useState(defaultValues?.po_number || "");
  // In request mode a new client waits for approval, so the saved one still decides.
  const linePo = useTakesLinePo(requestMode ? defaultValues?.client_name : clientName);
  // A new order by a CSM: the client may be on hold for an old order or an unpaid bill.
  const checkBlock = !defaultValues && userRole === "CSM";
  const { data: blockState } = useOrderBlock(clientName, checkBlock);
  const onHold = checkBlock && !!blockState?.blocked && !blockState.exception;
  // A new order for a cash customer: its area is the store's name and location to start with (owner, 2026-12-28).
  const { data: clientInfo } = useQuery({
    queryKey: ["client-owners", clientName],
    queryFn: () => fetchClientOwners(clientName),
    enabled: !defaultValues && !!clientName.trim(),
    staleTime: 60_000,
    retry: false,
  });
  const cashArea = defaultValues ? "" : sharedCash ? person.area.trim() : (clientInfo?.cash_area?.trim() ?? "");
  const filledArea = useRef("");
  useEffect(() => {
    const was = filledArea.current;
    // Another client: the area filled in for the last one goes, and what was typed stays.
    if (cashArea === was) return;
    filledArea.current = cashArea;
    setStores((ss) => {
      const [first, ...rest] = ss;
      const mine = (v: string) => !v.trim() || (!!was && v === was);
      if (!first || rest.length || first.originalId) return ss;
      return [{ ...first, store_name: mine(first.store_name) ? cashArea.slice(0, 100) : first.store_name, location: mine(first.location) ? cashArea.slice(0, 100) : first.location }];
    });
  }, [cashArea]);
  const [orderRemark, setOrderRemark] = useState(defaultValues?.order_remark || "");
  const [stores, setStores] = useState<StoreBlock[]>(() => {
    const blocks = storeBlocksOf(draft);
    if (start && !defaultValues) Object.assign(blocks[0]!, { store_name: start.store_name, location: start.location ?? "" });
    if (!startWithNewLine || lineItemsLocked || !defaultValues) return blocks;
    const last = blocks[blocks.length - 1]!;
    return [...blocks.slice(0, -1), { ...last, lines: [...last.lines, { ...blankLine(), id: NEW_LINE_ID }] }];
  });
  // Bring the shortcut's new line into view once, and put the cursor in its line item box.
  useEffect(() => {
    if (!startWithNewLine) return;
    const row = document.querySelector<HTMLElement>(`[data-line-id="${NEW_LINE_ID}"]`);
    row?.scrollIntoView({ behavior: "smooth", block: "center" });
    row?.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true });
  }, [startWithNewLine]);

  // The page's "Add line item" shortcut: a blank line on the last store, brought into view.
  const [focusLineId, setFocusLineId] = useState<string | null>(null);
  useEffect(() => {
    if (!addLineSignal || lineItemsLocked) return;
    const id = `added-line-${addLineSignal}`;
    setStores((ss) => {
      const last = ss[ss.length - 1]!;
      return [...ss.slice(0, -1), { ...last, lines: [...last.lines, { ...blankLine(), id }] }];
    });
    setFocusLineId(id);
  }, [addLineSignal, lineItemsLocked]);
  useEffect(() => {
    if (!focusLineId) return;
    const row = document.querySelector<HTMLElement>(`[data-line-id="${focusLineId}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.querySelector<HTMLElement>("input, button")?.focus({ preventScroll: true });
    setFocusLineId(null);
  }, [focusLineId, stores]);

  /**
   * Transportation (owner, 2026-12-29): one line for the whole order once a store is Out of Base
   * City. A saved order without it is asked only when a store is added or moved. Any order may
   * have it: picking it as a line item asks for the kilometres too (owner, 2026-12-31).
   */
  const savedTrip: any = useMemo(() => (defaultValues?.items ?? []).find((i: any) => i.is_transport), [defaultValues]);
  const [trip, setTrip] = useState<TransportText>(() => {
    // A change sent back shows the trip it asked for, on the saved line or beside it.
    const t: any = (draft?.items ?? []).find((i: any) => i.is_transport) ?? savedTrip ?? (draft as any)?.transport;
    return t ? { km: String(t.transport_km ?? t.qty ?? t.km), rate: String(t.rate) } : EMPTY_TRANSPORT;
  });
  const { data: farData } = useFarLocations(stores.map((s) => s.location), !lineItemsLocked && !(defaultValues as any)?.is_lump_sum);
  const far = useMemo(() => new Set((farData?.locations ?? []).map((l) => l.trim().toLowerCase())), [farData]);
  const isFar = (s: StoreBlock) => far.has(s.location.trim().toLowerCase());
  const storesMoved = !defaultValues || stores.some((s) => !s.originalId || s.location !== (defaultValues.stores ?? []).find((p) => p.id === s.originalId)?.location);
  const needsTrip = stores.some(isFar) && storesMoved;
  const [tripPicked, setTripPicked] = useState(false);
  const showTrip = !!savedTrip || needsTrip || tripPicked;
  /** Picked by the CSM only, so it can be taken off again. */
  const tripOptional = tripPicked && !savedTrip && !needsTrip;
  const isTripItem = (media: string) => media.trim().toLowerCase() === (farData?.transport ?? "Transportation").trim().toLowerCase();
  const tripRef = useRef<HTMLElement>(null);
  const [tripAsked, setTripAsked] = useState(0);
  // Bring the kilometres box into view, once the pick-list has closed and given its focus back.
  useEffect(() => {
    if (!tripAsked) return;
    const t = setTimeout(() => {
      tripRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      tripRef.current?.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
    }, 100);
    return () => clearTimeout(t);
  }, [tripAsked]);
  /** Transportation picked on a line: its own boxes open, and a new line picked for it goes. */
  const pickTrip = (store: StoreBlock, line: Line) => {
    if (savedTrip) toast.info("This order already has transportation", { description: "Change its kilometres or rate here." });
    else setTripPicked(true);
    if (!line.originalId) removeLine(store.id, line.id);
    setTripAsked((n) => n + 1);
  };
  const tripAmount = showTrip ? transportAmount(trip) : 0;
  const tripChanged = !!savedTrip && (numOf(trip.km) !== Number(savedTrip.qty) || numOf(trip.rate) !== Number(savedTrip.rate));

  // Request mode: what saves at once and what goes to the admin, worked out as the CSM types.
  const savedItems = useMemo(() => new Map<number, any>((defaultValues?.items ?? []).map((i: any) => [i.id, i])), [defaultValues]);
  const savedStores = useMemo(() => new Map<number, any>((defaultValues?.stores ?? []).map((s: any) => [s.id, s])), [defaultValues]);
  const requestSummary = useMemo(() => {
    if (!requestMode) return null;
    const kept = new Set<number>();
    let newLines = 0;
    let newStores = 0;
    let changedLines = 0;
    let storeEdits = 0;
    for (const s of stores) {
      if (!s.originalId) {
        newStores++;
        newLines += s.lines.length;
        continue;
      }
      const prev = savedStores.get(s.originalId);
      if (prev && (s.store_name !== prev.store_name || s.location !== prev.location)) storeEdits++;
      for (const l of s.lines) {
        if (!l.originalId) newLines++;
        else {
          kept.add(l.originalId);
          if (savedLineChanged(l, savedItems.get(l.originalId))) changedLines++;
        }
      }
    }
    if (savedTrip) kept.add(savedTrip.id);
    if (tripChanged) changedLines++;
    if (tripOptional) newLines++;
    const removedLines = [...savedItems.keys()].filter((id) => !kept.has(id)).length;
    const clientChanged = !!defaultValues && clientName !== defaultValues.client_name;
    return { newLines, newStores, changedLines, removedLines, storeEdits, clientChanged, needsApproval: changedLines + removedLines + storeEdits + (clientChanged ? 1 : 0) };
  }, [requestMode, stores, savedItems, savedStores, clientName, defaultValues, savedTrip, tripChanged, tripOptional]);

  const isAdmin = userRole === "ADMIN";
  // On a saved order only its own CSM or an admin changes who it is for.
  const wasShared = isSharedCash(defaultValues?.client_name);
  const askPerson = sharedCash && canEditPerson && (!requestMode || wasShared);
  /** An order from before the details were asked for can still be saved without them. */
  const personGiven = askPerson && !(wasShared && !defaultValues?.cash_name && samePerson(person, NO_PERSON));
  const rules = useLineRules(userRole === "CSM" || isAdmin);
  /** The whole line's SFT, rounded as the server rounds it, so the amount here is the one saved. */
  const getSft = (l: Line) => lineSft(numOf(l.width_inches), numOf(l.height_inches), l.qty);
  /** Charged by the piece: qty x rate. A saved line keeps its own unit while its item stays. */
  const isPiece = (l: Line) => {
    const saved = l.originalId ? savedItems.get(l.originalId) : undefined;
    return saved && saved.media === l.media ? !!saved.per_piece : rules.perPiece(l.media);
  };
  const getLineTotal = (l: Line) => l.unbilled ? 0 : Number(((isPiece(l) ? l.qty : getSft(l)) * numOf(l.rate)).toFixed(2));
  const isLossLine = (l: Line) => isLossRemark(l.remarks);
  /** The Extra / Less figure in rupees, whichever way the Less Amount was typed. */
  const getAdjustment = (l: Line) => {
    const typed = numOf(l.adjustment_amount);
    if (l.remarks === "LessAmount" && l.lessMode === "newAmount") return Math.max(0, getLineTotal(l) - typed);
    return typed;
  };
  /**
   * What a line comes to on the bill. An admin's remark is confirmed on save; a CSM's new
   * remark is only a proposal, so it is billed at the plain amount until an admin decides.
   */
  const getLineBillable = (l: Line) =>
    isAdmin || l.confirmed ? lineBillable(getLineTotal(l), l.remarks, getAdjustment(l)) : getLineTotal(l);
  const storeTotal = (s: StoreBlock) => s.lines.reduce((sum, l) => sum + getLineTotal(l), 0);

  const allLines = useMemo(() => stores.flatMap((s) => s.lines), [stores]);
  const total = useMemo(() => tripAmount + allLines.reduce((s, l) => s + getLineTotal(l), 0), [allLines, rules, tripAmount]);
  const totalSft = useMemo(() => allLines.reduce((s, l) => s + getSft(l), 0), [allLines]);
  const lossTotal = useMemo(() => allLines.filter(isLossLine).reduce((s, l) => s + getLineTotal(l), 0), [allLines, rules]);
  const lossCount = useMemo(() => allLines.filter(isLossLine).length, [allLines]);
  // An admin's remarks are applied on save; an employee's are proposals that keep billing at
  // the plain amount until confirmed.
  const billable = useMemo(() => tripAmount + allLines.reduce((s, l) => s + getLineBillable(l), 0), [allLines, isAdmin, rules, tripAmount]);
  const adjustmentNet = useMemo(
    () => allLines.filter((l) => !isLossLine(l)).reduce((s, l) => s + getLineBillable(l) - getLineTotal(l), 0),
    [allLines, isAdmin, rules],
  );

  const fileInputRef = useRef<HTMLInputElement>(null);
  /** A parsed sheet held while the user decides how to merge it into a form with content. */
  const [pendingImport, setPendingImport] = useState<SheetParseResult | null>(null);

  /** One blank store block with nothing typed into it. */
  const isFormUntouched = () =>
    stores.length === 1 &&
    !stores[0]!.store_name.trim() &&
    !stores[0]!.location.trim() &&
    !stores[0]!.lines.some(lineHasContent);

  const applyReplace = () => {
    importDecided.current = true;
    if (pendingImport) setStores(pendingImport.stores.map(toStoreBlock));
    setPendingImport(null);
  };

  /** Append, merging into a block for the same store and location — submit rejects duplicates. */
  const applyAppend = () => {
    importDecided.current = true;
    appendStores(pendingImport?.stores);
    setPendingImport(null);
  };

  /** Adds a sheet's rows after what is already on the form; nothing typed or saved is touched. */
  const appendStores = (parsedStores: SheetParseResult["stores"] | undefined) => {
    if (parsedStores) {
      setStores((ss) => {
        const next = [...ss];
        for (const parsed of parsedStores) {
          const key = storeKey(parsed.store_name, parsed.location);
          const at = next.findIndex((b) => storeKey(b.store_name, b.location) === key);
          if (at === -1) {
            next.push(toStoreBlock(parsed));
            continue;
          }
          const existing = next[at]!;
          const kept = existing.lines.filter(lineHasContent);
          const merged = [...kept, ...parsed.items.map(toNewLine)];
          next[at] = { ...existing, lines: merged.length > 0 ? merged : [blankLine()] };
        }
        return next;
      });
    }
  };

  const patchStore = (storeId: string, patch: Partial<StoreBlock>) =>
    setStores((ss) => ss.map((s) => (s.id === storeId ? { ...s, ...patch } : s)));
  const addStoreBlock = () => setStores((ss) => [...ss, blankStore()]);
  const removeStoreBlock = (storeId: string) =>
    setStores((ss) => (ss.length > 1 ? ss.filter((s) => s.id !== storeId) : ss));

  // The client's rate card on the order's day: fills the rate when a line item is picked.
  const orderDay = (defaultValues?.created_at ? new Date(defaultValues.created_at) : new Date()).toISOString().slice(0, 10);
  const { data: cardData } = useQuery({
    queryKey: ["rate-card-lookup", clientName.trim().toLowerCase(), orderDay, defaultValues?.id],
    queryFn: () => lookupRates(clientName.trim(), orderDay, defaultValues?.id),
    enabled: !!clientName.trim() && (userRole === "CSM" || userRole === "ADMIN"),
    staleTime: 60_000,
  });
  const cardRates = useMemo(() => new Map((cardData?.rates ?? []).map((r) => [r.media.toLowerCase(), r.rate])), [cardData]);
  const cardFor = (media: string) => cardRates.get(media.trim().toLowerCase());
  // A rate box still empty takes the card rate once the client's card arrives.
  useEffect(() => {
    if (cardRates.size === 0) return;
    setStores((ss) =>
      ss.map((s) => ({
        ...s,
        lines: s.lines.map((l) => {
          const c = cardRates.get(l.media.trim().toLowerCase());
          return !l.originalId && !l.rate && c != null ? { ...l, rate: String(c) } : l;
        }),
      })),
    );
  }, [cardRates]);

  const update = (storeId: string, id: string, patch: Partial<Line>) =>
    setStores((ss) => ss.map((s) => (s.id === storeId
      ? {
          ...s,
          lines: s.lines.map((l) => {
            if (l.id !== id) return l;
            const next = withCustomSft(l, { ...l, ...patch });
            // An admin changing a saved line's size, qty or rate is revising it: preselect
            // Revised so the reason gets asked for, instead of a loss type.
            const sizeOrRate = next.width_inches !== l.width_inches || next.height_inches !== l.height_inches || "qty" in patch || "rate" in patch;
            if (isAdmin && l.originalId && sizeOrRate && !l.remarks) next.remarks = "Revised";
            return next;
          }),
        }
      : s)));
  const addLine = (storeId: string) =>
    setStores((ss) => ss.map((s) => (s.id === storeId ? { ...s, lines: [...s.lines, blankLine()] } : s)));
  const removeLine = (storeId: string, id: string) =>
    setStores((ss) => ss.map((s) => (s.id === storeId && s.lines.length > 1
      ? { ...s, lines: s.lines.filter((l) => l.id !== id) }
      : s)));

  /**
   * Fetch the template through the API client so it carries the configured
   * baseURL and the auth cookie. A bare window.open() navigates instead of
   * fetching: if /api is not proxied on the current origin the SPA fallback
   * answers, and the user lands on the router's 404 page.
   */
  const handleTemplateDownload = async () => {
    try {
      await downloadOrderTemplate();
    } catch (err: any) {
      toast.error("Could not download template", { description: err?.message });
    }
  };

  // The sheet's wrong rows wait in the red block, and the order with them (owner, 2026-12-25).
  const sheetFix = useSheetFix("ORDER_FORM");
  const savedFix = useSavedFix("ORDER_FORM");
  const [sheetErrors, setSheetErrors] = useState<Pick<SheetParseResult, "errors" | "headerRow">>({ errors: [], headerRow: 1 });
  const wrongRows = new Set(sheetErrors.errors.map((e) => e.row)).size;
  /** Rows already on the form, so checking the sheet again adds only the corrected ones. */
  const takenRows = useRef(new Set<number>());
  const importDecided = useRef(false);
  const dropSheet = () => {
    void sheetFix.finish();
    setSheetErrors({ errors: [], headerRow: 1 });
  };

  /** Reads a new file, one from Drafts, or (null) the open sheet as corrected, into the form. */
  const readSheet = async (from: File | FullUploadFix | null) => {
    try {
      if (from instanceof File) {
        // Look the sheet up by name: older files also carry an example and a guide sheet, and
        // neither of those is data. The current template has its rows on the first sheet.
        await sheetFix.open(from, (all) => [all.find((s) => s.name.trim().toLowerCase() === "line items") ?? all[0]!]);
      } else if (from) await sheetFix.resume(from);
      if (!from && sheetFix.isEmpty(sheetErrors.headerRow)) return dropSheet();
      const result = parseOrderSheet(sheetFix.rows(), rules.perPiece);
      if (result.fileError) {
        if (from instanceof File) dropSheet();
        toast.error("Could not take this file", { description: result.fileError });
        return;
      }
      // This form is one order, and the template makes one order per client.
      if (result.clients.length > 1) {
        if (from instanceof File) dropSheet();
        toast.error(`This sheet has ${result.clients.length} clients`, { description: `That makes ${result.clients.length} orders. Use Bulk Upload for it.` });
        return;
      }
      if (from) takenRows.current = new Set();
      if (result.clients.length === 1 && !clientName.trim()) setClientName(result.clients[0]!);
      setSheetErrors(result);
      sheetFix.checked(new Set(result.errors.map((e) => e.row)).size);

      const fresh = result.stores
        .map((s) => ({ ...s, items: s.items.filter((i) => !takenRows.current.has(i.row)) }))
        .filter((s) => s.items.length > 0);
      if (result.transport && !savedTrip && !trip.km && !trip.rate) setTrip(result.transport);
      const totalItems = fresh.reduce((n, st) => n + st.items.length, 0);
      if (totalItems === 0) return;
      for (const s of fresh) for (const i of s.items) takenRows.current.add(i.row);

      // An untouched form applies straight away. Otherwise ask first, including for a
      // sheet with no Store Name column: that arrives as one unnamed store and would
      // otherwise replace whatever is already typed in.
      if (from && isFormUntouched()) {
        setStores(fresh.map(toStoreBlock));
        return;
      }
      // Editing a saved order, or corrected rows: they always go after the current line items.
      if (!from || defaultValues) {
        appendStores(fresh);
        toast.success(`Added ${totalItems} line item${totalItems === 1 ? "" : "s"} from the file`, {
          description: defaultValues ? "Check them, then Save Changes." : undefined,
        });
        return;
      }
      importDecided.current = false;
      setPendingImport({ ...result, stores: fresh });
    } catch (err) {
      toast.error("Could not read the file", { description: err instanceof Error ? err.message : "Make sure it is a valid Excel file." });
    }
  };
  const resumedFix = useRef(0);
  useEffect(() => {
    if (!savedFix || lineItemsLocked || resumedFix.current === savedFix.id) return;
    resumedFix.current = savedFix.id;
    void readSheet(savedFix);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedFix]);

  const handleExcelImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset the input so the same file can be re-imported if needed
    e.target.value = "";
    if (file) void readSheet(file);
  };

  /** A CSM's remark on a new line always carries its reason: the admin decides from it. */
  const reasonNeeded = (l: { remarks?: string | null; originalId?: number }) =>
    remarkNeedsReason(l.remarks) || (!isAdmin && !!l.remarks && !l.originalId);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (wrongRows > 0) throw new Error("Correct the rows in the red Fix this block first.");
    if (!clientName.trim()) throw new Error("Client Name is required");
    if (personGiven) {
      const problem = personProblem(person);
      if (problem) throw new Error(problem);
    }
    if (stores.some((s) => !s.store_name.trim() || !s.location.trim())) {
      throw new Error("Every store needs a name and a location.");
    }
    const keys = stores.map((s) => storeKey(s.store_name, s.location));
    if (new Set(keys).size !== keys.length) {
      throw new Error("The same store at the same location appears more than once in this order.");
    }
    // An item charged by the piece may leave both sizes empty, never one.
    const sizeOk = (l: Line) => (numOf(l.width_inches) > 0 && numOf(l.height_inches) > 0) || (isPiece(l) && !numOf(l.width_inches) && !numOf(l.height_inches));
    if (allLines.some((l) => !l.media.trim() || l.qty <= 0 || numOf(l.rate) <= 0)) {
      throw new Error("Every line item needs a media, a quantity and a rate.");
    }
    const noSize = allLines.find((l) => !sizeOk(l));
    if (noSize) throw new Error(isPiece(noSize) ? `${noSize.media}: type both the width and the height, or leave both empty.` : `${noSize.media} needs its width and height.`);
    for (const l of allLines) {
      if (reasonNeeded(l) && (l.remarks_other_text ?? "").trim().length < 3) {
        throw new Error("Write the reason for every line with a remark.");
      }
      if (isAmountRemark(l.remarks)) {
        if (!(getAdjustment(l) > 0)) throw new Error("Enter the amount for every Extra Amount or Less Amount line.");
        if (l.remarks === "LessAmount" && getAdjustment(l) > getLineTotal(l)) {
          throw new Error("A Less Amount cannot be more than its line.");
        }
      }
    }

    const pickedTrip = tripOptional ? transportOf(trip) : null;
    // A saved order takes a picked one as a new line; the server puts it on the right store.
    const pickedLine = defaultValues ? pickedTrip : null;
    const newTrip = !savedTrip && needsTrip ? transportOf(trip) : pickedLine ? null : pickedTrip;
    if (needsTrip && !transportOf(trip)) throw new Error("One or more stores are Out of Base City. Enter the transportation kilometres and rate at the end of the form.");
    if ((savedTrip || tripOptional) && !transportOf(trip)) throw new Error("Enter the transportation kilometres and rate.");
    const tripStore = savedTrip && (stores.find((s) => s.originalId === savedTrip.order_store_id) ?? stores.find((s) => s.originalId));
    const pickedStore = pickedLine && (stores.find((s) => s.originalId) ?? stores[0]);

    const payload: CreateOrderInput = {
      ...(newTrip && { transport: newTrip }),
      client_name: clientName,
      ...(personGiven && { cash_customer: { name: person.name.trim(), phone: person.phone.trim(), area: person.area.trim() } }),
      date: defaultValues?.created_at ? new Date(defaultValues.created_at).toISOString().split("T")[0] : new Date().toISOString().split("T")[0],
      po_number: poNumber || undefined,
      order_remark: orderRemark.trim() || null,
      stores: stores.map((s) => ({
        id: s.originalId,
        store_name: s.store_name,
        location: s.location,
        po_number: s.po_number || undefined,
        // A saved store changes this on the order page, not here.
        no_printing: s.originalId ? undefined : s.no_printing,
        items: [...s.lines.map((l) => ({
          id: l.originalId,
          media: l.media,
          po_number: linePo ? l.po_number.trim() || null : undefined,
          width_inches: numOf(l.width_inches),
          height_inches: numOf(l.height_inches),
          qty: l.qty,
          rate: numOf(l.rate),
          remarks: (l.remarks ?? null) as CreateOrderItemInput["remarks"],
          remarks_other_text: l.remarks ? (l.remarks_other_text ?? "").trim() || null : null,
          adjustment_amount: isAmountRemark(l.remarks) ? Number(getAdjustment(l).toFixed(2)) : null,
        })),
        ...(s === tripStore
          ? [{
              id: savedTrip.id,
              media: savedTrip.media,
              width_inches: Number(savedTrip.width_inches),
              height_inches: Number(savedTrip.height_inches),
              qty: numOf(trip.km),
              rate: numOf(trip.rate),
              // An admin's change to a saved line is a revision, with its reason.
              remarks: isAdmin && tripChanged && !savedTrip.remarks ? ("Revised" as const) : (savedTrip.remarks ?? null),
              remarks_other_text: isAdmin && tripChanged && !savedTrip.remarks ? "Transportation kilometres or rate changed" : (savedTrip.remarks_other_text ?? null),
              adjustment_amount: savedTrip.adjustment_amount ?? null,
              is_transport: true,
              transport_km: numOf(trip.km),
            }]
          : []),
        ...(pickedLine && s === pickedStore
          ? [{ media: farData?.transport ?? "Transportation", width_inches: 0, height_inches: 0, qty: pickedLine.km, rate: pickedLine.rate, remarks: null, remarks_other_text: null, adjustment_amount: null, is_transport: true, transport_km: pickedLine.km }]
          : [])],
      })),
      // New lines the user chose to put on the rate card (their rate differs from it).
      rate_card_updates: [
        ...new Set(
          allLines
            .filter((l) => !l.originalId && l.updateCard && cardFor(l.media) != null && numOf(l.rate) !== cardFor(l.media))
            .map((l) => l.media.trim()),
        ),
      ],
    };

    await onSubmit(payload);
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        // submit() throws when the form fails its own checks. Show that to the user:
        // it used to be rethrown as an unhandled rejection, so a blocked save looked
        // like nothing happening at all. Failures from the API are already caught and
        // reported by the page that owns onSubmit, so this only ever sees validation.
        submit(e).catch((err) =>
          toast.error(err instanceof Error ? err.message : "Could not save this order.")
        );
      }}
      className="grid gap-4 lg:grid-cols-3"
    >
      <div className="space-y-4 lg:col-span-2">
        <motion.section
          initial={false}
          animate={{ opacity: 1, y: 0 }}
          className="surface-panel p-3 sm:p-4"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className={sectionTitle}>Order</h2>
            {/* Bulk Upload: one sheet fills every store block at once. On a saved order its rows
                are added after the current line items. */}
            {!lineItemsLocked && (
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={handleTemplateDownload}
                  className="h-8 text-xs"
                  title="Download the order sheet template"
                >
                  <FileSpreadsheet className="mr-1 h-3.5 w-3.5" /> Template
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  className="h-8 text-xs"
                  title={defaultValues ? "Add line items from an order sheet" : "Fill every store from an order sheet"}
                >
                  <Upload className="mr-1 h-3.5 w-3.5" /> Bulk Upload
                </Button>
              </div>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <Label htmlFor="clientName" className={fieldLabel}>Client *</Label>
              <ClientCombobox keepAsked={!defaultValues} standard={!defaultValues} id="clientName" value={clientName} onChange={setClientName} className="mt-1 h-9" />
            </div>
            {askPerson && (
              <div className="sm:col-span-3">
                <CashCustomerFields idPrefix="cash" value={person} onChange={setPerson} keepAsked={!defaultValues} />
              </div>
            )}
            {checkBlock && clientName.trim() && (
              <div className="sm:col-span-3">
                <OrderBlockNotice client={clientName} enabled={checkBlock} />
              </div>
            )}
            <div>
              <Label htmlFor="poNumber" className={fieldLabel}>Job PO</Label>
              <Input
                id="poNumber"
                value={poNumber}
                onChange={(e) => setPoNumber(e.target.value)}
                placeholder="Optional"
                title="Covers the whole order"
                className="mt-1 h-9"
              />
            </div>
            <div className="sm:col-span-3">
              <Label htmlFor="orderRemark" className={fieldLabel}>Order remark</Label>
              <Textarea
                id="orderRemark"
                value={orderRemark}
                onChange={(e) => setOrderRemark(e.target.value)}
                placeholder="Optional: anything the team should know about this order"
                maxLength={1000}
                rows={2}
                className="mt-1 resize-none"
              />
            </div>
          </div>
        </motion.section>

        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          onChange={handleExcelImport}
          className="hidden"
        />

        <FixThis
          fix={sheetFix}
          problems={sheetErrors.errors}
          headerRow={sheetErrors.headerRow}
          hide={["transport km", "transport rate", "s.no", "date", "order no", "total sft", "amount", "remark", "reason"]}
          onCheck={() => void readSheet(null)}
          checking={isSubmitting}
          blocks={`The other rows are on the form. This order cannot be ${defaultValues ? "saved" : "submitted"} until ${wrongRows === 1 ? "this row is" : "these rows are"} right.`}
        />

        {stores.map((store, storeIdx) => (
        <motion.section
          key={store.id}
          initial={false}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
          className="surface-panel p-3 sm:p-4"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className={sectionTitle}>
              {stores.length > 1 ? `Store ${storeIdx + 1} of ${stores.length}` : "Store"}
            </h2>
            {stores.length > 1 && !store.originalId && (
              <Button type="button" size="sm" variant="ghost" onClick={() => removeStoreBlock(store.id)} className="h-8 text-xs">
                <Trash2 className="mr-1 h-3.5 w-3.5 text-destructive" /> Remove
              </Button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_9rem]">
            <div className="col-span-2 sm:col-span-1">
              <Label htmlFor={`storeName-${store.id}`} className={fieldLabel}>Store name *</Label>
              <Input
                id={`storeName-${store.id}`}
                value={store.store_name}
                onChange={(e) => patchStore(store.id, { store_name: e.target.value })}
                placeholder="e.g. Fabindia Inorbit Mall"
                className="mt-1 h-9"
              />
            </div>
            <div>
              <Label htmlFor={`location-${store.id}`} className={fieldLabel}>Location *</Label>
              <LocationCombobox
                keepAsked={!defaultValues}
                id={`location-${store.id}`}
                value={store.location}
                onChange={(v) => patchStore(store.id, { location: v })}
                className="mt-1 h-9"
              />
            </div>
            <div>
              <Label htmlFor={`storePo-${store.id}`} className={fieldLabel}>Store PO</Label>
              <Input
                id={`storePo-${store.id}`}
                value={store.po_number}
                onChange={(e) => patchStore(store.id, { po_number: e.target.value })}
                placeholder="Optional"
                title="Covers this store only"
                className="mt-1 h-9"
              />
            </div>
          </div>

          <h3 className={`mb-2 mt-4 ${sectionTitle}`}>
            Line items <span className="font-normal capitalize tracking-normal">({store.lines.length})</span>
          </h3>

          {lineItemsLocked && (
            <p className="mb-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-muted-foreground">
              Billing has started, so line items are locked.
            </p>
          )}
          {requestMode && !lineItemsLocked && (
            <p className="mb-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">New lines save at once.</span> Changing or removing a saved line goes to the admin for approval.
            </p>
          )}

          <div className="space-y-2">
            {store.lines.map((line, idx) => {
              const isReadOnlyItem = lineItemsLocked || !!line.fixed || (userRole === "CSM" && !!line.originalId && !requestMode);
              // Line remarks are asked for from Change Request on the order page, not here.
              const showLoss = !requestMode && !line.fixed && (!line.originalId || isAdmin);
              // Revised corrects a saved line, and only an admin does that. Extra / Less
              // belong to the whole order now; a line keeps one only if it already had it.
              const amountRemarks = ADJUSTMENT_REMARK_TYPES.filter(
                (r) => r.value === line.remarks || (r.value === "Revised" && isAdmin && !!line.originalId),
              );
              const lossLabel = isAdmin ? "Remark (optional)" : "Propose a remark (needs admin approval)";
              const lineTotal = getLineTotal(line);
              // Request mode: say on the line itself whether it saves now or waits for the admin.
              const lineState = !requestMode || lineItemsLocked
                ? null
                : !line.originalId
                  ? "new"
                  : savedLineChanged(line, savedItems.get(line.originalId))
                    ? "changed"
                    : null;

              return (
              <div
                key={line.id}
                data-line-id={line.id}
                className={`@container rounded-xl border p-2.5 transition-colors ${lineState === "new" ? "border-emerald-500/40 bg-emerald-500/[0.04]" : lineState === "changed" ? "border-amber-500/50 bg-amber-500/[0.06]" : "bg-background/60"}`}
              >
                <div className="flex gap-2">
                  <span className="hidden h-9 w-6 shrink-0 items-center justify-center text-xs tabular-nums text-muted-foreground sm:flex" aria-hidden>
                    {idx + 1}
                  </span>
                  <div className="min-w-0 flex-1 space-y-2">
                    {/* Line 1: what is being made, its PO and its remark. */}
                    <div className="flex flex-wrap items-center gap-2 @lg:flex-nowrap">
                      <div className={`min-w-0 flex-1 ${isReadOnlyItem ? "pointer-events-none opacity-50" : ""}`}>
                        <Label htmlFor={`media-${line.id}`} className="sr-only">Media, item {idx + 1}</Label>
                        <MediaCombobox
                          keepAsked={!defaultValues}
                          id={`media-${line.id}`}
                          value={line.media}
                          onChange={(val) => {
                            if (isTripItem(val)) return pickTrip(store, line);
                            // Take the card rate when the box is empty or still holds the old item's card rate.
                            const before = cardFor(line.media);
                            const card = cardFor(val);
                            const fill = card != null && (!line.rate || (before != null && numOf(line.rate) === before));
                            update(store.id, line.id, { media: val, ...(fill && { rate: String(card) }), ...recceRemark(line, val) });
                          }}
                          className="h-9"
                          disabled={isReadOnlyItem}
                        />
                      </div>
                      {line.redo && <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">{line.redo}</span>}
                      {requestMode && !line.originalId && line.remarks === "Recce" && (
                        <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300" title="Not billed once the admin approves">Recce order</span>
                      )}
                      {lineState && (
                        <span
                          title={lineState === "new" ? "Saves at once" : "Goes to the admin for approval"}
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${lineState === "new" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/15 text-amber-800 dark:text-amber-300"}`}
                        >
                          {lineState === "new" ? "New" : "Needs approval"}
                        </span>
                      )}
                      {linePo && (
                        // Open on locked lines too: a PO often arrives after the bill.
                        <Input
                          aria-label={`Line PO, item ${idx + 1}`}
                          title="PO for this line item only"
                          placeholder="Line PO"
                          autoComplete="off"
                          maxLength={50}
                          value={line.po_number}
                          onChange={(e) => update(store.id, line.id, { po_number: e.target.value })}
                          className="order-last h-9 w-full text-xs @lg:order-none @lg:w-28 @2xl:w-40"
                        />
                      )}
                      {showLoss && (
                        <Select value={line.remarks ?? "none"} onValueChange={(v) => update(store.id, line.id, { remarks: v === "none" ? null : v })}>
                          <SelectTrigger aria-label={lossLabel} title={lossLabel} className="h-9 w-24 shrink-0 text-xs @lg:w-32 @2xl:w-44">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="none">{NORMAL_REMARK_LABEL}</SelectItem>
                            <SelectGroup>
                              <SelectLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">Not billed</SelectLabel>
                              {LOSS_REMARK_TYPES.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                            </SelectGroup>
                            {amountRemarks.length > 0 && (
                              <SelectGroup>
                                <SelectLabel className="text-[10px] uppercase tracking-wider text-muted-foreground">Amount change</SelectLabel>
                                {amountRemarks.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                              </SelectGroup>
                            )}
                          </SelectContent>
                        </Select>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 shrink-0"
                        onClick={() => removeLine(store.id, line.id)}
                        // A saved line can't be deleted from here (the API only adds and updates
                        // lines), so removing it would look done and quietly come back. Mark it
                        // with a remark instead.
                        // In request mode the removal goes to the admin with the rest of the changes.
                        disabled={store.lines.length === 1 || isReadOnlyItem || (!!line.originalId && !requestMode)}
                        aria-label={`Remove item ${idx + 1}`}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>

                    {/* Line 2: size, quantity and rate, then what the line comes to. */}
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="grid min-w-0 flex-1 basis-44 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1.2fr)] gap-1.5 @lg:basis-64 @lg:gap-2">
                        <LineInput
                          className="px-1.5 @2xl:px-3"
                          aria-label="Width in inches"
                          title="Width in inches"
                          inputMode="decimal"
                          placeholder={isPiece(line) ? "W (opt.)" : "Width"}
                          value={line.width_inches}
                          onChange={(e) => update(store.id, line.id, { width_inches: sanitizeDecimal(e.target.value) })}
                          onBlur={() => update(store.id, line.id, { width_inches: normalizeDecimal(line.width_inches) })}
                          disabled={isReadOnlyItem}
                        />
                        <LineInput
                          className="px-1.5 @2xl:px-3"
                          aria-label="Height in inches"
                          title="Height in inches"
                          inputMode="decimal"
                          placeholder={isPiece(line) ? "H (opt.)" : "Height"}
                          value={line.height_inches}
                          onChange={(e) => update(store.id, line.id, { height_inches: sanitizeDecimal(e.target.value) })}
                          onBlur={() => update(store.id, line.id, { height_inches: normalizeDecimal(line.height_inches) })}
                          disabled={isReadOnlyItem}
                        />
                        <LineInput
                          className="px-1.5 @2xl:px-3"
                          aria-label="Quantity"
                          title="Quantity"
                          placeholder="Qty"
                          type="number"
                          min={1}
                          step={1}
                          value={line.qty || ""}
                          onChange={(e) => update(store.id, line.id, { qty: Number(e.target.value) })}
                          disabled={isReadOnlyItem}
                        />
                        <SumInput
                          className="h-9 px-1.5 tabular-nums @2xl:px-3"
                          aria-label="Rate in rupees"
                          title={`Rate in rupees per ${isPiece(line) ? "piece" : "sft"}. You can type a sum, such as 12*1.18`}
                          placeholder={isPiece(line) ? "₹ / piece" : "Rate ₹"}
                          value={line.rate}
                          onValue={(rate) => update(store.id, line.id, { rate })}
                          disabled={isReadOnlyItem}
                        />
                      </div>
                      {!isReadOnlyItem && !isPiece(line) && (line.customSft === undefined ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-9 shrink-0 px-2 text-xs"
                          title="Type the SFT and the width and height adjust to it"
                          onClick={() => update(store.id, line.id, { customSft: getSft(line) > 0 ? String(getSft(line)) : "", sizeBefore: { width: line.width_inches, height: line.height_inches } })}
                        >
                          Custom SFT
                        </Button>
                      ) : (
                        <div className="flex w-full shrink-0 items-center gap-1 @lg:w-auto">
                          <LineInput
                            autoFocus
                            onFocus={(e) => e.target.select()}
                            className="border-primary px-2 @lg:w-24"
                            aria-label={`Custom SFT for the whole line, item ${idx + 1}`}
                            title="SFT of the whole line, all pieces together. The width and height adjust to it."
                            inputMode="decimal"
                            placeholder="Total SFT"
                            value={line.customSft}
                            onChange={(e) => update(store.id, line.id, { customSft: sanitizeDecimal(e.target.value) })}
                            onBlur={() => update(store.id, line.id, { customSft: normalizeDecimal(line.customSft ?? "") })}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            aria-label={`Remove custom SFT, item ${idx + 1}`}
                            title="Remove the custom SFT and bring back the size typed before"
                            onClick={() => update(store.id, line.id, { customSft: undefined, width_inches: line.sizeBefore?.width ?? line.width_inches, height_inches: line.sizeBefore?.height ?? line.height_inches })}
                          >
                            <X className="h-4 w-4" />
                          </Button>
                        </div>
                      ))}
                      {(() => {
                        const card = cardFor(line.media);
                        if (card == null) return null;
                        const differs = line.rate !== "" && numOf(line.rate) !== card && !line.originalId;
                        if (!differs)
                          // On a phone there is no room beside the sizes; the rate box already holds the card rate.
                          return <span className="hidden shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground @lg:block">Rate card ₹{card}</span>;
                        // The typed rate is billed either way; the user says whether the card changes too.
                        return (
                          <Select value={line.updateCard ? "card" : "order"} onValueChange={(v) => update(store.id, line.id, { updateCard: v === "card" })}>
                            <SelectTrigger
                              aria-label={`Rate card for ${line.media}`}
                              title={`Rate card ₹${card}, ₹${numOf(line.rate)} typed`}
                              className="order-last h-9 w-full gap-1 border-amber-500/40 bg-amber-500/10 px-2 text-[11px] text-amber-800 @lg:order-none @lg:w-38 @2xl:w-44 dark:text-amber-300"
                            >
                              <span className="truncate">Card ₹{card} · {line.updateCard ? "update card" : "this order"}</span>
                            </SelectTrigger>
                            <SelectContent className="max-w-[min(22rem,calc(100vw-2rem))]">
                              <SelectItem value="order">This order only: the rate card stays at ₹{card}</SelectItem>
                              <SelectItem value="card">
                                {isAdmin
                                  ? `Update rate card to ₹${numOf(line.rate)} from today`
                                  : `Update rate card to ₹${numOf(line.rate)}; the admin approves it if it is below the allowed rate`}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        );
                      })()}
                      {showLoss && line.remarks === "LessAmount" && (
                        <Select value={line.lessMode} onValueChange={(v) => update(store.id, line.id, { lessMode: v as Line["lessMode"] })}>
                          <SelectTrigger aria-label="How the Less Amount is entered" className="h-8 w-28 shrink-0 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="discount">Discount</SelectItem>
                            <SelectItem value="newAmount">New amount</SelectItem>
                          </SelectContent>
                        </Select>
                      )}
                      {showLoss && isAmountRemark(line.remarks) && (
                        <LineInput
                          aria-label={line.remarks === "ExtraAmount" ? "Extra amount in rupees" : line.lessMode === "newAmount" ? "New line amount in rupees" : "Discount in rupees"}
                          title={line.remarks === "ExtraAmount" ? "Added to this line" : line.lessMode === "newAmount" ? "What the line should come to" : "Taken off this line"}
                          inputMode="decimal"
                          placeholder={line.remarks === "ExtraAmount" ? "extra" : line.lessMode === "newAmount" ? "new amt" : "discount"}
                          className="!h-8 w-28 text-xs"
                          value={line.adjustment_amount}
                          onChange={(e) => update(store.id, line.id, { adjustment_amount: sanitizeDecimal(e.target.value) })}
                          onBlur={() => update(store.id, line.id, { adjustment_amount: normalizeDecimal(line.adjustment_amount) })}
                        />
                      )}
                      <div className="ml-auto shrink-0 text-right text-xs leading-tight tabular-nums @lg:min-w-[5.5rem]">
                        <p className="text-[11px] text-muted-foreground">
                          {isPiece(line) ? `${line.qty || 0} pcs` : `${getSft(line).toFixed(2)} sft`}
                          {getLineBillable(line) !== lineTotal && <span className="ml-1.5 line-through">{inr(lineTotal)}</span>}
                        </p>
                        <p className="font-semibold">{inr(getLineBillable(line))}</p>
                      </div>
                    </div>
                  </div>
                </div>

                {line.remarks && (showLoss || reasonNeeded(line)) && (
                  <Textarea
                    className="mt-2 min-h-[60px] text-xs sm:ml-8 sm:w-[calc(100%-2rem)]"
                    placeholder={reasonNeeded(line) ? "Reason (required)" : "Reason (optional)"}
                    aria-label="Remark reason"
                    value={line.remarks_other_text ?? ""}
                    onChange={(e) => update(store.id, line.id, { remarks_other_text: e.target.value })}
                  />
                )}
                {showLoss && line.remarks && !isAdmin && (
                  <p className="mt-1 text-[10px] text-muted-foreground sm:pl-8">
                    {isAmountRemark(line.remarks)
                      ? "Sent to an admin, who sets the final figure. Billed at the plain amount until then."
                      : "Still billed until an admin confirms."}
                  </p>
                )}
                {showLoss && line.remarks && isAdmin && (
                  <p className="mt-1 text-[10px] text-muted-foreground sm:pl-8">
                    {isLossRemark(line.remarks)
                      ? line.originalId ? "Confirmed loss: not billed." : "Not billed."
                      : line.remarks === "Revised"
                        ? `Revised: was ${inr(line.original_amount ?? lineTotal)}, now ${inr(lineTotal)}.`
                        : `Billed at ${inr(getLineBillable(line))} (${line.remarks === "ExtraAmount" ? "+" : "−"}${inr(getAdjustment(line))}).`}
                    {line.originalId && !line.confirmed && " Saving confirms the CSM's request."}
                  </p>
                )}
              </div>
            );})}
          </div>

          <div className="mt-2 flex min-h-8 items-center justify-between gap-2">
            {!lineItemsLocked ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => addLine(store.id)} className="h-8 text-xs text-primary">
                <Plus className="mr-1 h-3.5 w-3.5" /> Add Line Item
              </Button>
            ) : (
              <span />
            )}
            {stores.length > 1 && (
              <span className="text-xs">
                <span className="text-muted-foreground">Store total </span>
                <span className="font-semibold tabular-nums">{inr(storeTotal(store))}</span>
              </span>
            )}
          </div>

          {!store.originalId && (
            <label className="mt-3 flex border-t pt-3 cursor-pointer items-start gap-2 text-sm">
              <Checkbox
                className="mt-0.5"
                checked={store.no_printing}
                onCheckedChange={(c) => patchStore(store.id, { no_printing: c === true })}
              />
              <span>
                Direct install, no printing
                <span className="block text-xs text-muted-foreground">
                  The lines are fitted as they are. A field team can be booked before production.
                </span>
              </span>
            </label>
          )}
        </motion.section>
        ))}

        {showTrip && (
          <section ref={tripRef} className="surface-panel p-3 sm:p-4" aria-label="Transportation">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className={sectionTitle}>Transportation</h2>
              {tripOptional && (
                <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label="Remove transportation" onClick={() => { setTripPicked(false); setTrip(EMPTY_TRANSPORT); }}>
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              )}
            </div>
            <TransportFields value={trip} onChange={setTrip} disabled={lineItemsLocked || (!!savedTrip && userRole === "CSM" && !requestMode)} />
            <p className="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs">
              {tripOptional ? TRANSPORT_PICKED_NOTE : savedTrip && farData && !stores.some(isFar) ? "No store is Out of Base City now. Save, then remove the transportation on the order page if it is not wanted." : TRANSPORT_NOTE}
            </p>
          </section>
        )}

        {!lineItemsLocked && (
          <Button
            type="button"
            variant="outline"
            onClick={addStoreBlock}
            className="h-10 w-full rounded-xl border-dashed text-sm"
          >
            <Plus className="mr-2 h-4 w-4" /> Add store
          </Button>
        )}
      </div>

      <motion.aside
        initial={false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
        className="lg:sticky lg:top-20 lg:h-fit"
      >
        <div className="surface-panel overflow-hidden">
          <div className="border-b bg-gradient-to-br from-primary/10 to-transparent p-4">
            <div className={sectionTitle}>{billable !== total ? "Billable" : "Total"}</div>
            <div className="mt-1 text-2xl font-bold tabular-nums">{inr(billable)}</div>
            <div className="text-xs text-muted-foreground">
              {allLines.length} item{allLines.length === 1 ? "" : "s"} · {stores.length} store{stores.length === 1 ? "" : "s"} · {totalSft.toFixed(2)} sft
            </div>
            {lossCount > 0 && (
              <div className="mt-1 text-xs text-amber-600 dark:text-amber-500">
                {isAdmin ? "Loss" : "Proposed loss"}: {inr(lossTotal)} · {lossCount} item{lossCount === 1 ? "" : "s"}
              </div>
            )}
            {Math.abs(adjustmentNet) >= 0.005 && (
              <div className="mt-1 text-xs text-muted-foreground">
                Amount changes: {adjustmentNet > 0 ? "+" : "−"}{inr(Math.abs(adjustmentNet))}
              </div>
            )}
          </div>
          {requestSummary && (requestSummary.newLines > 0 || requestSummary.needsApproval > 0) && (
            <div className="space-y-2 border-b p-4 text-xs">
              {requestSummary.newLines > 0 && (
                <div className="flex items-start gap-2">
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-emerald-500" aria-hidden />
                  <span>
                    <span className="font-medium">Saves at once:</span>{" "}
                    {requestSummary.newLines} new line{requestSummary.newLines === 1 ? "" : "s"}
                    {requestSummary.newStores > 0 && ` in ${requestSummary.newStores} new store${requestSummary.newStores === 1 ? "" : "s"}`}
                  </span>
                </div>
              )}
              {requestSummary.needsApproval > 0 && (
                <div className="flex items-start gap-2">
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-amber-500" aria-hidden />
                  <span>
                    <span className="font-medium">Needs approval:</span>{" "}
                    {[
                      requestSummary.changedLines && `${requestSummary.changedLines} changed line${requestSummary.changedLines === 1 ? "" : "s"}`,
                      requestSummary.removedLines && `${requestSummary.removedLines} removed line${requestSummary.removedLines === 1 ? "" : "s"}`,
                      requestSummary.storeEdits && `${requestSummary.storeEdits} store rename${requestSummary.storeEdits === 1 ? "" : "s"}`,
                      requestSummary.clientChanged && "client",
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </div>
              )}
            </div>
          )}
          <div className="p-4">
            <Button type="submit" size="lg" className="w-full rounded-xl" disabled={isSubmitting || onHold || wrongRows > 0} title={wrongRows > 0 ? "Correct the rows in the red Fix this block first." : onHold ? "This client is on hold. Request an exception first." : undefined}>
              <Send className="mr-2 h-4 w-4" />{" "}
              {wrongRows > 0 ? `Fix ${wrongRows} row${wrongRows === 1 ? "" : "s"} first` : isSubmitting ? "Submitting…" : requestMode ? (requestSummary?.needsApproval ? "Save / Send for approval" : "Save Changes") : defaultValues ? "Save Changes" : "Submit Order"}
            </Button>
          </div>
        </div>
      </motion.aside>
      {/* Asked only when the form already has typed content, so an import never
          silently discards someone's work. */}
      <AlertDialog open={pendingImport !== null} onOpenChange={(o) => {
        if (o) return;
        // Cancelled: the file is not wanted, nor are its wrong rows.
        if (!importDecided.current) dropSheet();
        setPendingImport(null);
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Import {pendingImport?.stores.length ?? 0} store
              {(pendingImport?.stores.length ?? 0) === 1 ? "" : "s"} from this file?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The form already has {stores.length} store{stores.length === 1 ? "" : "s"} with{" "}
              {allLines.filter(lineHasContent).length} line item
              {allLines.filter(lineHasContent).length === 1 ? "" : "s"}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-col gap-2 sm:flex-row">
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <Button type="button" variant="outline" onClick={applyAppend}>
              Add as new stores
            </Button>
            <AlertDialogAction onClick={applyReplace}>Replace everything</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}
