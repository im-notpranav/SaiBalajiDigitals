import { writeBook } from "./title-book";
import { nameCashCustomers } from "./cash-customer";
import { shortNames } from "./client-short-names";
import * as xlsx from "xlsx";
import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { lineMoney } from "./line-money";
import { redoUnbilled } from "./redo";
import { REDO_LABEL } from "./order-redo";
import { itemAdjustment, itemBillable } from "./order-totals";
import { outwardMessage } from "./outward";
import { emptyLookup, missingFrom, spellerOf, type MasterLookup, type MasterName, type RejectedRow } from "./lookups";

/**
 * The company's order spreadsheet, used for uploads, the downloadable template and exports.
 *
 * On upload, S.No, Order No, Total SFT and Amount are ignored: the number comes from the
 * sequence, and SFT and Amount are worked out here. One order per client. A row naming a
 * client, location or media that is not in the Master Library is left out (Q24), and the
 * rest of the file still goes in.
 */
export const ORDER_TEMPLATE_HEADER = [
  "S.No", "Date", "Client Name", "Location", "Store Name", "Order No", "Media",
  "Size (W) Inches", "Size (H) Inches", "Qty", "Total SFT", "Rate", "Amount",
];

/**
 * The export adds the line remark after the template's columns, so a re-import (which reads
 * columns by heading) still works.
 */
export const ORDER_EXPORT_HEADER = [...ORDER_TEMPLATE_HEADER, "Remark", "Reason", "Adjustment", "Billed Amount"];

const EXPORT_REMARK_LABELS: Record<string, string> = {
  Reprint: "Reprint", Sample: "Sample", UnderWarranty: "Under Warranty", FreeOfCost: "Free of Cost", Recce: "Recce order",
  Other: "Other", Revised: "Revised", ExtraAmount: "Extra Amount", LessAmount: "Less Amount",
};

/**
 * Line remarks a sheet may carry (D20): the losses, Recce and Other. Revised, Extra Amount and
 * Less Amount need the admin's figures, so a sheet cannot set them; an export that carries them
 * still imports, without the remark.
 */
const UPLOAD_REMARKS: Record<string, string> = {
  reprint: "Reprint", sample: "Sample", "under warranty": "UnderWarranty", underwarranty: "UnderWarranty",
  "free of cost": "FreeOfCost", freeofcost: "FreeOfCost", recce: "Recce", "recce order": "Recce", recceorder: "Recce", other: "Other",
};
const UPLOAD_REMARK_LABELS = ["Reprint", "Sample", "Under Warranty", "Free of Cost", "Recce order", "Other"];
const EXPORT_ONLY_REMARKS = new Set(["revised", "extra amount", "extraamount", "less amount", "lessamount"]);

const MAX_ROWS = 1000;
const MAX_STORES = 250;
const BLANK_TEMPLATE_ROWS = 200;

/** Lower-case headings each column may go by. The company's file writes " Amount " with spaces. */
const COLUMNS: Record<string, string[]> = {
  date: ["date", "order date"],
  client: ["client name", "client"],
  location: ["location"],
  store: ["store name", "store"],
  media: ["media"],
  width: ["size (w) inches", "size (w) in", "width"],
  height: ["size (h) inches", "size (h) in", "height"],
  qty: ["qty", "quantity"],
  rate: ["rate", "rate (per sq.ft.)"],
};

/** Columns a sheet may leave out: older sheets have no remark. */
const OPTIONAL_COLUMNS: Record<string, string[]> = {
  remark: ["remark", "remarks", "line remark"],
  reason: ["reason", "remark reason"],
  km: ["transport km", "transportation km", "up and down km", "kilometres"],
  km_rate: ["transport rate", "transportation rate", "rate per km"],
};

/** Transportation, for orders with a store Out of Base City (owner, 2026-12-29): two more columns, once per client. */
const TRANSPORT_HEADER = ["Transport Km", "Transport Rate"];
const TRANSPORT_MISSING = "This store is Out of Base City. Enter the up and down kilometres (Transport Km) and the rate per km (Transport Rate) once for this client.";
/** A line item whose name is a recce makes the line a Recce order by itself (owner, 2026-12-29). */
export const isRecceItem = (media: string) => /\brec(c|k)[eiy]\b/i.test(media);


