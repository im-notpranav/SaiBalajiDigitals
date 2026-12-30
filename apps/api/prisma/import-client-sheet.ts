/**
 * Loads the owner's client sheet of 2026-12-20 ("Clients (fixed)" and "CSM map" tabs) into the
 * client list. Without --apply it only checks: the database is opened READ ONLY and a report
 * workbook says what would change. With --apply it makes every change in one transaction, so
 * either all of it is saved or none of it.
 *
 *   npm run import:clients -w @sb-oms/api -- "C:\path\client-data-fixed.xlsx"            (check)
 *   npm run import:clients -w @sb-oms/api -- "C:\path\client-data-fixed.xlsx" --apply    (writes)
 *   ... [--out "C:\path\report.xlsx"]
 *
 * The database is DATABASE_URL (apps/api/.env locally; /etc/sbd/api.env on the server).
 *
 * Rules (owner, 2026-12-20):
 *  - A sheet row is matched to an existing client by name, then by name with "Private Limited" /
 *    "Pvt Ltd" and punctuation ignored, then by old code, GSTIN or short name (those three only
 *    with a similar name, and listed for a check by hand). Unmatched rows are added.
 *  - A matched client takes the sheet's code, name, short name, contacts, address, GSTIN, CSM,
 *    house flag and status. A blank cell in the sheet keeps what the client already has.
 *  - House clients have no CSM and no backup CSM.
 *  - A client the sheet marks Inactive stays Active while it has an open order.
 *  - A client not in the sheet that is in use (orders, quotations, recces, rates or client
 *    logins) stays active and gets the next codes after the sheet's, A-Z by name. "Cash Customer"
 *    becomes a house client. A client not in the sheet and not used anywhere is archived and its
 *    code moved aside to OLD-<code>.
 *  - A renamed client's name is changed on its orders, order-block exceptions, lump-sum requests
 *    and day-sheet entries. Quotations and recces keep the name they were made under.
 *  - Each CSM who gains or loses clients gets one notification listing them.
 *  - Every changed or added client gets an audit-log row.
 *
 * Report tabs: Summary, Problems, Matched, New, Not in sheet, Orders.
 */
import * as xlsx from "xlsx";
import { dirname, join } from "node:path";
import type { Prisma } from "@prisma/client";
import { cleanCode } from "../src/utils/master-names";

type Row = Record<string, unknown>;
type Problem = { Severity: "Error" | "Warning" | "Info"; Where: string; Problem: string };

const text = (v: unknown) => (v == null ? "" : String(v).replace(/\s+/g, " ").trim());
const digits = (v: unknown) => text(v).replace(/\D/g, "");
const lower = (v: unknown) => text(v).toLowerCase();

/** Name for matching: case, punctuation and "Private Limited" / "Pvt Ltd" spellings ignored. */
function norm(v: unknown): string {
  return lower(v)
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\bprivate\b/g, "pvt")
    .replace(/\blimited\b/g, "ltd")
    .replace(/\s+/g, " ")
    .trim();
}
const STOP = new Set(["pvt", "ltd", "llp", "opc", "india", "and", "the", "of", "co", "company"]);
const tokens = (v: unknown) => new Set(norm(v).split(" ").filter((t) => t && !STOP.has(t)));
function similarity(a: unknown, b: unknown): number {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return both / (x.size + y.size - both);
}

type SheetClient = {
  row: number;
  code: string;
  oldCode: string;
  name: string;
  shortName: string;
  contactPerson: string;
  contactNumber: string;
  email: string;
  ccEmails: string;
  address: string;
  gstin: string;
  isHouse: boolean;
  csmSheet: string;
  csmUserId: number | null;
  isActive: boolean;
  check: string;
};

