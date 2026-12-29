import { cashClientName } from "../utils/cash-customer";
import { isMissingRate, MISSING_RATE } from "../utils/master-rates";
import { todayIst } from "../utils/report-range";
import { Request, Response } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { retireVaryingRates } from "../utils/rate-card-approval";
import { holdsRole, withRole } from "../utils/roles";
import { clientsOnHold } from "../utils/order-blocks";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { matchCsm } from "../utils/client-owner";
import { machinesAsked, machinesExist, mediaMachinesSelect, setMediaMachines, withDefaultMachines } from "../utils/media-machines";
import { notifyNameRequestDecided, notifyNameRequested } from "../services/notifications.service";
import { refreshDrafts } from "../services/upload-drafts";
import { purgedYearList } from "../services/fy-archive";
import { fyOf } from "../utils/fy";
import { sendClientWelcomeEmail } from "../services/email.service";
import {
  MASTER_KINDS,
  properName,
  findDuplicateGroups,
  groupSignature,
  lowerKey,
  nameKey,
  type MasterKind,
  CLIENT_CODE_PREFIX,
} from "../utils/master-names";
import {
  SHEET_NAMES,
  buildMasterWorkbook,
  parseMasterWorkbook,
  planSheet,
  type ExistingEntry,
  type SheetPlan,
} from "../utils/master-workbook";
import {
  approveRequestSchema,
  clientEntrySchema,
  locationEntrySchema,
  mediaEntrySchema,
  mergeSchema,
  nameRequestSchema,
  requestDetailsSchema,
  notSameSchema,
  rejectRequestSchema,
  indianMobile,
  newClientProblem,
  newLocationProblem,
} from "../utils/validators-master";

/**
 * The Master Library: the admin's official spellings of clients, media and locations, so the
 * same client is not split across reports by a second spelling. Orders keep the names as text
 * (Order.client_name, OrderItem.media, OrderStore.location), so renaming or merging a name
 * rewrites those columns too, in the same transaction. Field jobs point at a location by id.
 *
 * Every write sets app.current_user_id first, so the audit triggers on Order, OrderItem,
 * OrderStore, Area and WorkJob attribute each row they log. Client and Media have no trigger,
 * so their changes are written to the audit log here.
 */

type Db = Prisma.TransactionClient;
type Locality = "LOCAL" | "NON_LOCAL";

class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

function fail(res: Response, err: unknown) {
  if (err instanceof HttpError) return res.status(err.status).json({ message: err.message, ...err.extra });
  const code = (err as { code?: string })?.code;
  if (code === "P2002") return res.status(409).json({ message: "That name or code is already in the list. Reload and try again." });
  if (code === "P2025") return res.status(404).json({ message: "Not found. It may have been merged or removed." });
  console.error("Master Library error:", err);
  return res.status(500).json({ message: "Internal server error" });
}

const badInput = (res: Response, error: Parameters<typeof sanitizeZodErrors>[0]) =>
  res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(error) });

/** Renames and merges can rewrite thousands of order rows, each one logged by its trigger. */
const LONG_TX = { timeout: 120_000, maxWait: 10_000 };