export interface TemplateItem {
  media: string;
  width_inches: number;
  height_inches: number;
  qty: number;
  rate: number;
  total_sft: number;
  amount: number;
  /** Charged by the piece: Qty x Rate, the size optional. */
  per_piece?: boolean;
  /** A line remark from the sheet's Remark column (D20), as stored: Reprint, Recce, Other ... */
  remarks?: string;
  /** The Reason column, kept for Other. */
  remarks_other_text?: string | null;
}
export interface TemplateStore {
  store_name: string;
  location: string;
  items: TemplateItem[];
}
export interface TemplateOrder {
  client_name: string;
  /** The first date on the client's rows, as YYYY-MM-DD. */
  date: string;
  /** Later rows of the client carry a different date, which the order does not keep. */
  has_other_dates: boolean;
  first_row: number;
  stores: TemplateStore[];
  /** The client's kilometres and rate, when its rows give them. */
  transport?: { km: number; rate: number };
}
export interface TemplateError {
  row: number;
  message: string;
  /** The wrong cell's column, counted from 0. */
  col?: number;
  /** The row's client as typed; empty when the row names none. */
  client?: string;
}

const iso = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};

/**
 * A date cell as YYYY-MM-DD. Real date cells are read as the serial Excel stores, which has no
 * time zone: the file's dates are midnight in India, and turning them into a JS Date first would
 * move them a day back on a UTC server. Typed dates are read day first.
 */
export function dayOf(raw: unknown): string | null {
  if (typeof raw === "number") {
    const parts = xlsx.SSF.parse_date_code(raw);
    return parts ? iso(parts.y, parts.m, parts.d) : null;
  }
  const text = String(raw).trim();
  const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (ymd) return iso(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
  const dmy = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2}|\d{4})$/.exec(text);
  if (dmy) {
    const year = dmy[3]!.length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
    return iso(year, Number(dmy[2]), Number(dmy[1]));
  }
  return null;
}

const number = (raw: unknown) => Number(String(raw).replace(/,/g, "").trim());
const todayPlusOne = () => new Date(Date.now() + 5.5 * 3600_000 + 86_400_000).toISOString().slice(0, 10);

/**
 * Reads the first sheet, or says plainly what is wrong with the file. Every row is checked.
 *
 * With `masters`, a row that is otherwise fine but names a client, location or media the
 * lookup does not hold goes to `rejected` instead of an order, and the rows kept carry the
 * masters' spelling. Problems are reported first, so a rejected row imports cleanly once the
 * admin adds its names.
 */
/** An order that names something not in the Master Library yet, with those names. */
export type HeldOrder = TemplateOrder & { missing: MasterName[] };