function readSheet(path: string, problems: Problem[]): SheetClient[] {
  const wb = xlsx.readFile(path);
  const clientsTab = wb.Sheets["Clients (fixed)"];
  const csmTab = wb.Sheets["CSM map"];
  if (!clientsTab) throw new Error('The workbook has no "Clients (fixed)" tab.');
  if (!csmTab) throw new Error('The workbook has no "CSM map" tab.');

  const csmIds = new Map<string, number>();
  for (const r of xlsx.utils.sheet_to_json<Row>(csmTab)) {
    const id = Number(r["User id"]);
    if (Number.isInteger(id) && id > 0) csmIds.set(text(r["CSM in sheet"]), id);
  }

  return xlsx.utils.sheet_to_json<Row>(clientsTab).map((r, i) => {
    const isHouse = lower(r["House Client"]) === "yes";
    const csmSheet = text(r["CSM (sheet)"]);
    const csmUserId = isHouse ? null : (csmIds.get(csmSheet) ?? null);
    const c: SheetClient = {
      row: i + 2,
      code: cleanCode(r["Code"]),
      oldCode: cleanCode(r["Old Code"]),
      name: text(r["Client Name"]),
      shortName: text(r["Short Name"]),
      contactPerson: text(r["Contact Person"]),
      contactNumber: digits(r["Contact Number"]),
      email: text(r["Email"]),
      ccEmails: text(r["CC Emails"]),
      address: text(r["Address"]),
      gstin: text(r["GSTIN"]).toUpperCase(),
      isHouse,
      csmSheet,
      csmUserId,
      isActive: lower(r["Status"]) !== "inactive",
      check: text(r["Check"]),
    };
    const where = `Sheet row ${c.row} ${c.code} ${c.name}`;
    if (!c.code) problems.push({ Severity: "Error", Where: where, Problem: "No code." });
    if (!c.name) problems.push({ Severity: "Error", Where: where, Problem: "No client name." });
    if (!c.shortName) problems.push({ Severity: "Error", Where: where, Problem: "No short name." });
    if (!isHouse && csmUserId == null) problems.push({ Severity: "Error", Where: where, Problem: `CSM "${csmSheet}" has no user id in the CSM map tab.` });
    if (c.gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(c.gstin)) problems.push({ Severity: "Warning", Where: where, Problem: `GSTIN ${c.gstin} is not in the usual 15-character form.` });
    if (c.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email)) problems.push({ Severity: "Warning", Where: where, Problem: `Email "${c.email}" does not look valid.` });
    if (c.contactNumber && c.contactNumber.length !== 10) problems.push({ Severity: "Warning", Where: where, Problem: `Contact number ${c.contactNumber} is not 10 digits.` });
    if (c.check) problems.push({ Severity: "Info", Where: where, Problem: `Flagged in the sheet: ${c.check}` });
    return c;
  });
}

function sheetDuplicates(rows: SheetClient[], problems: Problem[]) {
  const by = (label: string, key: (c: SheetClient) => string, severity: Problem["Severity"]) => {
    const seen = new Map<string, SheetClient[]>();
    for (const c of rows) {
      const k = key(c);
      if (!k) continue;
      seen.set(k, [...(seen.get(k) ?? []), c]);
    }
    for (const list of seen.values()) {
      if (list.length < 2) continue;
      problems.push({ Severity: severity, Where: list.map((c) => `${c.code} ${c.name}`).join(" / "), Problem: `Same ${label} in the sheet.` });
    }
  };
  by("code", (c) => c.code.toUpperCase(), "Error");
  by("client name", (c) => c.name.toLowerCase(), "Error");
  by("short name", (c) => c.shortName.toLowerCase(), "Warning");
}

/** Reads everything the plan needs. Runs inside the caller's transaction. */
async function load(tx: Prisma.TransactionClient) {
  const [clients, users, orderNames, openNames] = await Promise.all([
    tx.client.findMany({
      orderBy: { id: "asc" },
      select: {
        id: true, code: true, name: true, short_name: true, contact_person: true, contact_number: true, email: true,
        cc_emails: true, address: true, gstin: true, is_house: true, is_active: true,
        // The sheet is head office's: its CSM column is the default branch's.
        branchCsms: { where: { branch: { is_default: true } }, select: { csm_user_id: true, backup_csm_user_id: true } },
        _count: { select: { rateCards: true, recces: true, quotations: true, logins: true } },
      },
    }),
    tx.user.findMany({ select: { id: true, name: true, role: true, extra_roles: true, is_active: true, deleted_at: true } }),
    tx.order.groupBy({ by: ["client_name"], _count: { _all: true } }),
    tx.order.groupBy({ by: ["client_name"], where: { status: { not: "Completed" } }, _count: { _all: true } }),
  ]);
  return {
    clients: clients.map(({ branchCsms, ...c }) => ({ ...c, csm_user_id: branchCsms[0]?.csm_user_id ?? null, backup_csm_user_id: branchCsms[0]?.backup_csm_user_id ?? null })),
    users, orderNames, openNames,
  };
}
type Loaded = Awaited<ReturnType<typeof load>>;
type DbClient = Loaded["clients"][number];