async function withAudit<T>(userId: number, fn: (tx: Db) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${userId.toString()}, true)`;
    return fn(tx);
  }, LONG_TX);
}

const TABLE: Record<MasterKind, string> = { CLIENT: "Client", MEDIA: "Media", LOCATION: "Area" };

async function audit(
  tx: Db,
  user: { id: number; username: string },
  kind: MasterKind,
  recordId: number,
  action: string,
  oldData: Prisma.InputJsonValue | null,
  newData: Prisma.InputJsonValue | null,
) {
  await tx.auditLog.create({
    data: {
      table_name: TABLE[kind],
      record_id: recordId,
      action,
      changed_by: user.id,
      user_name: user.username,
      old_data: oldData ?? Prisma.DbNull,
      new_data: newData ?? Prisma.DbNull,
    },
  });
}

const KIND_FROM_PATH: Record<string, MasterKind> = { clients: "CLIENT", media: "MEDIA", locations: "LOCATION" };

function kindOf(req: Request): MasterKind {
  const kind = KIND_FROM_PATH[String(req.params.kind)];
  if (!kind) throw new HttpError(404, "Not found");
  return kind;
}

function idOf(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, "Invalid id");
  return id;
}

/** What each kind's entry carries, everywhere it is read or written. */
const CLIENT_SELECT = {
  id: true,
  name: true,
  code: true,
  is_active: true,
  updated_at: true,
  short_name: true,
  contact_person: true,
  contact_number: true,
  email: true,
  address: true,
  gstin: true,
  is_house: true,
  is_cash: true,
  line_po: true,
  csm_name: true,
  csm_user_id: true,
  backup_csm_user_id: true,
  backup_finance: true,
  backup_conversion: true,
  csmUser: { select: { id: true, name: true } },
  backupCsm: { select: { id: true, name: true } },
  block_orders: true,
  pending_block_days: true,
  payment_block_days: true,
  credit_days: true,
  created_at: true,
} as const;
const MEDIA_SELECT = { id: true, name: true, is_active: true, updated_at: true, created_at: true, ...mediaMachinesSelect, hsn_code: true, standard_rate: true, rate_varies: true, payment_no_limit: true, per_piece: true, is_transport: true } as const;
const AREA_SELECT = { id: true, name: true, locality: true, district: true, state: true, needs_confirmation: true, is_active: true, updated_at: true, created_at: true } as const;

/** Client codes run SBDC001, SBDC002, ...: the next free ones after the highest in use. */
async function nextClientCodes(db: Db, count: number, taken: Iterable<string> = []): Promise<string[]> {
  const rows = await db.client.findMany({ where: { code: { startsWith: CLIENT_CODE_PREFIX } }, select: { code: true } });
  const used = new Set<string>([...rows.map((r) => (r.code ?? "").toUpperCase()), ...[...taken].map((c) => c.toUpperCase())]);
  let n = 0;
  for (const c of used) {
    const m = /^SBDC(\d+)$/.exec(c);
    if (m) n = Math.max(n, Number(m[1]));
  }
  const out: string[] = [];
  while (out.length < count) {
    n++;
    const code = `${CLIENT_CODE_PREFIX}${String(n).padStart(3, "0")}`;
    if (!used.has(code)) out.push(code);
  }
  return out;
}

const CLIENT_EXTRA = ["short_name", "address", "gstin", "contact_person", "contact_number", "email", "csm_name"] as const;
/** The client columns a body carries (undefined when not given, so an edit leaves the rest). */
const clientExtras = (d: Record<string, unknown>) =>
  Object.fromEntries(CLIENT_EXTRA.filter((k) => d[k] !== undefined).map((k) => [k, (d[k] as string | null) ?? null]));

/**
 * The client's CSM and backup CSM from an entry body (D8). A picked CSM wins and its name is
 * written to csm_name; a typed csm_name alone (the client sheet) is matched to a CSM user.
 * Fields left out stay as they are.
 */
async function resolveCsmIds(
  db: Db,
  d: { csm_user_id?: number | null; backup_csm_user_id?: number | null; csm_name?: string | null },
  current?: { csm_user_id: number | null; backup_csm_user_id: number | null },
) {
  const out: { csm_user_id?: number | null; backup_csm_user_id?: number | null; csm_name?: string | null } = {};
  const activeCsm = async (id: number, what: string) => {
    const u = await db.user.findUnique({ where: { id }, select: { id: true, name: true, role: true, extra_roles: true, is_active: true } });
    if (!u || !holdsRole(u, "CSM") || !u.is_active) throw new HttpError(400, `Pick an active CSM as the ${what}.`);
    return u;
  };
  if (d.csm_user_id !== undefined) {
    if (d.csm_user_id === null) out.csm_user_id = null;
    else {
      const u = await activeCsm(d.csm_user_id, "client's CSM");
      out.csm_user_id = u.id;
      out.csm_name = u.name;
    }
  } else if (d.csm_name !== undefined) {
    const csms = await db.user.findMany({ where: { ...withRole("CSM"), is_active: true }, select: { id: true, name: true, username: true } });
    out.csm_user_id = matchCsm(d.csm_name, csms) ?? null;
  }
  if (d.backup_csm_user_id !== undefined) {
    out.backup_csm_user_id = d.backup_csm_user_id === null ? null : (await activeCsm(d.backup_csm_user_id, "backup CSM")).id;
  }
  const main = out.csm_user_id !== undefined ? out.csm_user_id : (current?.csm_user_id ?? null);
  const backup = out.backup_csm_user_id !== undefined ? out.backup_csm_user_id : (current?.backup_csm_user_id ?? null);
  if (main !== null && main === backup) throw new HttpError(400, "The backup CSM must be someone other than the client's CSM.");
  if (main === null && backup !== null) throw new HttpError(400, "Pick the client's CSM before a backup CSM.");
  return out;
}

/**
 * Link clients' CSM names (from the client sheet) to CSM users. "Sai Balaji Digitals", "Others"
 * and blanks leave the client open to every CSM; names matching no one are listed back.
 */
async function linkCsmNames(db: Db, where: Prisma.ClientWhereInput) {
  const [clients, csms] = await Promise.all([
    db.client.findMany({ where: { ...where, csm_name: { not: null } }, select: { id: true, csm_name: true, csm_user_id: true } }),
    db.user.findMany({ where: { ...withRole("CSM"), is_active: true }, select: { id: true, name: true, username: true } }),
  ]);
  let linked = 0;
  let open = 0;
  const unmatched = new Map<string, number>();
  for (const c of clients) {
    const m = matchCsm(c.csm_name, csms);
    if (m === undefined) {
      const key = c.csm_name!.trim();
      unmatched.set(key, (unmatched.get(key) ?? 0) + 1);
      continue;
    }
    if (m === null) open++;
    else linked++;
    if (c.csm_user_id !== m) await db.client.update({ where: { id: c.id }, data: { csm_user_id: m } });
  }
  return { linked, open, unmatched: [...unmatched].map(([name, count]) => ({ name, clients: count })).sort((a, b) => b.clients - a.clients) };
}

/** POST /api/master-library/clients/link-csms — link every client still without a CSM by its CSM name. */
export const linkClientCsms = async (req: Request, res: Response) => {
  try {
    const result = await withAudit(req.user!.id, (tx) => linkCsmNames(tx, { csm_user_id: null }));
    return res.status(200).json(result);
  } catch (err) {
    return fail(res, err);
  }
};

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, "en", { sensitivity: "base", numeric: true }) || a.name.localeCompare(b.name);

// ---------------------------------------------------------------------------
// Entries and how often each is used
// ---------------------------------------------------------------------------

interface Entry extends ExistingEntry {
  updated_at: Date;
}

async function loadEntries(db: Db, kind: MasterKind, ids?: number[]): Promise<Entry[]> {
  const where = ids ? { id: { in: ids } } : {};
  if (kind === "CLIENT") {
    return db.client.findMany({ where, select: CLIENT_SELECT });
  }
  if (kind === "MEDIA") {
    return (await db.media.findMany({ where, select: MEDIA_SELECT })).map(withDefaultMachines);
  }
  return db.area.findMany({
    where,
    select: AREA_SELECT,
  });
}

/** Where each kind's name is written on orders. Fixed identifiers, never user input. */
const NAME_COLUMN: Record<MasterKind, { table: string; column: string; uses: "orders" | "items" | "stores" }> = {
  CLIENT: { table: "Order", column: "client_name", uses: "orders" },
  MEDIA: { table: "OrderItem", column: "media", uses: "items" },
  LOCATION: { table: "OrderStore", column: "location", uses: "stores" },
};

/** The SQL twin of lowerKey(): trimmed, single-spaced, lower case. */
const normalised = (column: string) => Prisma.raw(`lower(btrim(regexp_replace("${column}", '\\s+', ' ', 'g')))`);

type Uses = Partial<Record<"orders" | "items" | "stores" | "jobs", number>>;

async function usageOf(db: Db, kind: MasterKind): Promise<(e: Entry) => Uses> {
  const { table, column, uses } = NAME_COLUMN[kind];
  const rows = await db.$queryRaw<{ k: string; n: number }[]>`
    SELECT ${normalised(column)} AS k, count(*)::int AS n FROM ${Prisma.raw(`"${table}"`)} GROUP BY 1`;
  const byName = new Map(rows.map((r) => [r.k, Number(r.n)]));
  let jobs = new Map<number, number>();
  if (kind === "LOCATION") {
    const grouped = await db.workJob.groupBy({ by: ["area_id"], where: { area_id: { not: null } }, _count: { _all: true } });
    jobs = new Map(grouped.map((g) => [g.area_id!, g._count._all]));
  }
  return (e) => {
    const out: Uses = { [uses]: byName.get(lowerKey(e.name)) ?? 0 };
    if (kind === "LOCATION") out.jobs = jobs.get(e.id) ?? 0;
    return out;
  };
}

const total = (u: Uses) => Object.values(u).reduce((s, n) => s + (n ?? 0), 0);

/** The fields worth keeping in the audit log, without the ones a kind does not have. */
function snapshot(e: Entry): Prisma.InputJsonObject {
  const out: Record<string, string | boolean | null> = { name: e.name, is_active: e.is_active };
  if (e.code !== undefined) out.code = e.code;
  if (e.locality !== undefined) out.locality = e.locality;
  if (e.district !== undefined) out.district = e.district;
  if (e.needs_confirmation !== undefined) out.needs_confirmation = e.needs_confirmation;
  if ("standard_rate" in e) {
    const m = e as unknown as { hsn_code: string | null; standard_rate: unknown; rate_varies: boolean; payment_no_limit: boolean; per_piece: boolean };
    out.per_piece = m.per_piece;
    out.hsn_code = m.hsn_code;
    out.standard_rate = m.standard_rate == null ? null : String(m.standard_rate);
    out.rate_varies = m.rate_varies;
    out.payment_no_limit = m.payment_no_limit;
  }
  return out;
}

/** The new-client fields a saved client still lacks (older clients came from the sheet without them). */
const CLIENT_NEEDS = ["short_name", "address", "gstin", "contact_person", "contact_number", "email"] as const;

function present(e: Entry, uses: Uses) {
  if ("csm_user_id" in e) {
    const c = e as unknown as Record<string, unknown> & { csm_user_id: number | null; is_house: boolean };
    return {
      ...e,
      usage: total(uses),
      uses,
      details_missing: (c.is_cash ? (["address", "contact_number"] as const) : CLIENT_NEEDS).filter((k) => !String(c[k] ?? "").trim()),
      // No CSM and not a Sai Balaji Digitals company: the admin should assign one.
      needs_csm: !c.csm_user_id && !c.is_house,
    };
  }
  if ("standard_rate" in e) {
    const std = (e as unknown as { standard_rate: unknown }).standard_rate;
    return { ...e, standard_rate: std == null ? null : Number(std), usage: total(uses), uses };
  }
  return { ...e, usage: total(uses), uses };
}

async function entriesWithUsage(db: Db, kind: MasterKind) {
  const [entries, usage] = await Promise.all([loadEntries(db, kind), usageOf(db, kind)]);
  return entries.map((e) => present(e, usage(e))).sort(byName);
}

/**
 * Rewrites every order row carrying one of `fromLower` (compared as lowerKey) to `to`. Rows that
 * already read exactly `to` are left alone, so the audit log only shows real changes.
 */
async function rewriteNames(tx: Db, kind: MasterKind, fromLower: string[], to: string): Promise<number> {
  if (fromLower.length === 0) return 0;
  const { table, column } = NAME_COLUMN[kind];
  const col = Prisma.raw(`"${column}"`);
  // Same line item, new spelling: its lines keep the machines they are on (for this transaction).
  if (kind === "MEDIA") await tx.$executeRaw`SELECT set_config('app.renaming_names', 'on', true)`;
  return tx.$executeRaw`
    UPDATE ${Prisma.raw(`"${table}"`)} SET ${col} = ${to}
    WHERE ${normalised(column)} IN (${Prisma.join(fromLower)}) AND ${col} <> ${to}`;
}

/**
 * The uniqueness rule: no two names alike ignoring case, and none that differ only by spaces or
 * punctuation ("Big C" / "BigC"). Throws with the existing spelling so the screen can show it.
 */
function assertNameFree(entries: Entry[], name: string, exceptId?: number) {
  const others = entries.filter((e) => e.id !== exceptId);
  const same = others.find((e) => lowerKey(e.name) === lowerKey(name));
  if (same) throw new HttpError(409, `"${same.name}" is already in the list.`, { existing: same.name });
  const alike = others.find((e) => nameKey(e.name) === nameKey(name));
  if (alike) {
    throw new HttpError(409, `This looks the same as "${alike.name}", already in the list. Use that one, or merge them in Duplicates.`, {
      existing: alike.name,
    });
  }
}

async function assertCodeFree(tx: Db, code: string | null | undefined, exceptId?: number) {
  if (!code) return;
  const owner = await tx.client.findFirst({ where: { code, ...(exceptId ? { NOT: { id: exceptId } } : {}) }, select: { name: true } });
  if (owner) throw new HttpError(409, `Code ${code} is already used by "${owner.name}".`);
}

// ---------------------------------------------------------------------------
// Lists, add, edit, archive
// ---------------------------------------------------------------------------

/**
 * GET /api/master-library/:kind (clients | media | locations)
 * ?q= search · ?status=active|archived|all (default all) · ?review=true (locations needing review)
 * ?missing=standard|production: the Super Admin's active line items without that rate (2026-12-29)
 *
 * For the screen's filters, clients also carry `on_hold` (new orders stopped now) and media carry
 * `rate_cards` (active rate cards for it).
 */
export const listEntries = async (req: Request, res: Response) => {
  try {
    const kind = kindOf(req);
    const q = String(req.query.q ?? "").trim().toLowerCase();
    const status = String(req.query.status ?? "all");
    const review = req.query.review === "true";
    const missing = req.query.missing;
    let without: Set<number> | null = null;
    if (missing !== undefined) {
      if (kind !== "MEDIA" || !isMissingRate(missing)) throw new HttpError(400, "Pick standard or production.");
      if (!req.user!.is_super_admin) throw new HttpError(403, "Only the Super Admin sees this list.");
      without = new Set((await prisma.media.findMany({ where: MISSING_RATE[missing], select: { id: true } })).map((m) => m.id));
    }
    const entries = (await entriesWithUsage(prisma, kind)).filter(
      (e) =>
        (!without || without.has(e.id)) &&
        (status === "active" ? e.is_active : status === "archived" ? !e.is_active : true) &&
        (!review || e.needs_confirmation) &&
        (!q || `${e.name} ${e.code ?? ""} ${e.district ?? ""}`.toLowerCase().includes(q)),
    );
    if (kind === "CLIENT") {
      const held = await clientsOnHold();
      return res.status(200).json({ entries: entries.map((e) => ({ ...e, on_hold: held.has(e.id) })) });
    }
    if (kind === "MEDIA") {
      const cards = await prisma.rateCard.groupBy({ by: ["media_id"], where: { status: "ACTIVE" }, _count: { _all: true } });
      const count = new Map(cards.map((c) => [c.media_id, c._count._all]));
      return res.status(200).json({ entries: entries.map((e) => ({ ...e, rate_cards: count.get(e.id) ?? 0 })) });
    }
    return res.status(200).json({ entries });
  } catch (err) {
    return fail(res, err);
  }
};

const schemaFor = (kind: MasterKind) =>
  kind === "CLIENT" ? clientEntrySchema : kind === "MEDIA" ? mediaEntrySchema : locationEntrySchema;

type EntryInput = {
  name?: string;
  code?: string | null;
  locality?: Locality;
  district?: string | null;
  state?: string | null;
  is_active?: boolean;
  default_machine_id?: number | null;
  default_machine_ids?: number[];
  hsn_code?: string | null;
  standard_rate?: number | null;
  rate_varies?: boolean;
  payment_no_limit?: boolean;
  per_piece?: boolean;
  block_orders?: boolean;
  pending_block_days?: number;
  payment_block_days?: number;
  credit_days?: number;
  csm_user_id?: number | null;
  backup_csm_user_id?: number | null;
  is_house?: boolean;
  is_cash?: boolean;
  line_po?: boolean;
  backup_finance?: boolean;
  backup_conversion?: boolean;
} & Partial<Record<(typeof CLIENT_EXTRA)[number], string | null>>;

/** A line item's columns from a body, its machines apart. A rate that varies by job has no standard. */
const mediaColumns = (d: Pick<EntryInput, "hsn_code" | "standard_rate" | "rate_varies" | "payment_no_limit" | "per_piece">) => ({
  hsn_code: d.hsn_code,
  standard_rate: d.rate_varies ? null : d.standard_rate,
  rate_varies: d.rate_varies,
  payment_no_limit: d.payment_no_limit,
  per_piece: d.per_piece,
});

/** Saves a line item's machines when the body names them, and returns the entry as it is now. */
async function mediaWithMachines(tx: Db, id: number, d: EntryInput, currentMain?: number | null): Promise<Entry> {
  const ids = machinesAsked({ ids: d.default_machine_ids, id: d.default_machine_id }, currentMain);
  if (ids) {
    if (!(await machinesExist(tx, ids))) throw new HttpError(400, "One of the machines was not found. Reload and pick again.");
    await setMediaMachines(tx, id, ids);
  }
  return withDefaultMachines(await tx.media.findUniqueOrThrow({ where: { id }, select: MEDIA_SELECT }));
}

/**
 * New clients, new locations and the requests for them are saved one after the other, so a double
 * click or two CSMs at once cannot make the same cash customer twice (owner, 2026-12-29).
 */
const oneAtATime = (tx: Db) => tx.$executeRaw`SELECT pg_advisory_xact_lock(7229, 1)`;

async function createEntry(tx: Db, kind: MasterKind, d: EntryInput & { name: string; needs_confirmation?: boolean }): Promise<Entry> {
  const is_active = d.is_active ?? true;
  if (kind === "CLIENT") {
    const code = d.code || (await nextClientCodes(tx, 1))[0]!;
    const owners = await resolveCsmIds(tx, d);
    return tx.client.create({
      data: {
        name: d.name,
        code,
        is_active,
        ...clientExtras(d),
        ...owners,
        ...(d.credit_days !== undefined ? { credit_days: d.credit_days } : {}),
        ...(d.is_house !== undefined ? { is_house: d.is_house } : {}),
        backup_finance: !!owners.backup_csm_user_id && !!d.backup_finance,
        backup_conversion: !!owners.backup_csm_user_id && !!d.backup_conversion,
        ...(d.is_cash !== undefined ? { is_cash: d.is_cash } : {}),
        ...(d.line_po !== undefined ? { line_po: d.line_po } : {}),
      },
      select: CLIENT_SELECT,
    });
  }
  if (kind === "MEDIA") {
    const { id } = await tx.media.create({ data: { name: d.name, is_active, ...mediaColumns(d) }, select: { id: true } });
    return mediaWithMachines(tx, id, d);
  }
  return tx.area.create({
    data: {
      name: d.name,
      locality: d.locality ?? "LOCAL",
      district: d.district ?? null,
      state: d.state ?? null,
      // No locality given (a request approved without one): keep the placeholder flagged.
      needs_confirmation: d.needs_confirmation ?? !d.locality,
      is_active,
    },
    select: AREA_SELECT,
  });
}

/** POST /api/master-library/:kind — add a name. */
export const createMasterEntry = async (req: Request, res: Response) => {
  try {
    const kind = kindOf(req);
    const parsed = schemaFor(kind).safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const d = parsed.data as EntryInput & { name: string };
    const user = req.user!;
    const entry = await withAudit(user.id, async (tx) => {
      if (kind !== "MEDIA") await oneAtATime(tx);
      d.name = properName(d.name);
      const listed = await loadEntries(tx, kind);
      if (kind === "CLIENT") {
        const problem = newClientProblem(d);
        if (problem) throw new HttpError(400, problem);
        if (d.is_cash) d.name = cashName(listed, d.name, d);
      }
      assertNameFree(listed, d.name);
      if (kind === "CLIENT") {
        await assertCodeFree(tx, d.code);
      }
      if (kind === "LOCATION") {
        const problem = newLocationProblem(d);
        if (problem) throw new HttpError(400, problem);
      }
      const created = await createEntry(tx, kind, { ...d, needs_confirmation: false });
      await audit(tx, user, kind, created.id, "INSERT", null, snapshot(created));
      return created;
    });
    await refreshDrafts();
    const usage = await usageOf(prisma, kind);
    return res.status(201).json({ entry: present(entry, usage(entry)) });
  } catch (err) {
    return fail(res, err);
  }
};

/**
 * PATCH /api/master-library/:kind/:id — edit, rename, archive or restore. A rename is a spelling
 * fix: every order row with the old name (ignoring case) gets the new one. Saving a location's
 * locality marks it reviewed.
 */
export const updateMasterEntry = async (req: Request, res: Response) => {
  try {
    const kind = kindOf(req);
    const id = idOf(req);
    const parsed = schemaFor(kind).partial().safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const d = parsed.data as EntryInput;
    const user = req.user!;

    const result = await withAudit(user.id, async (tx) => {
      const all = await loadEntries(tx, kind);
      const current = all.find((e) => e.id === id);
      if (!current) throw new HttpError(404, "Not found. It may have been merged or removed.");

      // Only a changed name is respelt; saving anything else leaves an older name as it is.
      if (d.name !== undefined && d.name !== current.name) d.name = properName(d.name);
      const renamed = d.name !== undefined && d.name !== current.name;
      if (renamed && lowerKey(d.name!) !== lowerKey(current.name)) assertNameFree(all, d.name!, id);

      let updated: Entry;
      if (kind === "CLIENT") {
        // A client becoming a cash customer needs its area and phone, and one that has them keeps them.
        const was = current as unknown as { is_cash: boolean; address: string | null; contact_number: string | null };
        const becomes = d.is_cash === true && !was.is_cash;
        if ((d.is_cash ?? was.is_cash) && (becomes || (was.contact_number && d.contact_number === null) || (was.address && d.address === null))) {
          const now = <K extends "address" | "contact_number">(k: K) => (d[k] !== undefined ? d[k] : was[k]);
          const problem = newClientProblem({ is_cash: true, address: now("address"), contact_number: now("contact_number") });
          if (problem) throw new HttpError(400, problem);
        }
        if (d.code !== undefined && d.code !== current.code) await assertCodeFree(tx, d.code, id);
        const owners = await resolveCsmIds(tx, d, current as unknown as { csm_user_id: number | null; backup_csm_user_id: number | null });
        updated = await tx.client.update({
          where: { id },
          data: {
            name: d.name,
            code: d.code,
            is_active: d.is_active,
            ...clientExtras(d),
            ...owners,
            block_orders: d.block_orders,
            pending_block_days: d.pending_block_days,
            payment_block_days: d.payment_block_days,
            credit_days: d.credit_days,
            is_house: d.is_house,
            is_cash: d.is_cash,
            line_po: d.line_po,
            backup_finance: d.backup_csm_user_id === null ? false : d.backup_finance ?? (d.backup_csm_user_id !== undefined ? false : undefined),
            backup_conversion: d.backup_csm_user_id === null ? false : d.backup_conversion ?? (d.backup_csm_user_id !== undefined ? false : undefined),
          },
          select: CLIENT_SELECT,
        });
      } else if (kind === "MEDIA") {
        await tx.media.update({ where: { id }, data: { name: d.name, is_active: d.is_active, ...mediaColumns(d) } });
        updated = await mediaWithMachines(tx, id, d, current.default_machine_id);
        if (d.rate_varies) await retireVaryingRates(tx, [id], user.id);
      } else {
        updated = await tx.area.update({
          where: { id },
          data: {
            name: d.name,
            locality: d.locality,
            district: d.district,
            state: d.state,
            is_active: d.is_active,
            ...(d.locality ? { needs_confirmation: false } : {}),
          },
          select: AREA_SELECT,
        });
      }

      const moved = renamed ? await rewriteNames(tx, kind, [lowerKey(current.name)], updated.name) : 0;
      // Area has its own audit trigger; Client and Media are logged here.
      if (kind !== "LOCATION") {
        await audit(
          tx,
          user,
          kind,
          id,
          renamed ? "RENAME" : "UPDATE",
          snapshot(current),
          { ...snapshot(updated), ...(renamed ? { rows_renamed: moved } : {}) },
        );
      }
      return { updated, moved };
    });
    const usage = await usageOf(prisma, kind);
    await refreshDrafts();
    return res.status(200).json({ entry: present(result.updated, usage(result.updated)), moved: result.moved });
  } catch (err) {
    return fail(res, err);
  }
};

const counted = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * DELETE /api/master-library/media/:id — remove a line item for good (owner, 2026-12-26). Only one
 * nothing uses: orders and quotations keep its name as text, and its rate cards would go with it.
 */
export const deleteMediaEntry = async (req: Request, res: Response) => {
  try {
    const id = idOf(req);
    const user = req.user!;
    const name = await withAudit(user.id, async (tx) => {
      // Holds off a rate card or Recce line being added to it meanwhile.
      await tx.$queryRaw`SELECT id FROM "Media" WHERE id = ${id} FOR UPDATE`;
      const [entry] = await loadEntries(tx, "MEDIA", [id]);
      if (!entry) throw new HttpError(404, "Not found. It may have been merged or removed.");
      if ((entry as { is_transport?: boolean }).is_transport) throw new HttpError(409, `"${entry.name}" is the transportation line of every order out of the base city, so it cannot be deleted.`);
      const key = lowerKey(entry.name);
      const [named] = await tx.$queryRaw<{ items: number; quotes: number }[]>`
        SELECT (SELECT count(*)::int FROM "OrderItem" WHERE ${normalised("media")} = ${key}) AS items,
               (SELECT count(*)::int FROM "QuotationItem" WHERE ${normalised("description")} = ${key}) AS quotes`;
      const [rates, recces] = await Promise.all([tx.rateCard.count({ where: { media_id: id } }), tx.recceWork.count({ where: { media_id: id } })]);
      const uses = [
        named!.items ? counted(named!.items, "order item") : null,
        named!.quotes ? counted(named!.quotes, "quotation line") : null,
        rates ? counted(rates, "rate card entry", "rate card entries") : null,
        recces ? counted(recces, "Recce line") : null,
      ].filter(Boolean);
      if (uses.length) {
        throw new HttpError(409, `"${entry.name}" is used on ${uses.join(", ")}, so it cannot be deleted.${entry.is_active ? " Archive it instead." : " It stays archived."}`, { in_use: true });
      }
      await tx.media.delete({ where: { id } });
      await audit(tx, user, "MEDIA", id, "DELETE", snapshot(entry), null);
      return entry.name;
    });
    await refreshDrafts();
    return res.status(200).json({ deleted: name });
  } catch (err) {
    return fail(res, err);
  }
};

/** What a client's name or id is still on, in words. An empty list means nothing points at it. */
async function clientUses(tx: Db, id: number, name: string): Promise<string[]> {
  const key = lowerKey(name);
  // Orders, quotations and Recces made before clients had ids carry the name alone.
  const [n] = await tx.$queryRaw<Record<"orders" | "bills" | "quotations" | "recces" | "leads" | "tickets" | "logins" | "lump_sums" | "holds", number>[]>`
    WITH theirs AS (SELECT id FROM "Order" WHERE client_id = ${id} OR ${normalised("client_name")} = ${key})
    SELECT (SELECT count(*)::int FROM theirs) AS orders,
           (SELECT count(*)::int FROM "Invoice" WHERE order_id IN (SELECT id FROM theirs)) AS bills,
           (SELECT count(*)::int FROM "Quotation" WHERE client_id = ${id} OR ${normalised("client_name")} = ${key}) AS quotations,
           (SELECT count(*)::int FROM "Recce" WHERE client_id = ${id} OR ${normalised("client_name")} = ${key}) AS recces,
           (SELECT count(*)::int FROM "Lead" WHERE order_id IN (SELECT id FROM theirs) OR ${normalised("company_name")} = ${key}) AS leads,
           (SELECT count(*)::int FROM "ClientTicket" WHERE client_id = ${id}) AS tickets,
           (SELECT count(*)::int FROM "User" WHERE client_id = ${id}) AS logins,
           (SELECT count(*)::int FROM "LumpSumRequest" WHERE ${normalised("client_name")} = ${key}) AS lump_sums,
           (SELECT count(*)::int FROM "OrderBlockException" WHERE ${normalised("client_name")} = ${key}) AS holds`;
  const uses: [number, string, string?][] = [
    [n!.orders, "order"], [n!.bills, "bill"], [n!.quotations, "quotation"], [n!.recces, "Recce"], [n!.leads, "lead"], [n!.tickets, "client request"], [n!.logins, "client login"],
    [n!.lump_sums, "lump sum request"], [n!.holds, "request to order while on hold", "requests to order while on hold"],
  ];
  return uses.filter(([count]) => count > 0).map(([count, one, many]) => counted(count, one, many));
}

/**
 * DELETE /api/master-library/clients/:id — remove a client for good (owner, 2026-12-29). Only one that
 * nothing points at; its rate cards and requests to borrow it go with it. Otherwise it is archived.
 */
export const deleteClientEntry = async (req: Request, res: Response) => {
  try {
    const id = idOf(req);
    const user = req.user!;
    const result = await withAudit(user.id, async (tx) => {
      await oneAtATime(tx);
      // Holds off an order, quotation or login being linked to it meanwhile.
      await tx.$queryRaw`SELECT id FROM "Client" WHERE id = ${id} FOR UPDATE`;
      const [entry] = await loadEntries(tx, "CLIENT", [id]);
      if (!entry) throw new HttpError(404, "Not found. It may have been merged or removed.");
      const refuse = (why: string) => new HttpError(409, `"${entry.name}" ${why}, so it cannot be deleted.${entry.is_active ? " Archive it instead." : " It stays archived."}`, { in_use: true });
      const uses = await clientUses(tx, id, entry.name);
      if (uses.length) throw refuse(`is used on ${uses.join(", ")}`);
      // A removed year's orders are in its backup and need their client when they are put back.
      const purged = purgedYearList().pop();
      if (purged != null && (entry as unknown as { created_at: Date }).created_at < fyOf(purged).end) throw refuse("may have orders in a financial year that was archived");
      const rates = await tx.rateCard.findMany({ where: { client_id: id }, select: { rate: true, effective_from: true, status: true, media: { select: { name: true } } } });
      await tx.masterNameRequest.updateMany({ where: { same_as_id: id }, data: { same_as_id: null } });
      await tx.client.delete({ where: { id } });
      const c = entry as unknown as Record<string, unknown>;
      await audit(tx, user, "CLIENT", id, "DELETE", {
        ...snapshot(entry),
        ...Object.fromEntries([...CLIENT_EXTRA, "is_cash" as const].map((k) => [k, (c[k] ?? null) as string | boolean | null])),
        rate_cards: rates.map((r) => ({ media: r.media.name, rate: String(r.rate), from: r.effective_from.toISOString().slice(0, 10), status: r.status })),
      }, null);
      return { deleted: entry.name, rate_cards: rates.length };
    });
    await refreshDrafts();
    return res.status(200).json(result);
  } catch (err) {
    return fail(res, err);
  }
};

const USAGE_PAGE = 20;

/** GET /api/master-library/media/:id/usage?page= — how often a line item is used, and its orders, newest first (2026-12-29). */
export const mediaUsage = async (req: Request, res: Response) => {
  try {
    const media = await prisma.media.findUnique({ where: { id: idOf(req) }, select: { name: true } });
    if (!media) throw new HttpError(404, "Not found. It may have been merged or removed.");
    const key = lowerKey(media.name);
    const page = Math.min(100_000, Math.max(1, Math.trunc(Number(req.query.page)) || 1));
    const [[sum], rows] = await Promise.all([
      prisma.$queryRaw<{ lines: number; orders: number }[]>`
        SELECT count(*)::int AS lines, count(DISTINCT order_id)::int AS orders FROM "OrderItem" WHERE ${normalised("media")} = ${key}`,
      prisma.$queryRaw<{ order_id: number; order_no: string; client: string; date: Date; status: string; lines: number; qty: number }[]>`
        SELECT o.id AS order_id, o.order_no, o.client_name AS client, o.date, o.status::text AS status, u.lines, u.qty
        FROM (SELECT order_id, count(*)::int AS lines, sum(qty)::float8 AS qty FROM "OrderItem" WHERE ${normalised("media")} = ${key} GROUP BY order_id) u
        JOIN "Order" o ON o.id = u.order_id
        ORDER BY o.date DESC, o.id DESC LIMIT ${USAGE_PAGE} OFFSET ${(page - 1) * USAGE_PAGE}`,
    ]);
    return res.status(200).json({ name: media.name, lines: sum!.lines, orders: sum!.orders, page, pages: Math.max(1, Math.ceil(sum!.orders / USAGE_PAGE)), rows });
  } catch (err) {
    return fail(res, err);
  }
};

/** Every order out of the base city needs the transportation line item, so no other name may take its place. */
function keepsTransport(entry: { name: string }) {
  if ((entry as { is_transport?: boolean }).is_transport) throw new HttpError(409, `"${entry.name}" is the transportation line of every order out of the base city, so it cannot be changed to another line item.`);
}

const reassignSchema = z.object({ to_id: z.number().int().positive() });

/**
 * POST /api/master-library/media/:id/reassign {to_id} — a wrong line item, corrected (owner,
 * 2026-12-28): every order line and quotation line that has it takes the right one's name. Rates,
 * amounts, units, machines and bills stay as they are. The wrong line item is archived.
 */
export const reassignMedia = async (req: Request, res: Response) => {
  try {
    const id = idOf(req);
    const parsed = reassignSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const { to_id } = parsed.data;
    if (to_id === id) throw new HttpError(400, "Pick a different line item.");
    const user = req.user!;
    const result = await withAudit(user.id, async (tx) => {
      const found = await loadEntries(tx, "MEDIA", [id, to_id]);
      const wrong = found.find((e) => e.id === id);
      const right = found.find((e) => e.id === to_id);
      if (!wrong || !right) throw new HttpError(404, "One of these line items is gone. Reload and try again.");
      if (!right.is_active) throw new HttpError(400, `"${right.name}" is archived. Pick an active line item.`);
      keepsTransport(wrong);
      const items = await rewriteNames(tx, "MEDIA", [lowerKey(wrong.name)], right.name);
      const quotes = await tx.$executeRaw`
        UPDATE "QuotationItem" SET "description" = ${right.name} WHERE ${normalised("description")} = ${lowerKey(wrong.name)}`;
      await tx.media.update({ where: { id }, data: { is_active: false } });
      await audit(tx, user, "MEDIA", id, "UPDATE", snapshot(wrong), { is_active: false, reassigned_to: { id: to_id, name: right.name }, order_lines: items, quotation_lines: quotes });
      return { from: wrong.name, to: right.name, items, quotes };
    });
    await refreshDrafts();
    return res.status(200).json(result);
  } catch (err) {
    return fail(res, err);
  }
};

// ---------------------------------------------------------------------------
// Duplicates and merge
// ---------------------------------------------------------------------------

/** Groups the admin marked "not the same", per kind, kept as group signatures. */
const NOT_SAME_KEY = "master_not_same";
type NotSame = Partial<Record<MasterKind, string[]>>;

async function loadNotSame(db: Db): Promise<NotSame> {
  const row = await db.appSetting.findUnique({ where: { key: NOT_SAME_KEY } });
  const v = row?.value;
  return v && typeof v === "object" && !Array.isArray(v) ? (v as NotSame) : {};
}

/** GET /api/master-library/duplicates — near-identical names, grouped, for every kind. */
export const listDuplicates = async (_req: Request, res: Response) => {
  try {
    const notSame = await loadNotSame(prisma);
    const groups = [];
    for (const kind of MASTER_KINDS) {
      const entries = await entriesWithUsage(prisma, kind);
      for (const members of findDuplicateGroups(entries, new Set(notSame[kind] ?? []))) {
        groups.push({ kind, signature: groupSignature(members.map((m) => m.name)), members });
      }
    }
    return res.status(200).json({ groups });
  } catch (err) {
    return fail(res, err);
  }
};

/** POST /api/master-library/duplicates/not-same {kind, ids} — hide a group the admin says are different names. */
export const markNotSame = async (req: Request, res: Response) => {
  try {
    const parsed = notSameSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const { kind, ids } = parsed.data;
    const user = req.user!;
    await withAudit(user.id, async (tx) => {
      const entries = await loadEntries(tx, kind, ids);
      if (entries.length < 2) throw new HttpError(404, "These names have changed. Reload and try again.");
      const all = await loadNotSame(tx);
      const list = [...new Set([...(all[kind] ?? []), groupSignature(entries.map((e) => e.name))])].slice(-2000);
      const value = { ...all, [kind]: list } as Prisma.InputJsonValue;
      await tx.appSetting.upsert({
        where: { key: NOT_SAME_KEY },
        create: { key: NOT_SAME_KEY, value, updated_by: user.id },
        update: { value, updated_by: user.id },
      });
    });
    return res.status(200).json({ ok: true });
  } catch (err) {
    return fail(res, err);
  }
};

/**
 * POST /api/master-library/merge {kind, keep_id, merge_ids} — keep one spelling and fold the
 * others in: order rows get the kept spelling, field jobs move to the kept location, and the
 * merged names are deleted. One transaction.
 */
export const mergeEntries = async (req: Request, res: Response) => {
  try {
    const parsed = mergeSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const { kind, keep_id } = parsed.data;
    const mergeIds = [...new Set(parsed.data.merge_ids)].filter((id) => id !== keep_id);
    if (mergeIds.length === 0) return res.status(400).json({ message: "Pick at least one other spelling to fold in." });
    const user = req.user!;

    const result = await withAudit(user.id, async (tx) => {
      const found = await loadEntries(tx, kind, [keep_id, ...mergeIds]);
      const keep = found.find((e) => e.id === keep_id);
      const gone = found.filter((e) => e.id !== keep_id);
      if (!keep || gone.length !== mergeIds.length) {
        throw new HttpError(409, "Some of these names were changed or merged already. Reload and try again.");
      }
      gone.forEach(keepsTransport);

      // The kept spelling's own case variants on orders are tidied up as well.
      const from = [...new Set([keep, ...gone].map((e) => lowerKey(e.name)))];
      const rows = await rewriteNames(tx, kind, from, keep.name);
      const moved: Uses = { [NAME_COLUMN[kind].uses]: rows };

      if (kind === "CLIENT") {
        // Everything linked by id follows the kept client before the others go: orders and
        // quotations would block the delete, logins and recces would lose their client.
        const theirs = { where: { client_id: { in: mergeIds } }, data: { client_id: keep.id } };
        await tx.order.updateMany(theirs);
        await tx.quotation.updateMany(theirs);
        await tx.recce.updateMany(theirs);
        await tx.user.updateMany(theirs);
        await tx.clientAccessRequest.updateMany(theirs);
        await tx.clientTicket.updateMany(theirs);
        await tx.client.deleteMany({ where: { id: { in: mergeIds } } });
        // A code on a merged spelling is not lost when the kept one has none.
        const code = keep.code ? null : gone.find((g) => g.code)?.code;
        if (code) await tx.client.update({ where: { id: keep.id }, data: { code } });
      } else if (kind === "MEDIA") {
        await tx.media.deleteMany({ where: { id: { in: mergeIds } } });
      } else {
        // Both are ON DELETE RESTRICT, so jobs and custom job requests move before the areas go.
        await tx.customJobRequest.updateMany({ where: { area_id: { in: mergeIds } }, data: { area_id: keep.id } });
        moved.jobs = (await tx.workJob.updateMany({ where: { area_id: { in: mergeIds } }, data: { area_id: keep.id } })).count;
        await tx.area.deleteMany({ where: { id: { in: mergeIds } } });
        // Keeping a spelling still marked for review: take a reviewed one's locality.
        const reviewed = gone.find((g) => !g.needs_confirmation);
        const district = keep.district || gone.find((g) => g.district)?.district || null;
        const data: Prisma.AreaUpdateInput = {};
        if (keep.needs_confirmation && reviewed) Object.assign(data, { locality: reviewed.locality, needs_confirmation: false });
        if (district !== (keep.district ?? null)) data.district = district;
        if (Object.keys(data).length) await tx.area.update({ where: { id: keep.id }, data });
      }

      await audit(
        tx,
        user,
        kind,
        keep.id,
        "MERGE",
        { merged: gone.map((g) => ({ id: g.id, name: g.name })) },
        { kept: keep.name, moved } as Prisma.InputJsonValue,
      );
      const [kept] = await loadEntries(tx, kind, [keep.id]);
      return { kept: kept!, moved };
    });

    const usage = await usageOf(prisma, kind);
    return res.status(200).json({ kept: present(result.kept, usage(result.kept)), merged: mergeIds.length, moved: result.moved });
  } catch (err) {
    return fail(res, err);
  }
};

// ---------------------------------------------------------------------------
// Template, export, import
// ---------------------------------------------------------------------------

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** GET /api/master-library/template — the three sheets, headings and one example row each. */
export const masterTemplate = async (_req: Request, res: Response) => {
  try {
    res.setHeader("Content-Disposition", "attachment; filename=Master_Library_Template.xlsx");
    res.setHeader("Content-Type", XLSX_TYPE);
    return res.send(buildMasterWorkbook());
  } catch (err) {
    return fail(res, err);
  }
};

/** GET /api/master-library/export — every name, archived ones too, in the template's format. */
export const masterExport = async (req: Request, res: Response) => {
  try {
    const [clients, media, locations] = await Promise.all([
      prisma.client.findMany({
        select: { name: true, code: true, is_active: true, short_name: true, address: true, gstin: true, contact_person: true, contact_number: true, email: true, csm_name: true },
      }),
      prisma.media.findMany({ select: { name: true, is_active: true, hsn_code: true, standard_rate: true, rate_varies: true, per_piece: true, defaultMachine: { select: { name: true } }, machines: { select: { machine: { select: { name: true } } }, orderBy: { machine_id: "asc" } } } }),
      prisma.area.findMany({ select: { name: true, locality: true, district: true, state: true, needs_confirmation: true, is_active: true } }),
    ]);
    const buffer = buildMasterWorkbook({
      clients: clients.sort(byName),
      media: media.map((m) => ({ name: m.name, is_active: m.is_active, machine: [...new Set([m.defaultMachine?.name, ...m.machines.map((x) => x.machine.name)])].filter(Boolean).join(", ") || null, hsn_code: m.hsn_code, standard_rate: m.standard_rate == null || !req.user!.is_super_admin ? null : Number(m.standard_rate), rate_varies: m.rate_varies, per_piece: m.per_piece })).sort(byName),
      locations: locations.sort(byName),
    });
    const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    res.setHeader("Content-Disposition", `attachment; filename=Master_Library_${day}.xlsx`);
    res.setHeader("Content-Type", XLSX_TYPE);
    return res.send(buffer);
  } catch (err) {
    return fail(res, err);
  }
};

function uploadedFile(req: Request): Buffer {
  const buf = req.body;
  if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) {
    throw new HttpError(400, "No file received. Upload the .xlsx file as the request body.");
  }
  return buf;
}

async function planImport(db: Db, file: Buffer) {
  const { sheets, fileError } = parseMasterWorkbook(file);
  if (fileError) throw new HttpError(400, fileError);
  const plans: Partial<Record<MasterKind, SheetPlan>> = {};
  const machines = new Map((await db.machine.findMany({ select: { id: true, name: true } })).map((m) => [m.name.toLowerCase(), m]));
  for (const kind of MASTER_KINDS) {
    const sheet = sheets[kind];
    if (sheet.found && !sheet.problem) plans[kind] = planSheet(kind, sheet, await loadEntries(db, kind), { machines });
  }
  return { sheets, plans };
}

const MAX_LISTED = 500;

function importSummary({ sheets, plans }: Awaited<ReturnType<typeof planImport>>) {
  return MASTER_KINDS.map((kind) => {
    const plan = plans[kind];
    const changes = plan
      ? [
          ...plan.adds.map((a) => ({ row: a.row, name: a.name, action: "add" as const, detail: a.detail })),
          ...plan.updates.map((u) => ({ row: u.row, name: u.name, action: "update" as const, detail: u.detail })),
        ].sort((a, b) => a.row - b.row)
      : [];
    return {
      kind,
      sheet: SHEET_NAMES[kind],
      found: sheets[kind].found,
      problem: sheets[kind].problem ?? null,
      tab: sheets[kind].tab ?? null,
      header_row: sheets[kind].header_row ?? 1,
      add: plan?.adds.length ?? 0,
      update: plan?.updates.length ?? 0,
      unchanged: plan?.unchanged ?? 0,
      error_count: plan?.errors.length ?? 0,
      errors: (plan?.errors ?? []).slice(0, 200),
      changes: changes.slice(0, MAX_LISTED),
      more_changes: Math.max(0, changes.length - MAX_LISTED),
    };
  });
}

/** POST /api/master-library/import/preview — reads the file and saves nothing. */
export const previewMasterImport = async (req: Request, res: Response) => {
  try {
    const plan = await planImport(prisma, uploadedFile(req));
    return res.status(200).json({ sheets: importSummary(plan) });
  } catch (err) {
    return fail(res, err);
  }
};

/**
 * POST /api/master-library/import — the same file again, applied. It is planned afresh inside
 * the transaction, so it acts on the list as it is now, not as it was at preview. Nothing is
 * saved while a row has a problem (owner, 2026-12-25); nothing is deleted.
 */
export const applyMasterImport = async (req: Request, res: Response) => {
  try {
    const file = uploadedFile(req);
    const user = req.user!;
    let csmLink: Awaited<ReturnType<typeof linkCsmNames>> | null = null;
    const plan = await withAudit(user.id, async (tx) => {
      const plan = await planImport(tx, file);
      if (MASTER_KINDS.some((k) => plan.sheets[k].problem || plan.plans[k]?.errors.length)) {
        throw new HttpError(400, "Fix the rows with problems first. Nothing was saved.");
      }
      for (const kind of MASTER_KINDS) {
        const p = plan.plans[kind];
        if (!p || (p.adds.length === 0 && p.updates.length === 0)) continue;
        const adds = p.adds.map((a) => a.data);
        if (kind === "CLIENT") {
          // A new client without a code in the sheet takes the next SBDC number.
          const fresh = await nextClientCodes(tx, adds.filter((a) => !a.code).length, adds.map((a) => a.code ?? "").filter(Boolean));
          await tx.client.createMany({
            data: adds.map((a) => ({ name: a.name, code: a.code || fresh.shift()!, is_active: a.is_active, ...clientExtras(a) })),
          });
        } else if (kind === "MEDIA") {
          await tx.media.createMany({
            data: adds.map((a) => ({ name: a.name, is_active: a.is_active, default_machine_id: a.default_machine_ids?.[0], ...mediaColumns(a) })),
          });
          const several = adds.filter((a) => (a.default_machine_ids?.length ?? 0) > 1);
          const made = await tx.media.findMany({ where: { name: { in: several.map((a) => a.name) } }, select: { id: true, name: true } });
          const idOfName = new Map(made.map((m) => [m.name, m.id]));
          for (const a of several) await setMediaMachines(tx, idOfName.get(a.name)!, a.default_machine_ids!);
        }
        else {
          await tx.area.createMany({
            data: adds.map((a) => ({
              name: a.name,
              locality: a.locality ?? "LOCAL",
              district: a.district ?? null,
              state: a.state ?? null,
              needs_confirmation: a.needs_confirmation ?? true,
              is_active: a.is_active,
            })),
          });
        }
        for (const u of p.updates) {
          if (kind === "CLIENT") await tx.client.update({ where: { id: u.id }, data: { code: u.data.code, is_active: u.data.is_active, ...clientExtras(u.data) } });
          else if (kind === "MEDIA") {
            await tx.media.update({ where: { id: u.id }, data: { is_active: u.data.is_active, ...mediaColumns(u.data) } });
            if (u.data.default_machine_ids) await setMediaMachines(tx, u.id, u.data.default_machine_ids);
          }
          else await tx.area.update({ where: { id: u.id }, data: u.data });
        }
        if (kind === "MEDIA") await retireVaryingRates(tx, p.updates.filter((u) => u.data.rate_varies).map((u) => u.id), user.id);
        // Client sheet: link each client's CSM name to a CSM user (D8).
        if (kind === "CLIENT") csmLink = await linkCsmNames(tx, { name: { in: [...p.adds.map((a) => a.name), ...p.updates.map((u) => u.name)] } });
        await audit(tx, user, kind, 0, "IMPORT", null, {
          added: p.adds.slice(0, 200).map((a) => a.name),
          updated: p.updates.slice(0, 200).map((u) => ({ name: u.name, change: u.detail })),
          counts: { added: p.adds.length, updated: p.updates.length, errors: p.errors.length },
        });
      }
      return plan;
    });
    await refreshDrafts();
    return res.status(200).json({ applied: true, sheets: importSummary(plan), csm_link: csmLink });
  } catch (err) {
    return fail(res, err);
  }
};

// ---------------------------------------------------------------------------
// Name requests
// ---------------------------------------------------------------------------

const requestInclude = {
  requester: { select: { id: true, name: true } },
  decider: { select: { id: true, name: true } },
} as const;

/** The existing name a request matches: the same ignoring case, or the same once spaces and punctuation go. */
function matchOf(entries: Entry[], name: string): Entry | undefined {
  return entries.find((e) => lowerKey(e.name) === lowerKey(name)) ?? entries.find((e) => nameKey(e.name) === nameKey(name));
}

/** The name a new cash customer is saved under (utils/cash-customer), or the reason it cannot be. */
function cashName(listed: { name: string }[], name: string, d: { address?: string | null; contact_number?: string | null }): string {
  const found = cashClientName(listed, name, d.address ?? "", d.contact_number ?? "");
  if (found.problem) throw new HttpError(409, found.problem);
  return found.name;
}

interface CashAsk {
  name: string;
  address: string;
  contact_number: string;
  note?: string | null;
}
type CashAnswer =
  | { created: boolean; entry: Entry }
  | { created: boolean; waiting: Prisma.MasterNameRequestGetPayload<{ include: typeof requestInclude }>; area_request: { id: number; name: string; is_new: boolean } };

const detailsOf = (r: { details: Prisma.JsonValue }) => (r.details ?? {}) as { address?: string; contact_number?: string; is_cash?: boolean };

/**
 * A CSM's cash customer needs no approval (owner, 2026-12-29). With its area in the list it is made at
 * once and belongs to the CSM. With a new area, the area goes to the admin and the customer waits for
 * it. Sending the same one again gives the same answer. Null when only the admin can decide: the
 * customer is archived and not this CSM's.
 */
async function cashCustomerNow(tx: Db, user: { id: number; name: string; username: string }, ask: CashAsk): Promise<CashAnswer | null> {
  await oneAtATime(tx);
  const listed = await loadEntries(tx, "CLIENT");
  const pending = await tx.masterNameRequest.findMany({ where: { kind: "CLIENT", status: "PENDING" }, include: requestInclude });
  // Someone else's request counts too: two "Ravi Traders" may both be waiting.
  const name = cashName([...(listed as { name: string }[]), ...pending.map((p) => ({ name: p.name, contact_number: detailsOf(p).contact_number }))], ask.name, ask);
  const match = matchOf(listed, name) as (Entry & { is_cash: boolean; csm_user_id: number | null }) | undefined;
  if (match) {
    const mine = match.is_cash && match.csm_user_id === user.id;
    if (match.is_active) {
      if (mine) return { created: false, entry: match };
      throw new HttpError(409, `"${match.name}" is already in the list. Pick that one.`, { existing: match.name, can_compare: true });
    }
    if (!mine) return null;
    const entry = await restore(tx, "CLIENT", match.id);
    await audit(tx, user, "CLIENT", match.id, "UPDATE", { is_active: false }, { is_active: true, via: "cash customer" });
    return { created: false, entry };
  }

  const areas = await loadEntries(tx, "LOCATION");
  const area = matchOf(areas.filter((a) => a.is_active), ask.address);
  const asked = pending.find((p) => nameKey(p.name) === nameKey(name));
  const waitsFor = asked?.waits_for_id ? await tx.masterNameRequest.findUnique({ where: { id: asked.waits_for_id } }) : null;
  if (asked) {
    if (waitsFor && asked.requested_by === user.id) return { created: false, waiting: asked, area_request: { id: waitsFor.id, name: waitsFor.name, is_new: false } };
    throw new HttpError(409, `"${asked.name}" has already been asked for. The admin will add it soon.`, { existing_request: asked });
  }
  if (area) return { created: true, entry: await newCashCustomer(tx, user, { name, area: area.name, phone: ask.contact_number, csm_id: user.id }) };

  const areaName = properName(ask.address);
  if (areaName.length > 100) throw new HttpError(400, "An area name can be up to 100 letters.");
  const same = (await tx.masterNameRequest.findMany({ where: { kind: "LOCATION", status: "PENDING" } })).find((p) => nameKey(p.name) === nameKey(areaName));
  const area_request =
    same ?? (await tx.masterNameRequest.create({ data: { kind: "LOCATION", name: areaName, note: `For the cash customer "${name}".`, requested_by: user.id } }));
  const waiting = await tx.masterNameRequest.create({
    data: {
      kind: "CLIENT", name, note: ask.note ?? null, requested_by: user.id, waits_for_id: area_request.id,
      details: { is_cash: true, address: area_request.name, contact_number: ask.contact_number },
    },
    include: requestInclude,
  });
  return { created: true, waiting, area_request: { id: area_request.id, name: area_request.name, is_new: !same } };
}

async function newCashCustomer(tx: Db, user: { id: number; username: string }, c: { name: string; area: string; phone: string; csm_id?: number }, more: Prisma.InputJsonObject = {}) {
  const entry = await createEntry(tx, "CLIENT", { name: c.name, is_cash: true, address: c.area, contact_number: c.phone, ...(c.csm_id ? { csm_user_id: c.csm_id } : {}) });
  await audit(tx, user, "CLIENT", entry.id, "INSERT", null, { ...snapshot(entry), via: "cash customer", ...more });
  return entry;
}

/** The person, when they may still own a client: an active CSM. */
async function activeCsmId(tx: Db, id: number | null) {
  const u = id ? await tx.user.findUnique({ where: { id }, select: { id: true, role: true, extra_roles: true, is_active: true } }) : null;
  return u?.is_active && holdsRole(u, "CSM") ? u.id : undefined;
}

type WaitingCustomer = { id: number; name: string; requested_by: number | null; added: string | null };

/** The customers that waited for this area, made now that it is approved (owner, 2026-12-29). */
async function releaseCustomers(tx: Db, user: { id: number; username: string }, areaRequestId: number, area: string): Promise<WaitingCustomer[]> {
  const waiting = await tx.masterNameRequest.findMany({ where: { waits_for_id: areaRequestId, status: "PENDING" }, orderBy: { id: "asc" } });
  const out: WaitingCustomer[] = [];
  for (const r of waiting) {
    const listed = await loadEntries(tx, "CLIENT");
    const phone = detailsOf(r).contact_number ?? "";
    const free = cashClientName(listed, r.name, area, phone);
    if (free.problem) {
      // The name was taken by another customer meanwhile: the admin decides this one on its own.
      await tx.masterNameRequest.update({ where: { id: r.id }, data: { waits_for_id: null, details: { is_cash: true, address: area, contact_number: phone } } });
      out.push({ id: r.id, name: r.name, requested_by: r.requested_by, added: null });
      continue;
    }
    const match = matchOf(listed, free.name);
    const entry = match
      ? match.is_active ? match : await restore(tx, "CLIENT", match.id)
      : await newCashCustomer(tx, user, { name: free.name, area, phone, csm_id: await activeCsmId(tx, r.requested_by) }, { request_id: r.id });
    await tx.masterNameRequest.update({ where: { id: r.id }, data: { status: "APPROVED", decided_by: user.id, decided_at: new Date(), final_name: entry.name } });
    out.push({ id: r.id, name: r.name, requested_by: r.requested_by, added: entry.name });
  }
  return out;
}

/**
 * POST /api/master-library/requests {kind, name, note?} — a CSM, Operation Manager or Admin asks
 * for a name missing from a pick-list. Refused when the name is already there (the reply carries
 * the existing spelling) or someone has already asked for it.
 */
export const createNameRequest = async (req: Request, res: Response) => {
  try {
    const parsed = nameRequestSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const { kind, note } = parsed.data;
    let name = properName(parsed.data.name);
    if (kind === "LOCATION" && name.length > 100) return res.status(400).json({ message: "A location name can be up to 100 letters." });
    const user = req.user!;
    const details = requestDetailsSchema.safeParse(parsed.data.details ?? {});
    if (!details.success) return badInput(res, details.error);
    if (kind === "CLIENT") {
      const problem = newClientProblem(details.data);
      if (problem) return res.status(400).json({ message: problem });
    }
    if (kind === "LOCATION") {
      const problem = newLocationProblem(details.data);
      if (problem) return res.status(400).json({ message: problem });
    }

    if (kind === "CLIENT" && details.data.is_cash && user.role === "CSM" && !parsed.data.compare) {
      const phone = indianMobile(details.data.contact_number);
      if (!phone) return res.status(400).json({ message: "Type a 10-digit Indian mobile number." });
      const answer = await withAudit(user.id, (tx) => cashCustomerNow(tx, user, { name, address: details.data.address!, contact_number: phone, note }));
      if (answer && "entry" in answer) {
        await refreshDrafts();
        return res.status(answer.created ? 201 : 200).json({ client: { id: answer.entry.id, name: answer.entry.name }, created: answer.created });
      }
      if (answer) {
        const area = answer.area_request;
        if (area.is_new) await notifyNameRequested({ id: area.id, kind: "LOCATION", name: area.name, by: user.name, by_id: user.id, details: {}, note: `The cash customer "${answer.waiting.name}" waits for it.` }).catch((e) => console.error("Name request notification failed:", e));
        await refreshDrafts();
        return res.status(answer.created ? 201 : 200).json({ request: answer.waiting, waits_for: area.name });
      }
    }

    const listed = await loadEntries(prisma, kind);
    const pending = await prisma.masterNameRequest.findMany({ where: { kind, status: "PENDING" }, include: requestInclude });
    if (kind === "CLIENT" && details.data.is_cash && !parsed.data.compare) {
      // Someone else's request counts too: two "Ravi Traders" may both be waiting.
      const waiting = pending.map((p) => ({ name: p.name, contact_number: (p.details as { contact_number?: string } | null)?.contact_number }));
      name = cashName([...(listed as { name: string }[]), ...waiting], name, details.data);
    }
    const match = matchOf(listed, name);
    // An archived name may be asked for: approving it brings it back.
    // A client that is there may still be sent with new details, for the admin to compare (2026-12-28).
    const compare = kind === "CLIENT" && !!match && !!parsed.data.compare;
    if (match?.is_active && !compare) {
      return res.status(409).json({ message: `"${match.name}" is already in the list. Pick that one.`, existing: match.name, can_compare: kind === "CLIENT" });
    }
    const asked = pending.find((p) => nameKey(p.name) === nameKey(name));
    if (asked) {
      return res.status(409).json({
        message: `"${asked.name}" has already been asked for. The admin will add it soon.`,
        existing_request: asked,
      });
    }

    const request = await prisma.masterNameRequest.create({
      data: {
        kind,
        name,
        note: note ?? null,
        requested_by: user.id,
        same_as_id: kind === "CLIENT" ? (match?.id ?? null) : null,
        details: Object.keys(details.data).length ? (details.data as Prisma.InputJsonValue) : Prisma.DbNull,
      },
      include: requestInclude,
    });
    await notifyNameRequested({ id: request.id, kind, name, by: user.name, by_id: user.id, details: details.data, note }).catch((e) => console.error("Name request notification failed:", e));
    // Drafts show the name as asked for.
    await refreshDrafts();
    return res.status(201).json({ request });
  } catch (err) {
    return fail(res, err);
  }
};

/** GET /api/master-library/requests ?status=PENDING|APPROVED|REJECTED — the Admin sees all, anyone else their own. */
export const listNameRequests = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const status = String(req.query.status ?? "");
    const where: Prisma.MasterNameRequestWhereInput = {
      ...(user.role === "ADMIN" ? {} : { requested_by: user.id }),
      ...(["PENDING", "APPROVED", "REJECTED"].includes(status) ? { status: status as "PENDING" } : {}),
      // A customer waiting for its area is decided with the area, so it is no approval of its own.
      ...(user.role === "ADMIN" ? { NOT: { status: "PENDING", waits_for_id: { not: null } } } : {}),
    };
    const [requests, pending] = await Promise.all([
      prisma.masterNameRequest.findMany({ where, include: requestInclude, orderBy: { created_at: "desc" }, take: 300 }),
      prisma.masterNameRequest.count({ where: { ...where, status: "PENDING", waits_for_id: null } }),
    ]);
    const open = requests.filter((r) => r.kind === "LOCATION" && r.status === "PENDING").map((r) => r.id);
    const customers = open.length
      ? await prisma.masterNameRequest.findMany({ where: { waits_for_id: { in: open }, status: "PENDING", ...(user.role === "ADMIN" ? {} : { requested_by: user.id }) }, select: { name: true, waits_for_id: true } })
      : [];
    return res.status(200).json({ requests: requests.map((r) => ({ ...r, customers: customers.filter((c) => c.waits_for_id === r.id).map((c) => c.name) })), pending });
  } catch (err) {
    return fail(res, err);
  }
};

async function pendingRequest(tx: Db, id: number) {
  const request = await tx.masterNameRequest.findUnique({ where: { id } });
  if (!request) throw new HttpError(404, "Request not found.");
  if (request.status !== "PENDING") throw new HttpError(409, "This request was already decided.");
  if (request.waits_for_id) throw new HttpError(409, "This customer waits for its area. Decide the area, and the customer follows.");
  return request;
}

/**
 * POST /api/master-library/requests/:id/approve {name?, code?, locality?, district?} — adds the
 * name (the admin may correct the spelling). If the name is already in the list, nothing new is
 * added: an archived one is brought back.
 */
export const approveNameRequest = async (req: Request, res: Response) => {
  try {
    const id = idOf(req);
    const parsed = approveRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) return badInput(res, parsed.error);
    const d = parsed.data;
    const user = req.user!;

    const result = await withAudit(user.id, async (tx) => {
      await oneAtATime(tx);
      const request = await pendingRequest(tx, id);
      const kind = request.kind as MasterKind;
      let name = properName(d.name ?? request.name);
      if (kind === "LOCATION" && name.length > 100) throw new HttpError(400, "A location name can be up to 100 letters.");

      const listed = await loadEntries(tx, kind);
      const same = kind === "CLIENT" && d.same_as_id ? listed.find((e) => e.id === d.same_as_id) : undefined;
      if (d.same_as_id && !same) throw new HttpError(409, "That client is no longer in the list. Reload and compare again.");
      // What the CSM filled in, with the admin's corrections on top.
      const asked = requestDetailsSchema.safeParse(request.details ?? {});
      const base: Partial<z.infer<typeof requestDetailsSchema>> = asked.success ? asked.data : {};
      const pick = <K extends keyof typeof d>(k: K) => (d[k] !== undefined ? d[k] : (base as Record<string, unknown>)[k as string]);
      const cash = kind === "CLIENT" && pick("is_cash") === true;
      if (cash && !same) {
        const about = { is_cash: true, address: pick("address") as string | null, contact_number: pick("contact_number") as string | null };
        const problem = newClientProblem(about);
        if (problem) throw new HttpError(400, problem);
        name = cashName(listed, name, about);
      }
      const match = same ?? matchOf(listed, name);
      let entry: Entry;
      if (same) {
        entry = await takeDetails(tx, user, same, request, d);
      } else if (match) {
        entry = match.is_active ? match : await restore(tx, kind, match.id);
        if (!match.is_active && kind !== "LOCATION") {
          await audit(tx, user, kind, match.id, "UPDATE", { is_active: false }, { is_active: true, via: "name request" });
        }
      } else {
        if (kind === "CLIENT") await assertCodeFree(tx, d.code);
        if (kind === "CLIENT" && !cash) {
          const problem = newClientProblem({
            short_name: pick("short_name") as string | null,
            address: pick("address") as string | null,
            gstin: pick("gstin") as string | null,
            contact_person: pick("contact_person") as string | null,
            contact_number: pick("contact_number") as string | null,
            email: pick("email") as string | null,
          });
          if (problem) throw new HttpError(400, problem);
        }
        if (kind === "LOCATION") {
          const problem = newLocationProblem({
            locality: pick("locality") as string | null,
            district: pick("district") as string | null,
            state: pick("state") as string | null,
          });
          if (problem) throw new HttpError(400, problem);
        }
        // The Super Admin gives a new line item its standard rate (owner, 2026-12-29).
        if (kind === "MEDIA" && user.is_super_admin && !d.rate_varies && d.standard_rate == null) {
          throw new HttpError(400, "Enter the minimum (standard) rate. Type 1 when it has no fixed rate.");
        }
        // A cash customer belongs to the CSM who asked for it, unless another is named.
        const asker = cash && !pick("csm_name") ? await activeCsmId(tx, request.requested_by) : undefined;
        entry = await createEntry(tx, kind, {
          name,
          code: d.code,
          ...(cash ? { is_cash: true } : {}),
          ...(asker ? { csm_user_id: asker } : {}),
          locality: pick("locality") as Locality | undefined,
          district: pick("district") as string | null | undefined,
          state: pick("state") as string | null | undefined,
          // Requests sent before a line item could have several machines carry one id.
          default_machine_ids: machinesAsked({ ids: d.machine_ids, id: d.machine_id }) ?? machinesAsked({ ids: base.machine_ids, id: base.machine_id }),
          hsn_code: pick("hsn_code") as string | null | undefined,
          // Only the Super Admin sets a minimum rate.
          standard_rate: req.user!.is_super_admin ? d.standard_rate : undefined,
          rate_varies: d.rate_varies,
          payment_no_limit: d.payment_no_limit,
          per_piece: d.per_piece,
          short_name: pick("short_name") as string | null | undefined,
          address: pick("address") as string | null | undefined,
          gstin: pick("gstin") as string | null | undefined,
          contact_person: pick("contact_person") as string | null | undefined,
          contact_number: pick("contact_number") as string | null | undefined,
          email: pick("email") as string | null | undefined,
          csm_name: pick("csm_name") as string | null | undefined,
        });
        await audit(tx, user, kind, entry.id, "INSERT", null, { name: entry.name, via: "name request", request_id: request.id });
        if (kind === "MEDIA" && user.is_super_admin && d.production_rate != null) {
          await tx.productionRate.create({ data: { media_id: entry.id, rate: d.production_rate, per_piece: !!d.per_piece, effective_from: new Date(`${todayIst()}T00:00:00Z`), created_by: user.id } });
        }
      }
      const updated = await tx.masterNameRequest.update({
        where: { id },
        data: { status: "APPROVED", decided_by: user.id, decided_at: new Date(), final_name: entry.name },
        include: requestInclude,
      });
      const customers = kind === "LOCATION" ? await releaseCustomers(tx, user, id, entry.name) : [];
      return { request: updated, entry, existed: !!match, customers };
    });

    // A new client with an email address gets the welcome email.
    if (!result.existed && result.request.kind === "CLIENT" && (result.entry as { email?: string | null }).email) {
      const c = result.entry as { name: string; code?: string | null; email?: string | null; contact_person?: string | null };
      sendClientWelcomeEmail(c.email!, c.name, c.contact_person ?? null, c.code ?? null).catch((e) => console.error("Welcome email failed:", e));
    }
    for (const c of result.customers) {
      if (c.added && c.requested_by) {
        await notifyNameRequestDecided(c.requested_by, { approved: true, kind: "CLIENT", asked: c.name, added: c.added }).catch((e) => console.error("Name request notification failed:", e));
      } else if (!c.added && c.requested_by) {
        const by = await prisma.user.findUnique({ where: { id: c.requested_by }, select: { name: true } });
        await notifyNameRequested({ id: c.id, kind: "CLIENT", name: c.name, by: by?.name ?? "A CSM", by_id: c.requested_by, details: {} }).catch((e) => console.error("Name request notification failed:", e));
      }
    }
    // The CSM hears of the customer, not of its area as well.
    if (result.request.requested_by && !result.customers.some((c) => c.added && c.requested_by === result.request.requested_by)) {
      await notifyNameRequestDecided(result.request.requested_by, {
        approved: true,
        kind: result.request.kind as MasterKind,
        asked: result.request.name,
        added: result.entry.name,
      }).catch((e) => console.error("Name request notification failed:", e));
    }
    // Uploads that waited for this name go on (2026-12-22).
    await refreshDrafts();
    return res.status(200).json(result);
  } catch (err) {
    return fail(res, err);
  }
};

/**
 * A request for a client that is already in the list (owner, 2026-12-28): the fields the approver
 * picked replace the client's own, the rest stay. A new name moves its orders with it, as an edit does.
 */
async function takeDetails(
  tx: Db,
  user: { id: number; username: string },
  client: Entry,
  request: { id: number; name: string; details: Prisma.JsonValue },
  d: z.infer<typeof approveRequestSchema>,
): Promise<Entry> {
  const take = new Set(d.take ?? []);
  const asked = requestDetailsSchema.safeParse(request.details ?? {});
  // The approver may have corrected a value before taking it.
  const from: Record<string, unknown> = { ...(asked.success ? asked.data : {}), ...Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)) };
  const data: Record<string, unknown> = {};
  for (const k of CLIENT_EXTRA) {
    if (!take.has(k)) continue;
    const v = from[k];
    // An empty answer never wipes what the client has.
    if (v == null || v === "") continue;
    data[k] = v;
  }
  if (typeof data.csm_name === "string") Object.assign(data, await resolveCsmIds(tx, { csm_name: data.csm_name }));
  const name = take.has("name") ? properName(d.name ?? request.name) : client.name;
  const renamed = name !== client.name;
  if (renamed) assertNameFree(await loadEntries(tx, "CLIENT"), name, client.id);
  const updated = await tx.client.update({ where: { id: client.id }, data: { ...data, name, is_active: true }, select: CLIENT_SELECT });
  const moved = renamed ? await rewriteNames(tx, "CLIENT", [lowerKey(client.name)], name) : 0;
  await audit(tx, user, "CLIENT", client.id, renamed ? "RENAME" : "UPDATE", snapshot(client), {
    ...snapshot(updated),
    ...(renamed ? { rows_renamed: moved } : {}),
    via: "name request",
    request_id: request.id,
    taken: [...take],
  });
  return updated;
}

async function restore(tx: Db, kind: MasterKind, id: number): Promise<Entry> {
  if (kind === "CLIENT") {
    return tx.client.update({ where: { id }, data: { is_active: true }, select: CLIENT_SELECT });
  }
  if (kind === "MEDIA") {
    return withDefaultMachines(await tx.media.update({ where: { id }, data: { is_active: true }, select: MEDIA_SELECT }));
  }
  return tx.area.update({
    where: { id },
    data: { is_active: true },
    select: AREA_SELECT,
  });
}

/** POST /api/master-library/requests/:id/reject {reason} */
export const rejectNameRequest = async (req: Request, res: Response) => {
  try {
    const id = idOf(req);
    const parsed = rejectRequestSchema.safeParse(req.body);
    if (!parsed.success) return badInput(res, parsed.error);
    const user = req.user!;

    const { request, customers } = await prisma.$transaction(async (tx) => {
      await oneAtATime(tx);
      await pendingRequest(tx, id);
      const decided = { status: "REJECTED" as const, decided_by: user.id, decided_at: new Date(), reject_reason: parsed.data.reason };
      const request = await tx.masterNameRequest.update({ where: { id }, data: decided, include: requestInclude });
      // The customers that waited for this area are turned down with it, for the same reason.
      const customers = await tx.masterNameRequest.findMany({ where: { waits_for_id: id, status: "PENDING" }, select: { id: true, name: true, kind: true, requested_by: true } });
      if (customers.length) await tx.masterNameRequest.updateMany({ where: { id: { in: customers.map((c) => c.id) } }, data: decided });
      return { request, customers };
    });
    // The CSM hears of the customer, not of its area as well.
    const told = [...customers, ...(customers.some((c) => c.requested_by === request.requested_by) ? [] : [request])];
    for (const r of told) {
      if (!r.requested_by) continue;
      await notifyNameRequestDecided(r.requested_by, {
        approved: false,
        kind: r.kind as MasterKind,
        asked: r.name,
        reason: parsed.data.reason,
      }).catch((e) => console.error("Name request notification failed:", e));
    }
    await refreshDrafts();
    return res.status(200).json({ request });
  } catch (err) {
    return fail(res, err);
  }
};

const confirmLocationsSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(500),
  locality: z.enum(["LOCAL", "NON_LOCAL"]),
  district: z.string().trim().max(80).optional().nullable(),
  state: z.string().trim().max(80).optional().nullable(),
});

/**
 * POST /api/master-library/locations/confirm {ids, locality, district?, state?} — the admin
 * confirms many flagged locations at once (Approvals inbox, 2026-12-20). District and state are
 * set only where given; a location keeps its own otherwise. None is confirmed without both
 * (owner, 2026-12-22).
 */
export const confirmLocations = async (req: Request, res: Response) => {
  const parsed = confirmLocationsSchema.safeParse(req.body ?? {});
  if (!parsed.success) return badInput(res, parsed.error);
  const { ids, locality, district, state } = parsed.data;
  try {
    const user = req.user!;
    const done = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const rows = await tx.area.findMany({ where: { id: { in: ids }, needs_confirmation: true }, select: AREA_SELECT });
      const bare = rows.find((a) => !(district || a.district) || !(state || a.state));
      if (bare) throw new HttpError(400, `Enter the district and state for ${bare.name}.`);
      for (const a of rows) {
        const data = { locality, needs_confirmation: false, ...(district ? { district } : {}), ...(state ? { state } : {}) };
        await tx.area.update({ where: { id: a.id }, data });
        await audit(tx, user, "LOCATION", a.id, "UPDATE", { locality: a.locality, district: a.district, state: a.state, needs_confirmation: true }, data);
      }
      return rows.length;
    });
    return res.json({ confirmed: done });
  } catch (err) {
    return fail(res, err);
  }
};