export function parseOrderTemplate(
  file: Buffer,
  masters?: MasterLookup,
  /** A CSM's sheet: every remark needs its Reason, which the admin reads to approve (2026-12-23). */
  reasons = false,
  /** Whether a line item is charged by the piece, so its size may be left empty. */
  byPiece: (name: string) => boolean = () => false,
  /** Which locations are Out of Base City, and what the transportation line item is called. */
  trips: { isFar: (location: string) => boolean; name: string } = { isFar: () => false, name: "Transportation" },
  /** The line items this person may not put on an order, as they are given out from stock. */
  isOutward: (name: string) => boolean = () => false,
): { orders: TemplateOrder[]; held: HeldOrder[]; errors: TemplateError[]; rejected: RejectedRow[]; fileError?: string; header_row?: number; cols?: Record<string, number> } {
  let rows: unknown[][];
  let firstRowNumber = 1;
  try {
    // Capped like the Master Library import: a small file can declare a huge range, and
    // reading all of it would starve the single API process. 10,000 rows is far past any
    // real bulk order sheet; the declared width is cut to the template's columns plus spare.
    const wb = xlsx.read(file, { type: "buffer", sheetRows: 10_000, cellFormula: false, cellHTML: false, cellStyles: false });
    const sheet = wb.Sheets[wb.SheetNames[0]!]!;
    if (sheet["!ref"]) {
      const range = xlsx.utils.decode_range(sheet["!ref"]);
      if (range.e.c - range.s.c > 39) {
        range.e.c = range.s.c + 39;
        sheet["!ref"] = xlsx.utils.encode_range(range);
      }
      firstRowNumber = range.s.r + 1;
    }
    rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: "", blankrows: true });
  } catch {
    return { orders: [], held: [], errors: [], rejected: [], fileError: "Could not read the file. Make sure it is a valid Excel file." };
  }

  // The company's sheet starts with its headings, but a title row above them is harmless.
  const headerIndex = Math.max(0, rows.findIndex((r) => r.some((h) => String(h).trim().toLowerCase() === "client name")));
  const headings = (rows[headerIndex] ?? []).map((h) => String(h).trim().toLowerCase());
  const at: Record<string, number> = {};
  const missing: string[] = [];
  for (const [key, names] of Object.entries(COLUMNS)) {
    const i = headings.findIndex((h) => names.includes(h));
    if (i === -1) missing.push(names[0]!);
    at[key] = i;
  }
  if (missing.length) {
    return { orders: [], held: [], errors: [], rejected: [], fileError: `This is not the order template: it has no ${missing.join(", ")} column. Download the template and use that.` };
  }
  for (const [key, names] of Object.entries(OPTIONAL_COLUMNS)) at[key] = headings.findIndex((h) => names.includes(h));

  const errors: TemplateError[] = [];
  const rejected: RejectedRow[] = [];
  const spell = masters ? spellerOf(masters) : (_kind: unknown, name: string) => name;
  const clients = new Map<string, TemplateOrder>();
  const storesOf = new Map<TemplateOrder, Map<string, TemplateStore>>();
  /** The last Location per client and store name: a blank one means the same place as before. */
  const lastLocation = new Map<string, string>();
  const lastDate = new Map<string, string>();
  const maxDate = todayPlusOne();
  /** Clients with a name not in the Master Library: their whole order waits (owner, 2026-12-22). */
  const gaps = new Map<string, MasterName[]>();
  /** Each client's transportation, and its first row Out of Base City. */
  const transport = new Map<string, { km: number; rate: number }>();
  const far = new Map<string, number>();
  const wrongTrip = new Set<string>();

  const data = rows.slice(headerIndex + 1);
  // Formula rows the sheet has prepared but nobody has filled in are not data.
  const filled = (r: unknown[]) =>
    ["date", "client", "location", "store", "media"].some((k) => String(r[at[k]!] ?? "").trim() !== "");
  const dataCount = data.filter(filled).length;
  if (dataCount === 0) return { orders: [], held: [], errors: [], rejected: [], fileError: "The sheet has no order rows." };
  if (dataCount > MAX_ROWS) return { orders: [], held: [], errors: [], rejected: [], fileError: `This file has ${dataCount} rows. The most it can take is ${MAX_ROWS}, so split it.` };

  data.forEach((r, idx) => {
    if (!filled(r)) return;
    const rowNo = firstRowNumber + headerIndex + idx + 1;
    const fail = (message: string, k?: string) => void errors.push({ row: rowNo, message, client: String(r[at.client!] ?? "").trim(), ...(k && at[k]! >= 0 ? { col: at[k] } : {}) });
    const text = (k: string) => String(r[at[k]!] ?? "").trim();

    const client = text("client");
    if (!client) return fail("Missing Client Name.", "client");
    const clientKey = client.toLowerCase();

    const rawDate = r[at.date!];
    const typedDate = String(rawDate ?? "").trim() === "" ? null : dayOf(rawDate);
    if (String(rawDate ?? "").trim() !== "" && !typedDate) return fail("The Date cannot be read. Use a date like 01/04/2026.", "date");
    if (typedDate && typedDate > maxDate) return fail("The Date cannot be in the future.", "date");
    const date = typedDate ?? lastDate.get(clientKey);
    if (!date) return fail(`Missing Date for ${client}.`, "date");
    lastDate.set(clientKey, date);

    const storeName = text("store");
    if (!storeName) return fail("Missing Store Name.", "store");
    const nameKey = `${clientKey}\u0000${storeName.toLowerCase()}`;
    const location = text("location") || lastLocation.get(nameKey) || "";
    if (!location) return fail(`Missing Location for ${storeName}.`, "location");
    lastLocation.set(nameKey, location);

    const place = spell("LOCATION", location);
    if (trips.isFar(place) && !far.has(clientKey)) far.set(clientKey, rowNo);
    /** One transportation per client: a second one must say the same. */
    const trip = (km: number, kmRate: number, kmCol: string, rateCol: string) => {
      const was = transport.get(clientKey);
      const bad = !(km > 0) || !(kmRate > 0);
      if (!(km > 0)) fail("The transportation kilometres must be a number above 0.", kmCol);
      if (!(kmRate > 0)) fail("The transportation rate must be a number above 0.", rateCol);
      if (!bad && was && (was.km !== km || was.rate !== kmRate)) fail(`${client} already has its transportation. An order has one transportation line for all its stores.`, kmCol);
      else if (!bad) transport.set(clientKey, { km, rate: kmRate });
      if (bad) wrongTrip.add(clientKey);
      return !bad;
    };
    const typed = (k: string) => at[k]! >= 0 && text(k) !== "";
    if ((typed("km") || typed("km_rate")) && !trip(number(typed("km") ? r[at.km!] : ""), number(typed("km_rate") ? r[at.km_rate!] : ""), "km", "km_rate")) return;

    const media = text("media");
    // A row for the transportation itself, as an export writes it: Qty holds the kilometres.
    if (media && media.toLowerCase() === trips.name.trim().toLowerCase()) return void trip(number(r[at.qty!]), number(r[at.rate!]), "qty", "rate");
    const [w, h, q, rate] = [number(r[at.width!]), number(r[at.height!]), number(r[at.qty!]), number(r[at.rate!])] as [number, number, number, number];
    // Every wrong cell of the row is named at once, so it is corrected in one go.
    const before = errors.length;
    if (!media) fail("Missing Media.", "media");
    const spelled = spell("MEDIA", media);
    if (media && isOutward(spelled)) fail(outwardMessage([spelled]), "media");
    const per_piece = byPiece(spelled);
    // An item charged by the piece may leave both sizes empty.
    const blank = (k: string) => String(r[at[k]!] ?? "").trim() === "" || number(r[at[k]!]) === 0;
    const noSize = per_piece && blank("width") && blank("height");
    if (!noSize && !(w > 0)) fail("Size (W) must be a number above 0.", "width");
    if (!noSize && !(h > 0)) fail("Size (H) must be a number above 0.", "height");
    if (!(q > 0) || !Number.isInteger(q)) fail("Qty must be a whole number above 0.", "qty");
    if (!(rate > 0)) fail("Rate must be a number above 0.", "rate");
    if (errors.length > before) return;

    // The optional Remark column (D20). Other needs its Reason; a CSM's remark always does.
    let remark: { remarks: string; remarks_other_text: string | null } | null = null;
    const rawRemark = at.remark! >= 0 ? text("remark") : "";
    if (rawRemark) {
      const said = rawRemark.toLowerCase().replace(/\s+/g, " ");
      const key = UPLOAD_REMARKS[said];
      if (key) {
        const reason = at.reason! >= 0 ? text("reason").slice(0, 500) : "";
        if ((key === "Other" || reasons) && reason.length < (reasons ? 3 : 1)) return fail(`Write the Reason for the "${rawRemark}" remark.`, "reason");
        remark = { remarks: key, remarks_other_text: reason || null };
      } else if (!EXPORT_ONLY_REMARKS.has(said)) {
        return fail(`Remark "${rawRemark}" is not one we know. Use ${UPLOAD_REMARK_LABELS.join(", ")}, or leave it empty.`, "remark");
      }
    }
    if (!remark && isRecceItem(spelled)) remark = { remarks: "Recce", remarks_other_text: (at.reason! >= 0 && text("reason").slice(0, 500)) || "Recce line item" };

    if (masters) {
      const unknown = missingFrom(masters, [
        { kind: "CLIENT", name: client },
        { kind: "LOCATION", name: location },
        { kind: "MEDIA", name: media },
      ]);
      if (unknown.length) {
        rejected.push({ row: rowNo, missing: unknown });
        gaps.set(clientKey, [...(gaps.get(clientKey) ?? []), ...unknown]);
      }
    }

    let order = clients.get(clientKey);
    if (!order) {
      order = { client_name: spell("CLIENT", client), date, has_other_dates: false, first_row: rowNo, stores: [] };
      clients.set(clientKey, order);
      storesOf.set(order, new Map());
    }
    if (date !== order.date) order.has_other_dates = true;

    const stores = storesOf.get(order)!;
    const storeKey = `${storeName.toLowerCase()}\u0000${place.toLowerCase()}`;
    let store = stores.get(storeKey);
    if (!store) {
      store = { store_name: storeName, location: place, items: [] };
      stores.set(storeKey, store);
      order.stores.push(store);
    }
    const [width, height] = noSize ? [0, 0] : [w, h];
    store.items.push({ media: spelled, width_inches: width, height_inches: height, qty: q, rate, ...lineMoney({ width, height, qty: q, rate, per_piece }), ...(per_piece ? { per_piece } : {}), ...(remark ?? {}) });
  });

  const all = [...clients.entries()];
  for (const [key, o] of all) {
    const own = transport.get(key);
    if (own) o.transport = own;
    else if (far.has(key) && !wrongTrip.has(key)) errors.push({ row: far.get(key)!, client: o.client_name, message: TRANSPORT_MISSING, ...(at.km! >= 0 ? { col: at.km } : {}) });
  }
  for (const [, o] of all) {
    if (o.stores.length > MAX_STORES) {
      errors.push({ row: o.first_row, client: o.client_name, message: `${o.client_name} has ${o.stores.length} stores. An order can hold at most ${MAX_STORES}.` });
    }
  }
  return {
    orders: all.filter(([key]) => !gaps.has(key)).map(([, o]) => o),
    held: all.filter(([key]) => gaps.has(key)).map(([key, o]) => ({ ...o, missing: missingFrom(emptyLookup(), gaps.get(key)!) })),
    errors: errors.sort((a, b) => a.row - b.row),
    rejected,
    header_row: firstRowNumber + headerIndex,
    cols: at,
  };
}