/** What the client row will hold after the import (only the fields the import sets). */
type Target = {
  code: string;
  name: string;
  short_name: string | null;
  contact_person: string | null;
  contact_number: string | null;
  email: string | null;
  cc_emails: string | null;
  address: string | null;
  gstin: string | null;
  csm_user_id: number | null;
  backup_csm_user_id: number | null;
  is_house: boolean;
  is_active: boolean;
};

function plan(sheet: SheetClient[], data: Loaded, problems: Problem[]) {
  const { clients, users, orderNames, openNames } = data;
  const userById = new Map(users.map((u) => [u.id, u]));
  const csmName = (id: number | null) => (id == null ? "(none)" : (userById.get(id)?.name ?? `user ${id}`));

  // CSM logins named in the CSM map must exist, be active and hold the CSM role.
  for (const id of new Set(sheet.map((c) => c.csmUserId).filter((v): v is number => v != null))) {
    const u = userById.get(id);
    const used = sheet.filter((c) => c.csmUserId === id);
    const where = `CSM "${used[0]?.csmSheet}" -> user ${id} (${used.length} clients)`;
    if (!u) problems.push({ Severity: "Error", Where: where, Problem: "No user with this id in the database." });
    else if (u.deleted_at || !u.is_active) problems.push({ Severity: "Error", Where: where, Problem: `${u.name} is not an active user.` });
    else if (u.role !== "CSM" && !u.extra_roles.includes("CSM")) problems.push({ Severity: "Error", Where: where, Problem: `${u.name} is not a CSM (role ${u.role}).` });
  }

  // ---- Match sheet rows to clients. Stronger rules run first over every row, so a weak match
  // never takes a client that a later row matches by name.
  const match = new Map<SheetClient, { db: DbClient; how: string; review: boolean }>();
  const taken = new Set<number>();
  const free = () => clients.filter((d) => !taken.has(d.id));
  const passes: [string, boolean, (c: SheetClient, d: DbClient[]) => DbClient | undefined][] = [
    ["Same name", false, (c, d) => d.find((x) => lower(x.name) === lower(c.name))],
    ["Same name, spelling differs", false, (c, d) => d.find((x) => norm(x.name) === norm(c.name))],
    ["Old code + similar name", true, (c, d) => d.find((x) => c.oldCode && lower(x.code) === lower(c.oldCode) && similarity(x.name, c.name) >= 0.5)],
    ["Same GSTIN + similar name", true, (c, d) => {
      if (!c.gstin) return undefined;
      const hits = d.filter((x) => text(x.gstin).toUpperCase() === c.gstin && similarity(x.name, c.name) >= 0.34);
      return hits.length === 1 ? hits[0] : undefined;
    }],
    ["Same short name", true, (c, d) => {
      const hits = d.filter((x) => x.short_name && lower(x.short_name) === lower(c.shortName));
      return hits.length === 1 ? hits[0] : undefined;
    }],
  ];
  for (const [how, review, find] of passes) {
    for (const c of sheet) {
      if (match.has(c)) continue;
      const db = find(c, free());
      if (db) {
        match.set(c, { db, how, review });
        taken.add(db.id);
      }
    }
  }
  const sheetByDbId = new Map([...match].map(([c, m]) => [m.db.id, c]));

  // ---- Order counts by client name (lookups in the app ignore case).
  const ordersByName = new Map<string, number>();
  const openByName = new Map<string, number>();
  for (const o of orderNames) ordersByName.set(lower(o.client_name), (ordersByName.get(lower(o.client_name)) ?? 0) + o._count._all);
  for (const o of openNames) openByName.set(lower(o.client_name), (openByName.get(lower(o.client_name)) ?? 0) + o._count._all);
  const ordersOf = (name: string) => ordersByName.get(lower(name)) ?? 0;
  const openOf = (name: string) => openByName.get(lower(name)) ?? 0;

  const keep = (sheetValue: string, dbValue: string | null) => sheetValue || dbValue || null;

  // ---- Matched clients: the row they will become.
  const updates: { db: DbClient; sheet: SheetClient; target: Target; how: string; review: boolean; changes: string[] }[] = [];
  for (const c of sheet) {
    const m = match.get(c);
    if (!m) continue;
    const d = m.db;
    let isActive = c.isActive;
    if (!isActive && openOf(d.name) > 0) {
      isActive = true;
      problems.push({ Severity: "Info", Where: `${c.code} ${c.name}`, Problem: `Inactive in the sheet but has ${openOf(d.name)} open orders: stays Active.` });
    }
    const target: Target = {
      code: c.code,
      name: c.name,
      short_name: keep(c.shortName, d.short_name),
      contact_person: keep(c.contactPerson, d.contact_person),
      contact_number: keep(c.contactNumber, d.contact_number),
      email: keep(c.email, d.email),
      cc_emails: keep(c.ccEmails, d.cc_emails),
      address: keep(c.address, d.address),
      gstin: keep(c.gstin, d.gstin),
      csm_user_id: c.isHouse ? null : c.csmUserId,
      backup_csm_user_id: c.isHouse ? null : d.backup_csm_user_id,
      is_house: c.isHouse,
      is_active: isActive,
    };
    updates.push({ db: d, sheet: c, target, how: m.how, review: m.review, changes: diff(d, target, csmName) });
    if (m.review) {
      problems.push({ Severity: "Warning", Where: `${c.code} ${c.name}`, Problem: `Matched to client ${d.id} "${d.name}" only by ${m.how.toLowerCase()}. Confirm it is the same client.` });
    }
  }

  // ---- New clients.
  const unmatched = free();
  const nearest = (name: string, pool: { name: string }[]) => {
    let best: { name: string; score: number } | null = null;
    for (const p of pool) {
      const score = similarity(name, p.name);
      if (score >= 0.34 && (!best || score > best.score)) best = { name: p.name, score };
    }
    return best;
  };
  const creates: { sheet: SheetClient; target: Target; near: { name: string; score: number } | null }[] = sheet
    .filter((c) => !match.has(c))
    .map((c) => {
      const near = nearest(c.name, unmatched);
      if (near) problems.push({ Severity: "Warning", Where: `${c.code} ${c.name}`, Problem: `Would be added as new, but client "${near.name}" is not in the sheet and looks similar. Same client?` });
      return {
        sheet: c,
        near,
        target: {
          code: c.code, name: c.name, short_name: c.shortName || null, contact_person: c.contactPerson || null,
          contact_number: c.contactNumber || null, email: c.email || null, cc_emails: c.ccEmails || null, address: c.address || null,
          gstin: c.gstin || null, csm_user_id: c.isHouse ? null : c.csmUserId, backup_csm_user_id: null, is_house: c.isHouse, is_active: c.isActive,
        },
      };
    });

  // ---- Clients not in the sheet: in use ones stay (next codes, A-Z); unused ones are archived.
  const inUse = (d: DbClient) => ordersOf(d.name) + d._count.quotations + d._count.recces + d._count.rateCards + d._count.logins;
  const lastNo = Math.max(0, ...sheet.map((c) => Number(c.code.replace(/\D/g, "")) || 0));
  const prefix = sheet.find((c) => /^[A-Z]+\d+$/i.test(c.code))?.code.replace(/\d+$/, "") ?? "SBDC";
  const width = sheet.find((c) => /\d+$/.test(c.code))?.code.match(/\d+$/)![0].length ?? 3;
  const keptAside = unmatched
    .filter((d) => inUse(d) > 0)
    .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
    .map((d, i) => {
      const cash = lower(d.name) === "cash customer";
      const target: Target = {
        code: `${prefix}${String(lastNo + i + 1).padStart(width, "0")}`,
        name: d.name, short_name: d.short_name, contact_person: d.contact_person, contact_number: d.contact_number,
        email: d.email, cc_emails: d.cc_emails, address: d.address, gstin: d.gstin,
        csm_user_id: cash ? null : d.csm_user_id, backup_csm_user_id: cash ? null : d.backup_csm_user_id,
        is_house: cash || d.is_house, is_active: true,
      };
      problems.push({
        Severity: "Info",
        Where: `Client ${d.id} ${d.name}`,
        Problem: `Not in the sheet but in use (${ordersOf(d.name)} orders, ${d._count.quotations} quotations, ${d._count.recces} recces, ${d._count.rateCards} rates, ${d._count.logins} logins): stays active as ${target.code}${cash ? ", house client" : ""}.`,
      });
      return { db: d, target, changes: diff(d, target, csmName) };
    });
  const allCodes = new Set(clients.map((d) => lower(d.code)).filter(Boolean));
  const archived = unmatched
    .filter((d) => inUse(d) === 0)
    .map((d) => {
      // Already moved aside by an earlier run: keep it.
      let code: string | null = !d.code || /^OLD-/i.test(d.code) ? d.code : `OLD-${d.code}`;
      if (code && code !== d.code && allCodes.has(lower(code))) code = `${code}-${d.id}`;
      const target: Target = {
        code: code as string, name: d.name, short_name: d.short_name, contact_person: d.contact_person, contact_number: d.contact_number,
        email: d.email, cc_emails: d.cc_emails, address: d.address, gstin: d.gstin, csm_user_id: d.csm_user_id,
        backup_csm_user_id: d.backup_csm_user_id, is_house: d.is_house, is_active: false,
      };
      return { db: d, target, changes: diff(d, target, csmName) };
    });
  if (archived.length) problems.push({ Severity: "Info", Where: "Clients not in the sheet", Problem: `${archived.length} are used nowhere: archived (leave the pick-lists), codes moved to OLD-<code>.` });

  // ---- Unique names: no two clients may end with the same name.
  const finalName = new Map<number, string>();
  for (const u of updates) finalName.set(u.db.id, u.target.name);
  for (const d of clients) if (!finalName.has(d.id)) finalName.set(d.id, d.name);
  const seenNames = new Map<string, string>();
  for (const [id, name] of finalName) {
    const k = lower(name);
    const other = seenNames.get(k);
    if (other) problems.push({ Severity: "Error", Where: name, Problem: `Two clients would be named "${name}" (${other} and client ${id}).` });
    seenNames.set(k, `client ${id}`);
  }
  for (const c of creates) {
    const k = lower(c.target.name);
    if (seenNames.has(k)) problems.push({ Severity: "Error", Where: c.target.name, Problem: `New client "${c.target.name}" has the name of ${seenNames.get(k)}.` });
    seenNames.set(k, `new ${c.target.code}`);
  }

  // ---- Orders: an order names its client by text; renamed clients take their orders along.
  const renames = updates.filter((u) => u.db.name !== u.target.name).map((u) => ({ from: u.db.name, to: u.target.name }));
  const dbByLowerName = new Map(clients.map((d) => [lower(d.name), d]));
  const orderRows: Row[] = [...ordersByName]
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => {
      const shown = orderNames.find((o) => lower(o.client_name) === key)?.client_name ?? key;
      const d = dbByLowerName.get(key);
      const c = d ? sheetByDbId.get(d.id) : undefined;
      let after = shown;
      let action: string;
      if (c) {
        after = c.name;
        action = c.name === shown ? "No change" : "Orders follow the rename";
      } else if (d) {
        action = archived.some((a) => a.db.id === d.id) ? "Client archived" : "Client not in the sheet: kept";
      } else {
        const near = sheet.find((s) => norm(s.name) === norm(shown)) ?? nearest(shown, sheet);
        action = near ? `No client with this name. Nearest sheet row: "${near.name}"` : "No client with this name anywhere";
        problems.push({ Severity: "Warning", Where: `Orders for "${shown}" (${count})`, Problem: `${action}. These orders do not point to any client.` });
      }
      return { "Client name on orders": shown, Orders: count, "Open orders": openOf(shown), "Client id": d?.id ?? "", "Name after import": after, Action: action };
    });

  // ---- CSM notices: one per CSM who gains or loses clients.
  const gained = new Map<number, string[]>();
  const lost = new Map<number, string[]>();
  const add = (m: Map<number, string[]>, id: number, s: string) => m.set(id, [...(m.get(id) ?? []), s]);
  for (const u of [...updates, ...keptAside]) {
    if (u.db.csm_user_id === u.target.csm_user_id) continue;
    const label = u.target.short_name || u.target.name;
    if (u.target.csm_user_id != null) add(gained, u.target.csm_user_id, label);
    if (u.db.csm_user_id != null) add(lost, u.db.csm_user_id, u.target.csm_user_id != null ? `${label} (to ${csmName(u.target.csm_user_id)})` : `${label} (now a house client)`);
  }
  for (const c of creates) if (c.target.csm_user_id != null) add(gained, c.target.csm_user_id, c.target.short_name || c.target.name);

  return { match, updates, creates, keptAside, archived, renames, orderRows, gained, lost, csmName, ordersOf, openOf };
}

