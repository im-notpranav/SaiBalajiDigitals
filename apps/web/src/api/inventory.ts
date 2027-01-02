import { openFile } from "./accounts";
import { apiDownload, apiFetch } from "./client";

/** Stock and purchases (owner, 2027-01-02). The cost of an item is sent to the Admin alone. */

export type StockUnit = "PIECE" | "METER" | "SFT";
export const UNITS: { key: StockUnit; label: string; short: string }[] = [
  { key: "PIECE", label: "Piece", short: "pcs" },
  { key: "METER", label: "Metre", short: "m" },
  { key: "SFT", label: "Square Foot", short: "sq ft" },
];
export const unitShort = (u: string) => UNITS.find((x) => x.key === u)?.short ?? "";
/** "12.5 m". */
export const amountIn = (n: number, unit: string) => `${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })} ${unitShort(unit)}`;

export interface StockItem {
  id: number;
  name: string;
  unit: StockUnit;
  low_at: number | null;
  is_active: boolean;
  in_stock: number;
  low: boolean;
  by_branch: { branch_id: number; qty: number }[];
  /** Something was counted in this unit, so it stays. */
  unit_fixed: boolean;
  cost_rate?: number | null;
}
export interface Stock {
  items: StockItem[];
  /** Only for someone who works for several branches, each with a store of its own. */
  branches: { id: number; name: string; code: string }[];
  can_edit: boolean;
  sees_cost: boolean;
}
export interface StockOrder {
  id: number;
  order_no: string;
  client_name: string;
  is_general: boolean;
}
export type MoveKind = "IN" | "OUT" | "RETURN" | "ADJUST";
export const MOVE_LABEL: Record<MoveKind, string> = { IN: "Came In", OUT: "Given Out", RETURN: "Came Back", ADJUST: "Count Corrected" };
export interface StockMove {
  id: number;
  kind: MoveKind;
  day: string;
  qty: number;
  size: number;
  total: number;
  item: { id: number; name: string; unit: StockUnit };
  order: StockOrder | null;
  bill: { id: number; bill_no: string; supplier: string } | null;
  taken_by_name: string | null;
  note: string | null;
  branch: string | null;
  by: string | null;
}
export interface GoingOut {
  id: number;
  name: string;
  role: string;
  today: { order: StockOrder | null; label: string }[];
}
export interface OrderMaterial {
  order: StockOrder;
  items: { item_id: number; name: string; unit: StockUnit; given: number; returned: number; left: number; amount?: number | null }[];
  moves: { id: number; kind: "OUT" | "RETURN"; day: string; item: string; unit: StockUnit; total: number; person: string | null; note: string | null; by: string | null }[];
  sees_cost: boolean;
}
export interface LineInput {
  item_id: number;
  qty: number;
  size: number;
}

/** Everything of stock is loaded again after a change. */
export const STOCK = ["inventory"];
export const stockQuery = { queryKey: [...STOCK, "items"], queryFn: () => apiFetch<Stock>("/inventory/items") };
export const movesQuery = (q: { item_id?: number; kind?: MoveKind; q?: string; page: number }) => ({
  queryKey: [...STOCK, "moves", q],
  queryFn: () => apiFetch<{ rows: StockMove[]; total: number; page: number; pages: number }>("/inventory/moves", { params: q }),
});
export const goingOutQuery = { queryKey: [...STOCK, "going-out"], queryFn: () => apiFetch<{ people: GoingOut[] }>("/inventory/going-out"), staleTime: 60_000 };
export const materialQuery = (orderId: number) => ({ queryKey: [...STOCK, "material", orderId], queryFn: () => apiFetch<OrderMaterial>(`/inventory/orders/${orderId}/material`) });
export const findStockOrders = (q: string) => apiFetch<{ orders: StockOrder[] }>("/inventory/orders", { params: { q } });
/** Only orders with material to bring back, cancelled ones too. */
export const findOrdersWithMaterial = (q: string) => apiFetch<{ orders: StockOrder[] }>("/inventory/orders", { params: { q, back: 1 } });

type Body = Record<string, unknown>;
const post = <T = unknown>(url: string, data: Body) => apiFetch<T>(`/inventory${url}`, { method: "POST", data });
const put = <T = unknown>(url: string, data: Body) => apiFetch<T>(`/inventory${url}`, { method: "PUT", data });
const remove = <T = unknown>(url: string) => apiFetch<T>(`/inventory${url}`, { method: "DELETE" });

export interface ItemInput {
  name: string;
  unit: StockUnit;
  low_at: number | null;
  is_active?: boolean;
  cost_rate?: number | null;
}
export const addStockItem = (d: ItemInput & { opening?: { counted: number; branch_id?: number } | null }) => post<{ id: number }>("/items", { ...d });
export const editStockItem = (id: number, d: ItemInput) => put(`/items/${id}`, { ...d });
export const countStock = (d: { item_id: number; counted: number; reason: string; branch_id?: number }) => post("/count", d);
export const takeIn = (d: { day: string; branch_id?: number; note: string | null; lines: LineInput[] }) => post("/in", d);
export interface GiveInput {
  order_id: number;
  person_id: number | null;
  person_name: string | null;
  day: string;
  branch_id?: number;
  note: string | null;
  lines: LineInput[];
}
export const giveOut = (d: GiveInput) => post<{ low: string[] }>("/out", { ...d });
export const takeBack = (d: GiveInput) => post("/return", { ...d });

