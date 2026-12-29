/**
 * Parses the New Order line-item spreadsheet into stores.
 *
 * One row is one line item; rows sharing a Store Name *and* Location become one store.
 * A chain puts the same name in several places, so the name alone does not identify a
 * store — "MG Road, Bengaluru" and "MG Road, Pune" are two stores, not a contradiction.
 *
 * Pure functions — no React, no form types. It takes the sheet's rows of cells, from Excel's row
 * 1, and hands back stores plus the wrong rows, each with the cell to correct.
 */
import type { Cell } from "./sheet-grid";

export interface ParsedItem {
  /** Excel's number of its row. */
  row: number;
  media: string;
  /** Text, not a number: the form's Line fields are strings so partial decimals survive. */
  width_inches: string;
  height_inches: string;
  qty: number;
  rate: string;
}

export interface ParsedStore {
  store_name: string;
  location: string;
  po_number: string;
  items: ParsedItem[];
}

export interface SheetParseResult {
  stores: ParsedStore[];
  errors: { row: number; message: string; col?: number }[];
  /** The row the headings are on. */
  headerRow: number;
  /** The whole file cannot be taken. */
  fileError?: string;
  /** False when the sheet has no Store Name column — an old five-column file. */
  hadStoreColumn: boolean;
  /** Each different Client Name on the sheet, in the first spelling seen. */
  clients: string[];
  /** The sheet's up and down kilometres and their rate, when it has both. */
  transport?: { km: string; rate: string };
}

const MAX_ROWS = 1000;
const MAX_STORES = 250;

/** Tolerant column headers. Kept in step with import.controller.ts where they overlap. */
const H: Record<string, string[]> = {
  client: ["Client Name", "Client"],
  store: ["Store Name", "Store"],
  location: ["Location"],
  storePo: ["Store PO Number", "Store PO"],
  media: ["Media", "media", "MEDIA"],
  width: ["Size (W) Inches", "Size (W) in", "Width", "Width (in)", "W", "width_inches", "width"],
  height: ["Size (H) Inches", "Size (H) in", "Height", "Height (in)", "H", "height_inches", "height"],
  qty: ["Qty", "Quantity", "qty", "QTY"],
  km: ["Transport Km", "Transportation Km"],
  kmRate: ["Transport Rate", "Transportation Rate"],
  rate: ["Rate", "Rate (per Sq.Ft.)", "rate", "RATE"],
};

/** Where a row keeps its Excel number, apart from its headings. */
const ROW = Symbol("row");

const cell = (row: any, keys: string[]) => {
  for (const k of keys) if (row[k] !== undefined && String(row[k]).trim() !== "") return row[k];
  return "";
};

const num = (row: any, keys: string[]) => Number(String(cell(row, keys)).replace(/,/g, ""));

/** A store being assembled, tracking which row first supplied its PO. */
interface StoreDraft {
  store_name: string;
  location: string;
  po_number: string;
  poRow: number;
  items: ParsedItem[];
}