function diff(d: DbClient, t: Target, csmName: (id: number | null) => string): string[] {
  const out: string[] = [];
  const show = (v: unknown) => (v == null || v === "" ? "(blank)" : String(v));
  const cmp = (label: string, before: unknown, after: unknown) => {
    if (show(before) !== show(after)) out.push(`${label}: "${show(before)}" -> "${show(after)}"`);
  };
  cmp("Code", d.code, t.code);
  cmp("Name", d.name, t.name);
  cmp("Short name", d.short_name, t.short_name);
  cmp("Contact person", d.contact_person, t.contact_person);
  cmp("Contact number", d.contact_number, t.contact_number);
  cmp("Email", d.email, t.email);
  cmp("CC emails", d.cc_emails, t.cc_emails);
  cmp("Address", d.address, t.address);
  cmp("GSTIN", d.gstin, t.gstin);
  if (d.csm_user_id !== t.csm_user_id) out.push(`CSM: "${csmName(d.csm_user_id)}" -> "${csmName(t.csm_user_id)}"`);
  if (d.backup_csm_user_id !== t.backup_csm_user_id) out.push(`Backup CSM: "${csmName(d.backup_csm_user_id)}" -> "${csmName(t.backup_csm_user_id)}"`);
  cmp("House client", d.is_house ? "Yes" : "No", t.is_house ? "Yes" : "No");
  cmp("Active", d.is_active ? "Yes" : "No", t.is_active ? "Yes" : "No");
  return out;
}

