import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";

/**
 * The rows of an archived financial year, table by table, for the full backup, the removal and
 * the restore (owner, 2026-12-27).
 *
 * The tables are not listed by hand: PostgreSQL's own catalogue says which rows go when an order
 * (or any other starting row) is deleted, so a table added later is in the backup without a change
 * here. Rows travel as PostgreSQL's own JSON, untouched by JavaScript numbers or dates.
 */

type Tx = Prisma.TransactionClient;

export class ArchiveError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The rows a removal starts from: ids per table. Whatever hangs on them goes too. */
export type Roots = Record<string, number[]>;

interface ForeignKey {
  child: string;
  parent: string;
  cols: string[];
  parent_cols: string[];
  /** c = the row goes with its parent, n = the link is emptied, r / a = the delete is refused. */
  on_delete: string;
  nullable: boolean;
}

interface Catalog {
  fks: ForeignKey[];
  pk: Map<string, string[]>;
  columns: Map<string, string[]>;
  bytes: Map<string, string[]>;
}

export interface TableRows {
  table: string;
  count: number;
}

/** A link from a row that stays to a row that goes. The delete empties it; the restore sets it again. */
export interface LostLink {
  table: string;
  key: Record<string, unknown>;
  set: Record<string, unknown>;
}

export interface YearRows {
  tables: TableRows[];
  links: LostLink[];
  /** Changes when any row, stored file or link of the year changes. */
  fingerprint: string;
  cat: Catalog;
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const goes = (table: string) => q(`_goes_${table}`);
const back = (table: string) => q(`_back_${table}`);
/** a."x" = b."y" AND … */
const same = (a: string, ac: string[], b: string, bc: string[]) => ac.map((c, i) => `${a}.${q(c)} = ${b}.${q(bc[i])}`).join(" AND ");

async function readCatalog(tx: Tx): Promise<Catalog> {
  const fks = await tx.$queryRawUnsafe<ForeignKey[]>(`
    SELECT ch.relname::text AS child, pa.relname::text AS parent, con.confdeltype::text AS on_delete,
           ARRAY(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(n, i)
                   JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n ORDER BY k.i) AS cols,
           ARRAY(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY k(n, i)
                   JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n ORDER BY k.i) AS parent_cols,
           (SELECT bool_and(NOT a.attnotnull) FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)) AS nullable
      FROM pg_constraint con
      JOIN pg_class ch ON ch.oid = con.conrelid
      JOIN pg_class pa ON pa.oid = con.confrelid
     WHERE con.contype = 'f' AND ch.relnamespace = current_schema()::regnamespace
     ORDER BY con.conname`);
  const cols = await tx.$queryRawUnsafe<{ t: string; c: string; pk: boolean; bytes: boolean }[]>(`
    SELECT r.relname::text AS t, a.attname::text AS c, a.atttypid = 'bytea'::regtype AS bytes,
           COALESCE(a.attnum = ANY (i.indkey::int2[]), false) AS pk
      FROM pg_class r
      JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      LEFT JOIN pg_index i ON i.indrelid = r.oid AND i.indisprimary
     WHERE r.relkind = 'r' AND r.relnamespace = current_schema()::regnamespace
     ORDER BY r.relname, a.attnum`);
  const cat: Catalog = { fks, pk: new Map(), columns: new Map(), bytes: new Map() };
  const add = (m: Map<string, string[]>, t: string, c: string) => m.set(t, [...(m.get(t) ?? []), c]);
  for (const r of cols) {
    add(cat.columns, r.t, r.c);
    if (r.pk) add(cat.pk, r.t, r.c);
    if (r.bytes) add(cat.bytes, r.t, r.c);
  }
  return cat;
}

/** The starting tables and every table whose rows go with theirs. */
function reach(cat: Catalog, start: string[]): string[] {
  const seen = new Set(start);
  for (const t of seen) for (const f of cat.fks) if (f.on_delete === "c" && f.parent === t) seen.add(f.child);
  return [...seen];
}

/**
 * Parents before children. A link that may be empty is not allowed to block the order (a request
 * and its order point at each other): the restore fills such links in at the end.
 */
function parentsFirst(cat: Catalog, tables: string[]): string[] {
  const left = new Set(tables);
  const out: string[] = [];
  while (left.size) {
    const waits = (t: string, any: boolean) => cat.fks.some((f) => f.child === t && f.parent !== t && left.has(f.parent) && (any || !f.nullable));
    const next = [...left].find((t) => !waits(t, true)) ?? [...left].find((t) => !waits(t, false));
    if (!next) throw new Error(`Tables point at each other: ${[...left].join(", ")}`);
    left.delete(next);
    out.push(next);
  }
  return out;
}

/** A row as JSON, with stored bytes left out: they are files of their own in the backup. */
function rowJson(cat: Catalog, table: string): string {
  const bytes = cat.bytes.get(table) ?? [];
  if (!bytes.length) return "to_jsonb(t)";
  const marks = bytes.map((c) => `${lit(c)}, CASE WHEN t.${q(c)} IS NULL THEN NULL ELSE '\\x' END`).join(", ");
  return `(to_jsonb(t) - ARRAY[${bytes.map(lit).join(", ")}]::text[]) || jsonb_build_object(${marks})`;
}

/**
 * Finds every row that goes, into one temporary table per table (dropped when the transaction
 * ends), and takes their fingerprint. `lock` keeps everyone else from writing to those tables
 * until the transaction ends, so nothing can slip in between the check and the delete.
 */
export async function findRows(tx: Tx, rootTables: string[], readRoots: () => Promise<Roots>, lock = false): Promise<YearRows> {
  const cat = await readCatalog(tx);
  const tables = reach(cat, rootTables);
  if (lock) {
    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '20s'`);
    await tx.$executeRawUnsafe(`LOCK TABLE ${[...tables].sort().map(q).join(", ")} IN SHARE ROW EXCLUSIVE MODE`);
  }
  for (const t of tables) {
    const pk = cat.pk.get(t);
    if (!pk) throw new Error(`${t} has no primary key`);
    await tx.$executeRawUnsafe(`CREATE TEMP TABLE ${goes(t)} ON COMMIT DROP AS SELECT ${pk.map(q).join(", ")} FROM ${q(t)} WITH NO DATA`);
    await tx.$executeRawUnsafe(`ALTER TABLE ${goes(t)} ADD PRIMARY KEY (${pk.map(q).join(", ")})`);
  }
  for (const [t, ids] of Object.entries(await readRoots())) {
    if (ids.length) await tx.$executeRawUnsafe(`INSERT INTO ${goes(t)} SELECT id FROM ${q(t)} WHERE id = ANY($1::int[])`, ids);
  }
  const inside = new Set(tables);
  const cascades = cat.fks.filter((f) => f.on_delete === "c" && inside.has(f.parent));
  for (let found = 1; found; ) {
    found = 0;
    for (const f of cascades) {
      const cpk = cat.pk.get(f.child)!;
      const ppk = cat.pk.get(f.parent)!;
      found += await tx.$executeRawUnsafe(
        `INSERT INTO ${goes(f.child)} SELECT ${cpk.map((c) => `c.${q(c)}`).join(", ")} FROM ${q(f.child)} c
           JOIN ${q(f.parent)} p ON ${same("c", f.cols, "p", f.parent_cols)}
           JOIN ${goes(f.parent)} g ON ${same("g", ppk, "p", ppk)} ON CONFLICT DO NOTHING`,
      );
    }
  }

  const print = createHash("sha256");
  const out: TableRows[] = [];
  for (const t of parentsFirst(cat, tables)) {
    const pk = cat.pk.get(t)!;
    const stored = (cat.bytes.get(t) ?? []).map((c) => ` || COALESCE(md5(t.${q(c)}), '')`).join("");
    const [r] = await tx.$queryRawUnsafe<{ n: number; h: string | null }[]>(
      `SELECT count(*)::int AS n, md5(string_agg(md5((${rowJson(cat, t)})::text${stored}), '' ORDER BY ${pk.map((c) => `t.${q(c)}`).join(", ")})) AS h
         FROM ${q(t)} t JOIN ${goes(t)} g ON ${same("g", pk, "t", pk)}`,
    );
    if (!r.n) continue;
    out.push({ table: t, count: r.n });
    print.update(`${t}:${r.n}:${r.h}\n`);
  }

  const links: LostLink[] = [];
  for (const f of cat.fks.filter((x) => x.on_delete === "n" && inside.has(x.parent))) {
    const pk = cat.pk.get(f.child)!;
    const ppk = cat.pk.get(f.parent)!;
    const json = (cols: string[]) => `jsonb_build_object(${cols.map((c) => `${lit(c)}, c.${q(c)}`).join(", ")})`;
    const stays = inside.has(f.child) ? `WHERE NOT EXISTS (SELECT 1 FROM ${goes(f.child)} x WHERE ${same("x", pk, "c", pk)})` : "";
    const rows = await tx.$queryRawUnsafe<{ key: Record<string, unknown>; set: Record<string, unknown> }[]>(
      `SELECT ${json(pk)} AS key, ${json(f.cols)} AS set FROM ${q(f.child)} c
         JOIN ${q(f.parent)} p ON ${same("c", f.cols, "p", f.parent_cols)}
         JOIN ${goes(f.parent)} g ON ${same("g", ppk, "p", ppk)} ${stays} ORDER BY ${pk.map((c) => `c.${q(c)}`).join(", ")}`,
    );
    for (const r of rows) {
      links.push({ table: f.child, ...r });
      print.update(JSON.stringify([f.child, r.key, r.set]));
    }
  }
  return { tables: out, links, fingerprint: print.digest("hex"), cat };
}

const PAGE = 1000;

/** The rows found for one table, as JSON text, a page at a time. */
export async function* readRows(tx: Tx, year: YearRows, table: string): AsyncGenerator<string[]> {
  const pk = year.cat.pk.get(table)!;
  const page = q(`_page_${table}`);
  await tx.$executeRawUnsafe(
    `CREATE TEMP TABLE ${page} ON COMMIT DROP AS SELECT row_number() OVER (ORDER BY ${pk.map(q).join(", ")}) AS _n, * FROM ${goes(table)}`,
  );
  await tx.$executeRawUnsafe(`CREATE INDEX ON ${page} (_n)`);
  for (let from = 1; ; from += PAGE) {
    const rows = await tx.$queryRawUnsafe<{ j: string }[]>(
      `SELECT (${rowJson(year.cat, table)})::text AS j FROM ${page} g JOIN ${q(table)} t ON ${same("g", pk, "t", pk)}
        WHERE g._n >= ${from} AND g._n < ${from + PAGE} ORDER BY g._n`,
    );
    if (rows.length) yield rows.map((r) => r.j);
    if (rows.length < PAGE) return;
  }
}

/** A stored file among the rows found: where its bytes are. */
export interface StoredFile {
  table: string;
  key: Record<string, unknown>;
  /** The database column with the bytes, or null when they are in cloud storage. */
  column: string | null;
  storage_key: string | null;
}

/** Columns naming a file in the cloud store; a client payment's photo is under `photo_key`. */
const KEY_COLUMNS = ["storage_key", "photo_key"];

export async function storedFiles(tx: Tx, year: YearRows): Promise<StoredFile[]> {
  const out: StoredFile[] = [];
  for (const { table } of year.tables) {
    const pk = year.cat.pk.get(table)!;
    const from = `FROM ${q(table)} t JOIN ${goes(table)} g ON ${same("g", pk, "t", pk)}`;
    const key = `jsonb_build_object(${pk.map((c) => `${lit(c)}, t.${q(c)}`).join(", ")}) AS key`;
    const sort = `ORDER BY ${pk.map((c) => `t.${q(c)}`).join(", ")}`;
    for (const col of KEY_COLUMNS.filter((c) => year.cat.columns.get(table)!.includes(c))) {
      const rows = await tx.$queryRawUnsafe<{ key: Record<string, unknown>; k: string }[]>(`SELECT ${key}, t.${q(col)} AS k ${from} WHERE t.${q(col)} IS NOT NULL ${sort}`);
      for (const r of rows) out.push({ table, key: r.key, column: null, storage_key: r.k });
    }
    for (const column of year.cat.bytes.get(table) ?? []) {
      const rows = await tx.$queryRawUnsafe<{ key: Record<string, unknown> }[]>(`SELECT ${key} ${from} WHERE t.${q(column)} IS NOT NULL ${sort}`);
      for (const r of rows) out.push({ table, key: r.key, column, storage_key: null });
    }
  }
  return out;
}

/** `key` columns compared through the table's own types. */
const byKey = (table: string, cols: string[], param: string) =>
  `(${cols.map((c) => `t.${q(c)}`).join(", ")}) = (SELECT ${cols.map((c) => `k.${q(c)}`).join(", ")} FROM jsonb_populate_record(NULL::${q(table)}, ${param}::jsonb) k)`;

/** The bytes of a file kept in the database, or null when its row is gone. */
export async function readBytes(db: Tx, f: StoredFile): Promise<Buffer | null> {
  const rows = await db.$queryRawUnsafe<{ d: Uint8Array | null }[]>(
    `SELECT t.${q(f.column!)} AS d FROM ${q(f.table)} t WHERE ${byKey(f.table, Object.keys(f.key), "$1")}`,
    JSON.stringify(f.key),
  );
  return rows[0]?.d ? Buffer.from(rows[0].d) : null;
}

/** Which of these cloud files a row still points at, after a removal. */
export async function keysInUse(db: Tx, keys: string[]): Promise<Set<string>> {
  const cat = await readCatalog(db);
  const used = new Set<string>();
  for (const [table, cols] of cat.columns) {
    for (const col of KEY_COLUMNS.filter((c) => cols.includes(c))) {
      const rows = await db.$queryRawUnsafe<{ k: string }[]>(`SELECT t.${q(col)} AS k FROM ${q(table)} t WHERE t.${q(col)} = ANY($1::text[])`, keys);
      for (const r of rows) used.add(r.k);
    }
  }
  return used;
}

/** Deletes exactly the rows found. Anything else in the way stops it, and nothing is deleted. */
export async function deleteRows(tx: Tx, year: YearRows): Promise<void> {
  const inOrder = parentsFirst(year.cat, year.tables.map((t) => t.table)).reverse();
  const want = new Map(year.tables.map((t) => [t.table, t.count]));
  for (const t of inOrder) {
    const pk = year.cat.pk.get(t)!;
    const n = await tx.$executeRawUnsafe(`DELETE FROM ${q(t)} t USING ${goes(t)} g WHERE ${same("g", pk, "t", pk)}`);
    if (n !== want.get(t)) throw new Error(`${t}: ${n} rows deleted, ${want.get(t)} were backed up`);
  }
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

export interface Restore {
  /** Adds a page of rows, as the backup holds them. */
  add(table: string, lines: string[]): Promise<void>;
  /** Puts every row back with its own ids. `emptied` counts links to things deleted since. */
  finish(links: LostLink[]): Promise<{ emptied: number }>;
  /** Sets the bytes of a file kept in the database. */
  setBytes(table: string, key: Record<string, unknown>, column: string, data: Buffer): Promise<void>;
  /** Switches the tables' own triggers on again. Call last. */
  close(): Promise<void>;
}

/**
 * Puts a backup's rows back. They wait in temporary tables first, so links can be checked before
 * a real table is touched. The tables' triggers are off meanwhile: they would fill in machines or
 * write to the audit log as if someone had typed every row again.
 */
export async function openRestore(tx: Tx, tables: { table: string; columns: string[] }[]): Promise<Restore> {
  const cat = await readCatalog(tx);
  for (const { table } of tables) {
    if (!cat.columns.has(table)) throw new ArchiveError(409, `The software no longer has a place for "${table}" records, so this file cannot be put back.`);
  }
  const names = tables.map((t) => t.table);
  const inside = new Set(names);
  // A column added since takes its default; one dropped since is left out.
  const columns = new Map(tables.map((t) => [t.table, cat.columns.get(t.table)!.filter((c) => t.columns.includes(c))]));
  const quiet = new Set(names);
  for (const f of cat.fks) if (f.on_delete === "n" && inside.has(f.parent)) quiet.add(f.child);

  await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '20s'`);
  for (const t of [...quiet].sort()) await tx.$executeRawUnsafe(`ALTER TABLE ${q(t)} DISABLE TRIGGER USER`);
  for (const t of names) await tx.$executeRawUnsafe(`CREATE TEMP TABLE ${back(t)} ON COMMIT DROP AS SELECT * FROM ${q(t)} WITH NO DATA`);

  return {
    async add(table, lines) {
      await tx.$executeRawUnsafe(`INSERT INTO ${back(table)} SELECT * FROM jsonb_populate_recordset(NULL::${q(table)}, $1::jsonb)`, `[${lines.join(",")}]`);
    },

    async finish(links) {
      let emptied = 0;
      const order = parentsFirst(cat, names);
      const at = new Map(order.map((t, i) => [t, i]));

      for (const t of names) await tx.$executeRawUnsafe(`CREATE INDEX ON ${back(t)} (${cat.pk.get(t)!.map(q).join(", ")})`);
      // Someone or something the rows name may have been deleted for good since.
      for (const f of cat.fks.filter((x) => inside.has(x.child) && x.cols.every((c) => columns.get(x.child)!.includes(c)))) {
        const inFile = inside.has(f.parent) ? ` AND NOT EXISTS (SELECT 1 FROM ${back(f.parent)} p WHERE ${same("p", f.parent_cols, "c", f.cols)})` : "";
        const lost = `${f.cols.map((c) => `c.${q(c)} IS NOT NULL`).join(" AND ")}
          AND NOT EXISTS (SELECT 1 FROM ${q(f.parent)} p WHERE ${same("p", f.parent_cols, "c", f.cols)})${inFile}`;
        if (f.nullable) {
          emptied += await tx.$executeRawUnsafe(`UPDATE ${back(f.child)} c SET ${f.cols.map((c) => `${q(c)} = NULL`).join(", ")} WHERE ${lost}`);
          continue;
        }
        const [r] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${back(f.child)} c WHERE ${lost}`);
        if (r.n) {
          throw new ArchiveError(409, `${r.n} "${f.child}" records need a "${f.parent}" record that was deleted from the software after the backup, so nothing was put back.`);
        }
      }

      const later: { table: string; cols: string[] }[] = [];
      for (const t of order) {
        const wait = cat.fks.filter((f) => f.child === t && f.nullable && inside.has(f.parent) && at.get(f.parent)! >= at.get(t)!);
        const cols = columns.get(t)!;
        const empty = new Set(wait.flatMap((f) => f.cols));
        await tx.$executeRawUnsafe(
          `INSERT INTO ${q(t)} (${cols.map(q).join(", ")}) SELECT ${cols.map((c) => (empty.has(c) ? "NULL" : q(c))).join(", ")} FROM ${back(t)}`,
        );
        if (empty.size) later.push({ table: t, cols: [...empty] });
      }
      for (const { table, cols } of later) {
        const pk = cat.pk.get(table)!;
        await tx.$executeRawUnsafe(`UPDATE ${q(table)} t SET ${cols.map((c) => `${q(c)} = b.${q(c)}`).join(", ")} FROM ${back(table)} b WHERE ${same("b", pk, "t", pk)}`);
      }

      // Rows that stayed point at the year's rows again, unless they were changed since.
      for (const l of links) {
        const pk = cat.pk.get(l.table);
        const cols = Object.keys(l.set);
        if (!pk || !cols.every((c) => cat.columns.get(l.table)!.includes(c))) continue;
        await tx.$executeRawUnsafe(
          `UPDATE ${q(l.table)} t SET ${cols.map((c) => `${q(c)} = v.${q(c)}`).join(", ")} FROM jsonb_populate_record(NULL::${q(l.table)}, $1::jsonb) v
            WHERE ${byKey(l.table, pk, "$2")} AND ${cols.map((c) => `t.${q(c)} IS NULL`).join(" AND ")}`,
          JSON.stringify(l.set),
          JSON.stringify(l.key),
        );
      }
      return { emptied };
    },

    async setBytes(table, key, column, data) {
      if (!cat.bytes.get(table)?.includes(column)) throw new Error(`${table}.${column} holds no file`);
      const n = await tx.$executeRawUnsafe(`UPDATE ${q(table)} t SET ${q(column)} = $1 WHERE ${byKey(table, cat.pk.get(table)!, "$2")}`, data, JSON.stringify(key));
      if (n !== 1) throw new Error(`${table} ${JSON.stringify(key)}: no row for this file`);
    },

    async close() {
      for (const t of [...quiet].sort()) await tx.$executeRawUnsafe(`ALTER TABLE ${q(t)} ENABLE TRIGGER USER`);
    },
  };
}