// ---------------------------------------------------------------------------
// Purchases
// ---------------------------------------------------------------------------

export interface Supplier {
  id: number;
  name: string;
  phone: string | null;
  gstin: string | null;
  is_active: boolean;
}
export interface PurchaseFile {
  id: number;
  file_name: string;
  mime: string;
  size_bytes: number;
}
export interface Purchase {
  id: number;
  bill_date: string;
  bill_no: string;
  inward_no: string | null;
  amount: number;
  remarks: string | null;
  gst2b_ok: boolean;
  branch_id: number | null;
  branch: string | null;
  supplier: { id: number; name: string };
  order: StockOrder | null;
  paid_on: string | null;
  paid_mode: string | null;
  paid_ref: string | null;
  paid_by_id: number | null;
  paid_by_name: string | null;
  bought_by_id: number | null;
  bought_by_name: string | null;
  entered_by: string | null;
  lines: { id: number; item_id: number; name: string; unit: StockUnit; qty: number; size: number; total: number }[];
  files: PurchaseFile[];
  to_stock: boolean;
  /** The same supplier and bill number are on another row too. */
  repeated: boolean;
  /** The petty cash entry or payment request that paid it. */
  paid_from: Payer | null;
  /** A payment of the same amount that may be this same purchase, and is not linked to it. */
  maybe_twice: Payer | null;
}
/** A petty cash entry or a paid payment request. */
export interface Payer {
  kind: "petty" | "request";
  id: number;
  who: string;
  what: string;
  on: string;
  amount: number;
  order_id: number | null;
  order_no: string | null;
  /** What no bill has taken of it yet. */
  left?: number;
}
export interface PurchaseRange {
  from?: string;
  to?: string;
  supplier_id?: number;
  paid?: "paid" | "unpaid";
}
export interface PurchaseBook {
  from: string;
  to: string;
  bills: Purchase[];
  totals: { count: number; amount: number; paid: number; unpaid: number; unpaid_count: number };
}
export interface PayInput {
  paid_on: string;
  paid_mode: string;
  paid_ref: string | null;
  paid_by_id: number | null;
  paid_by_name: string | null;
  petty_entry_id: number | null;
  payment_request_id: number | null;
}
export interface PurchaseInput {
  bill_date: string;
  supplier_id: number | null;
  supplier_name: string | null;
  bill_no: string;
  inward_no: string | null;
  order_id: number | null;
  branch_id?: number;
  amount: number;
  bought_by_id: number | null;
  bought_by_name: string | null;
  gst2b_ok: boolean;
  remarks: string | null;
  lines: LineInput[];
  paid?: PayInput | null;
}

export const purchasesQuery = (q: PurchaseRange) => ({ queryKey: [...STOCK, "purchases", q], queryFn: () => apiFetch<PurchaseBook>("/inventory/purchases", { params: q }) });
export const purchaseQuery = (id: number) => ({ queryKey: [...STOCK, "purchase", id], queryFn: () => apiFetch<Purchase>(`/inventory/purchases/${id}`) });
export const suppliersQuery = { queryKey: [...STOCK, "suppliers"], queryFn: () => apiFetch<{ suppliers: Supplier[] }>("/inventory/suppliers"), staleTime: 60_000 };
export const purchaseOptionsQuery = { queryKey: ["purchase-options"], queryFn: () => apiFetch<{ people: { id: number; name: string; role: string }[]; modes: string[] }>("/inventory/purchases/options"), staleTime: 5 * 60_000 };
/** The payments that may have paid a bill, the likeliest first. */
export interface PayerSearch {
  bill_id?: number;
  amount: number;
  order_id?: number;
  branch_id?: number;
  paid_by_id?: number;
  day: string;
}
export const payersQuery = (q: PayerSearch) => ({ queryKey: [...STOCK, "payers", q], queryFn: () => apiFetch<{ payments: Payer[] }>("/inventory/purchases/payments", { params: q }) });
export const downloadPurchases = (q: PurchaseRange) => apiDownload("/inventory/purchases/export", { params: q });

export const addPurchase = (d: PurchaseInput) => post<Purchase>("/purchases", { ...d });
export const editPurchase = (id: number, d: PurchaseInput) => put<Purchase>(`/purchases/${id}`, { ...d });
export const deletePurchase = (id: number) => remove(`/purchases/${id}`);
export const payPurchase = (id: number, d: PayInput) => put<Purchase>(`/purchases/${id}/pay`, { ...d });
export const unpayPurchase = (id: number) => remove<Purchase>(`/purchases/${id}/pay`);
export const setPurchaseGst = (id: number, ok: boolean) => put<Purchase>(`/purchases/${id}/gst`, { ok });
export const editSupplier = (id: number, d: { name: string; phone: string | null; gstin: string | null; is_active: boolean }) => put(`/suppliers/${id}`, d);

export const addPurchaseFile = (id: number, file: File) =>
  apiFetch<PurchaseFile>(`/inventory/purchases/${id}/files`, { method: "POST", params: { name: file.name }, data: file, headers: { "Content-Type": "application/octet-stream" } });
export const removePurchaseFile = (id: number, fileId: number) => remove(`/purchases/${id}/files/${fileId}`);
export const openPurchaseFile = (id: number, f: PurchaseFile) => openFile(`/inventory/purchases/${id}/files/${f.id}`, f.mime);