const list = (names: string[], max = 12) => names.slice(0, max).join(", ") + (names.length > max ? ` and ${names.length - max} more` : "");
const snapshot = (t: Target | DbClient) => ({
  code: t.code, name: t.name, short_name: t.short_name, contact_person: t.contact_person, contact_number: t.contact_number,
  email: t.email, cc_emails: t.cc_emails, address: t.address, gstin: t.gstin, csm_user_id: t.csm_user_id,
  backup_csm_user_id: t.backup_csm_user_id, is_house: t.is_house, is_active: t.is_active,
});

/** Saves a client's CSM and backup in the default branch. */
async function saveCsm(tx: Prisma.TransactionClient, client_id: number, t: Target) {
  const { id: branch_id } = await tx.branch.findFirstOrThrow({ where: { is_default: true }, select: { id: true } });
  const data = { csm_user_id: t.csm_user_id, backup_csm_user_id: t.backup_csm_user_id };
  await tx.clientBranchCsm.upsert({ where: { client_id_branch_id: { client_id, branch_id } }, create: { client_id, branch_id, ...data }, update: data });
}
/** A client's own columns: its CSMs are kept by branch. */
const columns = ({ csm_user_id: _c, backup_csm_user_id: _b, ...rest }: ReturnType<typeof snapshot>) => rest;