/** The pick-lists the downloaded template carries (D20). Built at each download, so new names appear. */
export interface TemplateLists {
  /** For a CSM: their own clients, the ones they back up, and the open ones. For the admin: all. */
  clients: string[];
  locations: string[];
  media: string[];
  /** The line items charged by the piece: their Amount is Qty x Rate. */
  per_piece?: string[];
}

const TEMPLATE_HEADER = [...ORDER_TEMPLATE_HEADER, "Remark", "Reason", ...TRANSPORT_HEADER];

const xmlText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface ListCheck {
  /** Cells the drop-down covers, e.g. C2:C1001. */
  sqref: string;
  /** The list, e.g. Lists!$A$2:$A$40. */
  source: string;
  what: string;
  /** Said when the typed name is not in the list; without it, the Master Library message. */
  error?: string;
}

/**
 * SheetJS cannot write data validation, so the drop-downs are added to the saved sheet's XML.
 * Each is a list with the "warning" style: Excel suggests names as one types, and a name not in
 * the list asks "continue?" instead of refusing it (D20: warn, still allow).
 */
export function withListChecks(book: Buffer, sheetPath: string, checks: ListCheck[], keeps = "the order"): Buffer {
  if (!checks.length) return book;
  const zip = xlsx.CFB.read(book, { type: "buffer" });
  const at = zip.FullPaths.findIndex((p: string) => p.endsWith(`/${sheetPath}`));
  const entry = at >= 0 ? zip.FileIndex[at] : undefined;
  if (!entry?.content) return book;
  const xml = Buffer.from(entry.content as Uint8Array).toString("utf8");
  const rules = checks
    .map(
      (c) =>
        `<dataValidation type="list" errorStyle="warning" allowBlank="1" showInputMessage="1" showErrorMessage="1"` +
        ` errorTitle="${xmlText(`Not in the ${c.what} list`)}"` +
        ` error="${xmlText(c.error ?? `This ${c.what} is not in the Master Library. Keep it only if it is right: the upload keeps ${keeps} as a draft until the admin adds it.`)}"` +
        ` sqref="${c.sqref}"><formula1>${c.source}</formula1></dataValidation>`,
    )
    .join("");
  const block = `<dataValidations count="${checks.length}">${rules}</dataValidations>`;
  // The schema fixes where the block goes: after the cells and before these, whichever comes first.
  const after = ["<hyperlinks", "<printOptions", "<pageMargins", "<pageSetup", "<headerFooter", "<rowBreaks", "<colBreaks", "<ignoredErrors", "<drawing", "<legacyDrawing", "<tableParts", "<extLst", "</worksheet>"];
  const cut = Math.min(...after.map((t) => xml.indexOf(t)).filter((i) => i >= 0));
  entry.content = Buffer.from(xml.slice(0, cut) + block + xml.slice(cut), "utf8");
  return Buffer.from(xlsx.CFB.write(zip, { fileType: "zip", type: "buffer" }) as Uint8Array);
}