/** `perPiece`: whether a line item is charged by the piece, so both sizes may be left empty. */
export function parseOrderSheet(cells: Cell[][], perPiece: (media: string) => boolean = () => false): SheetParseResult {
  const errors: SheetParseResult["errors"] = [];
  const isHead = (v: Cell, keys: string[]) => keys.includes(String(v ?? "").trim());
  const headAt = Math.max(0, cells.slice(0, 10).findIndex((r) => r.some((v) => isHead(v, H.media!) || isHead(v, H.store!))));
  const heads = cells[headAt] ?? [];
  const input = cells.slice(headAt + 1).map((r, i): any => ({ ...Object.fromEntries(heads.map((h, c) => [String(h ?? "").trim(), r[c] ?? ""])), [ROW]: headAt + i + 2 }));
  const wrong = (row: number, message: string, keys?: string[]) => {
    const col = keys ? heads.findIndex((h) => isHead(h, keys)) : -1;
    errors.push({ row, message, ...(col >= 0 ? { col } : {}) });
  };

  // The company's sheet pads some headings with spaces, and keeps formulas on its unused rows.
  const rows = input
    .filter((r) => [H.store, H.location, H.media].some((keys) => String(cell(r, keys)).trim() !== ""));

  const hadStoreColumn = rows.some((r) => String(cell(r, H.store)).trim() !== "");

  const clients = new Map<string, string>();
  for (const r of rows) {
    const client = String(cell(r, H.client)).trim();
    if (client && !clients.has(client.toLowerCase())) clients.set(client.toLowerCase(), client);
  }

  const refuse = (fileError: string): SheetParseResult => ({ stores: [], errors: [], headerRow: headAt + 1, fileError, hadStoreColumn, clients: [] });
  if (rows.length === 0) return refuse("The sheet is empty. Enter the rows on the first sheet.");
  if (rows.length > MAX_ROWS) return refuse(`This file has ${rows.length} rows. The most it can take is ${MAX_ROWS}, so split it.`);

  // Insertion-ordered, so stores come out in the order they appear in the sheet.
  const drafts = new Map<string, StoreDraft>();
  /**
   * The last Location seen for each store name. A blank Location means "the same place
   * as the row above", which is what lets a store's later rows leave it out — but the
   * name can move to a new location further down and start a second store.
   */
  const lastLocationForName = new Map<string, string>();

  rows.forEach((row) => {
    const rowNum: number = row[ROW];
    const storeName = String(cell(row, H.store)).trim();
    const media = String(cell(row, H.media)).trim();
    const location = String(cell(row, H.location)).trim();
    const storePo = String(cell(row, H.storePo)).trim();
    const w = num(row, H.width);
    const h = num(row, H.height);
    const q = num(row, H.qty);
    const r = num(row, H.rate);

    // A sheet that names stores must name one on every row: a blank is a mistake,
    // never "same as the row above".
    if (hadStoreColumn && !storeName) {
      wrong(rowNum, "Missing Store Name.", H.store);
      return;
    }

    // Match names case-insensitively but keep the first spelling seen, so a store typed
    // two ways is still one store.
    const nameKey = storeName.toLowerCase();
    const effectiveLocation = location || lastLocationForName.get(nameKey) || "";
    if (location) lastLocationForName.set(nameKey, location);

    // Without a location there is no store to file this row under.
    if (hadStoreColumn && !effectiveLocation) {
      wrong(rowNum, `Store '${storeName}' needs a Location.`, H.location);
      return;
    }

    const key = `${nameKey}\u0000${effectiveLocation.toLowerCase()}`;
    let draft = drafts.get(key);
    if (!draft) {
      draft = {
        store_name: storeName,
        location: effectiveLocation,
        po_number: "", poRow: rowNum,
        items: [],
      };
      drafts.set(key, draft);
    }

    // One store cannot have two different POs. A blank still means "same as the rest
    // of this store", so only two filled-in values disagree.
    if (storePo) {
      if (!draft.po_number) {
        draft.po_number = storePo;
        draft.poRow = rowNum;
      } else if (draft.po_number !== storePo) {
        wrong(rowNum, `Store PO Number '${storePo}' conflicts with '${draft.po_number}' used on row ${draft.poRow} for '${draft.store_name}, ${draft.location}'.`, H.storePo);
        return;
      }
    }

    // A row that fails validation is skipped; its store still exists if other rows
    // in the group are good.
    const before = errors.length;
    if (!media) wrong(rowNum, "Missing Media.", H.media);
    const noSize = [H.width, H.height].every((k) => ["", "0"].includes(String(cell(row, k)).trim())) && perPiece(media);
    if (!noSize && (!Number.isFinite(w) || w <= 0)) wrong(rowNum, "Width must be a number above 0.", H.width);
    if (!noSize && (!Number.isFinite(h) || h <= 0)) wrong(rowNum, "Height must be a number above 0.", H.height);
    if (!Number.isInteger(q) || q <= 0) wrong(rowNum, "Qty must be a whole number above 0.", H.qty);
    if (!Number.isFinite(r) || r <= 0) wrong(rowNum, "Rate must be a number above 0.", H.rate);
    if (errors.length > before) return;

    draft.items.push({
      row: rowNum,
      media,
      width_inches: noSize ? "" : String(w),
      height_inches: noSize ? "" : String(h),
      qty: q,
      rate: String(r),
    });
  });

  // A store with only wrong rows comes in once one of them is right.
  if (drafts.size > MAX_STORES) return refuse(`This file has ${drafts.size} stores. An order can hold at most ${MAX_STORES}.`);
  const drafted = [...drafts.values()].filter((d) => d.items.length > 0);

  const trip = rows.find((r) => num(r, H.km!) > 0 && num(r, H.kmRate!) > 0);
  return {
    ...(trip && { transport: { km: String(num(trip, H.km!)), rate: String(num(trip, H.kmRate!)) } }),
    stores: drafted.map((d) => ({
      store_name: d.store_name,
      location: d.location,
      po_number: d.po_number,
      items: d.items,
    })),
    errors,
    headerRow: headAt + 1,
    hadStoreColumn,
    clients: [...clients.values()],
  };
}