/** Writes the plan. Runs inside the caller's transaction; any failure undoes all of it. */
async function write(tx: Prisma.TransactionClient, p: ReturnType<typeof plan>, admin: { id: number; username: string }) {
  const changed = [...p.updates, ...p.keptAside, ...p.archived].filter((u) => u.changes.length > 0);

  // Codes are unique: park every code that moves on a temporary value first, so swaps cannot clash.
  for (const u of changed) {
    if (u.db.code !== u.target.code) await tx.client.update({ where: { id: u.db.id }, data: { code: `TMP-${u.db.id}` } });
  }
  // Names are unique too: park renamed clients the same way.
  for (const u of p.updates) {
    if (u.db.name !== u.target.name) await tx.client.update({ where: { id: u.db.id }, data: { name: `__import_tmp_${u.db.id}` } });
  }
  for (const u of changed) {
    await tx.client.update({ where: { id: u.db.id }, data: columns(snapshot(u.target)) });
    await saveCsm(tx, u.db.id, u.target);
    await tx.auditLog.create({
      data: { table_name: "Client", record_id: u.db.id, action: "IMPORT_UPDATE", changed_by: admin.id, user_name: admin.username, old_data: snapshot(u.db), new_data: snapshot(u.target) },
    });
  }
  for (const c of p.creates) {
    const made = await tx.client.create({ data: columns(snapshot(c.target)) });
    await saveCsm(tx, made.id, c.target);
    await tx.auditLog.create({
      data: { table_name: "Client", record_id: made.id, action: "IMPORT_CREATE", changed_by: admin.id, user_name: admin.username, new_data: snapshot(c.target) },
    });
  }

  // A renamed client takes the text copies of its name along (quotations and recces keep theirs).
  let renamedRows = 0;
  for (const r of p.renames) {
    const where = { client_name: { equals: r.from, mode: "insensitive" as const } };
    renamedRows += (await tx.order.updateMany({ where, data: { client_name: r.to } })).count;
    renamedRows += (await tx.orderBlockException.updateMany({ where, data: { client_name: r.to } })).count;
    renamedRows += (await tx.lumpSumRequest.updateMany({ where, data: { client_name: r.to } })).count;
    renamedRows += (await tx.daySheetEntry.updateMany({ where, data: { client_name: r.to } })).count;
  }

  // One notice per CSM, not one per client.
  const notes: Prisma.NotificationCreateManyInput[] = [];
  for (const [id, names] of p.gained) {
    notes.push({ user_id: id, kind: "info", link: "notifications", title: `${names.length} client${names.length === 1 ? "" : "s"} assigned to you`, body: `From the new client list: ${list(names)}.` });
  }
  for (const [id, names] of p.lost) {
    notes.push({ user_id: id, kind: "warning", link: "notifications", title: `${names.length} client${names.length === 1 ? "" : "s"} moved from you`, body: `From the new client list: ${list(names)}.` });
  }
  if (notes.length) await tx.notification.createMany({ data: notes });

  return { changed: changed.length, created: p.creates.length, renamedRows, notices: notes.length };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const path = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--out");
  if (!path) throw new Error('Give the sheet: npm run import:clients -w @sb-oms/api -- "path\\client-data-fixed.xlsx" [--apply] [--out report.xlsx]');
  const outIdx = args.indexOf("--out");
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const out = outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : join(dirname(path), `client-import-${apply ? "applied" : "check"}-${stamp}.xlsx`);

  process.env.NODE_ENV = "production"; // quiet Prisma's query log
  const { prisma } = await import("../src/utils/prisma");
  const host = (process.env.DATABASE_URL ?? "").replace(/^[^@]*@/, "").replace(/[/?].*$/, "");
  console.log(`Database: ${host || "(DATABASE_URL not set)"}`);
  console.log(apply ? "Mode: APPLY. Everything is saved in one transaction, or nothing.\n" : "Mode: check only. The database is opened read-only; nothing is written. Add --apply to write.\n");

  const problems: Problem[] = [];
  const sheet = readSheet(path, problems);
  sheetDuplicates(sheet, problems);

  const admin = await prisma.user.findFirst({ where: { is_super_admin: true }, select: { id: true, username: true } });
  if (!admin) throw new Error("No super administrator in this database.");

  let p: ReturnType<typeof plan> | undefined;
  let total = 0;
  let r: Awaited<ReturnType<typeof write>> | null = null;
  await prisma.$transaction(
    async (tx) => {
      if (!apply) await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      const data = await load(tx);
      total = data.clients.length;
      p = plan(sheet, data, problems);
      const errors = problems.filter((x) => x.Severity === "Error").length;
      if (apply && errors === 0) r = await write(tx, p, admin);
    },
    { timeout: 300_000, maxWait: 30_000 },
  );
  if (!p) throw new Error("No plan was made.");
  const done = r as Awaited<ReturnType<typeof write>> | null;

  // ---- Report.
  const rank = { Error: 0, Warning: 1, Info: 2 };
  problems.sort((a, b) => rank[a.Severity] - rank[b.Severity]);
  const count = (s: Problem["Severity"]) => problems.filter((x) => x.Severity === s).length;
  const summary: Row[] = [
    ["Database", host],
    ["Run at", new Date().toISOString()],
    ["Mode", apply ? (done ? "APPLIED" : "apply refused: fix the errors first") : "check only"],
    ["Sheet rows", sheet.length],
    ["Clients in database before", total],
    ["Matched", p.updates.length],
    ["  to check by hand", p.updates.filter((u) => u.review).length],
    ["  with changes", p.updates.filter((u) => u.changes.length).length],
    ["New clients", p.creates.length],
    ["Not in sheet, in use: kept with new codes", p.keptAside.filter((k) => k.changes.length).length],
    ["Not in sheet, unused: archived", p.archived.filter((a) => a.changes.length).length],
    ["Renamed clients", p.renames.length],
    ["CSMs told of new clients", p.gained.size],
    ["CSMs told of clients moved away", p.lost.size],
    ["Errors (must fix first)", count("Error")],
    ["Warnings (check)", count("Warning")],
    ["Info", count("Info")],
    ...(done ? [["Clients changed", done.changed], ["Clients added", done.created], ["Order / request rows renamed", done.renamedRows], ["Notifications sent", done.notices]] : []),
    ["", ""],
    [done ? "Saved." : "Nothing was written to the database.", ""],
  ].map(([k, v]) => ({ Item: k, Value: v }));

  const plan_ = p;
  const wb = xlsx.utils.book_new();
  const addTab = (name: string, rows: Row[], widths: number[]) => {
    const ws = xlsx.utils.json_to_sheet(rows.length ? rows : [{ "(none)": "" }]);
    ws["!cols"] = widths.map((wch) => ({ wch }));
    if (rows.length) ws["!autofilter"] = { ref: ws["!ref"]! };
    xlsx.utils.book_append_sheet(wb, ws, name);
  };
  addTab("Summary", summary, [42, 40]);
  addTab("Problems", problems, [9, 50, 110]);
  addTab("Matched", plan_.updates.map((u) => ({
    "New code": u.sheet.code, "Old code (sheet)": u.sheet.oldCode, "Sheet name": u.sheet.name, "DB id": u.db.id, "DB code": text(u.db.code), "DB name": u.db.name,
    "Matched by": u.how, "Check by hand": u.review ? "YES" : "", Changes: u.changes.length, "What changes": u.changes.join("\n"),
  })), [9, 9, 40, 6, 9, 40, 26, 8, 8, 90]);
  addTab("New", plan_.creates.map((c) => ({
    "New code": c.target.code, "Old code (sheet)": c.sheet.oldCode, "Client name": c.target.name, "Short name": c.target.short_name, GSTIN: c.target.gstin,
    CSM: c.target.is_house ? "(house client)" : plan_.csmName(c.target.csm_user_id), Active: c.target.is_active ? "Yes" : "No",
    "Looks like DB client": c.near ? `${c.near.name} (${Math.round(c.near.score * 100)}%)` : "",
  })), [9, 9, 40, 24, 18, 22, 7, 40]);
  addTab("Not in sheet", [...plan_.keptAside.map((k) => ({ ...k, what: "Kept" })), ...plan_.archived.map((a) => ({ ...a, what: "Archived" }))].map((x) => ({
    "DB id": x.db.id, "DB code": text(x.db.code), "DB name": x.db.name, "What happens": x.what, "Code after": x.target.code ?? "",
    CSM: x.target.is_house ? "(house client)" : plan_.csmName(x.target.csm_user_id), Orders: plan_.ordersOf(x.db.name), "Open orders": plan_.openOf(x.db.name),
    Quotations: x.db._count.quotations, Recces: x.db._count.recces, "Rate card rows": x.db._count.rateCards, "Client logins": x.db._count.logins,
  })), [6, 9, 40, 9, 14, 22, 7, 7, 9, 7, 9, 8]);
  addTab("Orders", plan_.orderRows, [40, 7, 7, 8, 40, 60]);
  xlsx.writeFile(wb, out);

  for (const s of summary) if (s.Item) console.log(`${String(s.Item).padEnd(42)} ${s.Value}`);
  const shown = problems.filter((x) => x.Severity !== "Info").slice(0, 25);
  if (shown.length) {
    console.log("\nFirst problems:");
    for (const x of shown) console.log(`  [${x.Severity}] ${x.Where}: ${x.Problem}`);
  }
  console.log(`\nReport: ${out}`);
  await prisma.$disconnect();
  if (apply && !done) process.exit(2);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