/**
 * The blank template: the headings, with S.No, Total SFT and Amount working as the sheet is typed
 * in. With `lists`, Client Name, Location, Media and Remark get drop-downs from a hidden Lists sheet.
 */
export function buildOrderTemplate(lists?: TemplateLists): Buffer {
  const pieces = lists?.per_piece ?? [];
  const sheet = xlsx.utils.aoa_to_sheet([TEMPLATE_HEADER]);
  for (let r = 2; r <= BLANK_TEMPLATE_ROWS + 1; r++) {
    sheet[`A${r}`] = { t: "str", v: "", f: `IF(B${r}="","",ROW()-1)` };
    sheet[`K${r}`] = { t: "str", v: "", f: `IF(B${r}="","",H${r}*I${r}*J${r}/144)` };
    // Column E of the hidden Lists sheet holds the items charged by the piece.
    const units = pieces.length ? `IF(COUNTIF(Lists!$E$2:$E$${pieces.length + 1},G${r})>0,J${r},K${r})` : `K${r}`;
    sheet[`M${r}`] = { t: "str", v: "", f: `IF(B${r}="","",${units}*L${r})` };
  }
  sheet["!ref"] = `A1:Q${BLANK_TEMPLATE_ROWS + 1}`;
  sheet["!cols"] = TEMPLATE_HEADER.map((h) => ({ wch: Math.max(10, h.length + 3) }));

  const guide = xlsx.utils.aoa_to_sheet([
    ["How this sheet is read"],
    [],
    ["One row is one item. Fill in Date, Client Name, Location, Store Name, Media, Size (W), Size (H), Qty and Rate."],
    ["Leave S.No, Order No, Total SFT and Amount. The system ignores them, gives the order number, and works out SFT and Amount."],
    ["Total SFT = Width x Height x Qty / 144. Amount = Total SFT x Rate."],
    ["An item charged by the piece, such as an adaptor or a standee: Amount = Qty x Rate, and both sizes may be left empty."],
    ["Each Client Name becomes one order. The first date on that client's rows is the order date."],
    ["Client Name, Location and Media have drop-down lists: start typing and Excel suggests the names in the Master Library."],
    ["A name not in the list shows a warning, and you may keep it. The upload then keeps that client's whole order as a draft until the admin approves the name."],
    ["Remark is optional: Reprint, Sample, Under Warranty, Free of Cost, Recce order or Other. Write the Reason beside it: a CSM's remark goes to the admin, who decides from the reason."],
    ["When a store is Out of Base City, enter Transport Km (up and down, for all such stores) and Transport Rate (per km) on one row of that client. Amount = km x rate, one transportation line per order."],
    ["Rows with the same Store Name and Location are one store."],
    [`Limits: ${MAX_ROWS} rows per file, ${MAX_STORES} stores per order.`],
    ["You will see every order on a review screen before anything is saved."],
  ]);
  guide["!cols"] = [{ wch: 110 }];

  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, sheet, "Orders");
  xlsx.utils.book_append_sheet(wb, guide, "How to fill");

  const columns: { title: string; names: string[]; cell: string; what: string }[] = lists
    ? [
        { title: "Clients", names: lists.clients, cell: "C", what: "client" },
        { title: "Locations", names: lists.locations, cell: "D", what: "location" },
        { title: "Media", names: lists.media, cell: "G", what: "media" },
        { title: "Remarks", names: UPLOAD_REMARK_LABELS, cell: "N", what: "remark" },
      ]
    : [];
  const checks: ListCheck[] = [];
  if (columns.length) {
    const longest = Math.max(...columns.map((c) => c.names.length));
    const grid: string[][] = [[...columns.map((c) => c.title), "Per piece"]];
    for (let i = 0; i < Math.max(longest, pieces.length); i++) grid.push([...columns.map((c) => c.names[i] ?? ""), pieces[i] ?? ""]);
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(grid), "Lists");
    // Hidden, so nobody types orders into it; the drop-downs still read it.
    wb.Workbook = { Sheets: [{ Hidden: 0 }, { Hidden: 0 }, { Hidden: 1 }] };
    columns.forEach((c, i) => {
      if (!c.names.length) return;
      const col = String.fromCharCode(65 + i);
      checks.push({ sqref: `${c.cell}2:${c.cell}${MAX_ROWS + 1}`, source: `Lists!$${col}$2:$${col}$${c.names.length + 1}`, what: c.what });
    });
  }
  return withListChecks(writeBook(wb), "xl/worksheets/sheet1.xml", checks);
}

/** An export of the matching orders, in the template's columns and nothing else. */
export async function buildOrdersExport(where: Prisma.OrderWhereInput, operational = false, year?: number, filters: Record<string, unknown> = {}, tagged = false) {
  const orders = await prisma.order.findMany({
    where,
    select: {
      id: true,
      order_no: true,
      client_name: true,
      date: true,
      cancelled_at: true,
      cancel_reason: true,
      branch: { select: { name: true } },
      items: {
        select: {
          media: true,
          width_inches: true,
          height_inches: true,
          qty: true,
          total_sft: true,
          rate: true,
          amount: true,
          remarks: true,
          remarks_other_text: true,
          remarks_confirmed: true,
          adjustment_amount: true,
          original_amount: true,
          redo_kind: true,
          redo_state: true,
          orderStore: { select: { store_name: true, location: true } },
        },
        orderBy: [{ orderStore: { s_no: "asc" } }, { s_no: "asc" }],
      },
    },
    orderBy: { order_no: "asc" },

  });

  await nameCashCustomers(orders, (o) => o, (o) => o.items.map((i) => i.orderStore));
  const short = await shortNames();
  let serial = 0;
  const rows = orders.flatMap((order) =>
    order.items.length === 0 ? [{ "S.No": ++serial, "Order No": order.order_no, "Branch": order.branch?.name, "Client Name": short(order.client_name), "Date": order.date.toLocaleDateString("en-IN", {timeZone:"Asia/Kolkata"}), ...(order.cancelled_at ? { "Remark": "Order cancelled", "Reason": order.cancel_reason } : {}) }] : order.items.map((item) => ({
      "S.No": ++serial,
      "Date": order.date.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }),
      "Client Name": short(order.client_name),
      "Location": item.orderStore?.location ?? "",
      "Store Name": item.orderStore?.store_name ?? "",
      "Order No": order.order_no,
      "Media": item.media,
      "Size (W) Inches": Number(item.width_inches),
      "Size (H) Inches": Number(item.height_inches),
      "Qty": Number(item.qty),
      "Total SFT": Number(item.total_sft),
      "Rate": Number(item.rate),
      "Amount": order.cancelled_at ? 0 : Number(item.amount),
      // A line made again says so while it waits, and when it was turned down: it bills nothing.
      // A CSM's unconfirmed proposal is marked, and is billed at the plain amount.
      "Remark": order.cancelled_at
        ? "Order cancelled"
        : redoUnbilled(item)
        ? `${REDO_LABEL[item.redo_kind!]} (${item.redo_state === "PENDING" ? "waiting for approval" : "rejected, wasted"})`
        : item.remarks
        ? `${EXPORT_REMARK_LABELS[item.remarks] ?? item.remarks}${item.remarks_confirmed ? "" : " (proposed)"}`
        : "",
      "Reason": (order.cancelled_at ? order.cancel_reason : item.remarks_other_text) ?? "",
      "Adjustment": itemAdjustment(item) || "",
      "Billed Amount": order.cancelled_at ? 0 : itemBillable(item),
      "Branch": order.branch?.name,
    })),
  );

  const header = operational ? ORDER_EXPORT_HEADER.slice(0,11) : [...ORDER_EXPORT_HEADER];
  // Last, so the columns an upload reads stay where they were.
  if (tagged) header.push("Branch");
  const ws = xlsx.utils.aoa_to_sheet([header, ...rows.map(row => header.map(key => (row as Record<string,unknown>)[key] ?? ""))]);
  ws["!cols"] = header.map((h) => ({ wch: Math.max(10, h.length + 3) }));
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, "Orders");
  xlsx.utils.book_append_sheet(wb,xlsx.utils.aoa_to_sheet([
    ["FY starting", year ?? "All"], ["Matching orders",orders.length],
    ...["section","status","q","order_no","client","store","creator","from","to","waiting"].filter(k=>filters[k]).map(k=>[k,String(filters[k])])
  ]),"Selection");
  const buffer: Buffer = writeBook(wb);
  return { buffer, orderCount: orders.length, itemCount: orders.reduce((n,o)=>n+o.items.length,0) };
}
