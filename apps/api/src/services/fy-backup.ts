import { createHash, randomUUID } from "node:crypto";
import { createWriteStream, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { Prisma } from "@prisma/client";
import * as yauzl from "yauzl";
import * as yazl from "yazl";
import { objectStore } from "../utils/object-store";
import { detectFileType } from "../utils/payment-files";
import { prisma } from "../utils/prisma";
import { bumpResponseCache } from "../utils/response-cache";
import {
  ArchiveError,
  archivableFy,
  buildFyWorkbook,
  filesClearing,
  findYear,
  loadPurgedYears,
  plainDbError,
  readArchiveState,
  saveRecord,
  type FyBackupRecord,
} from "./fy-archive";
import { openRestore, readBytes, readRows, storedFiles, type LostLink, type StoredFile } from "./fy-archive-data";

/**
 * The full backup of an archived financial year, and putting it back (owner, 2026-12-27).
 *
 * One ZIP with everything the removal takes away: the Excel file to read, every table as CSV,
 * every bill, photo and PDF under a readable name, and the records exactly as the database holds
 * them, which is what a restore reads. The year may be removed only once that ZIP is made, and
 * only the same ZIP, byte for byte, may be put back: it writes straight into the database, so a
 * changed or made-up file is never read.
 *
 * Making and restoring can take minutes, so they run in the background, one at a time, and the
 * Settings card asks how far they are. The ZIP waits on the server's disk for a day.
 */

type By = { id: number; name: string };

/** Files are hashed and uploaded in pieces of this size. The web app must use the same. */
export const PIECE = 16 * 1024 * 1024;
const KEEP_MS = 24 * 3_600_000;
/** Cloud files read or written at the same time. */
const AT_ONCE = 12;
const DIR = path.join(os.tmpdir(), `sbd-fy-${process.pid}`);

const README = (label: string) => `Sai Balaji BMS: full backup of ${label}

KEEP THIS ZIP FILE AS IT IS. Do not unzip and zip it again, and do not change anything in it.
To put ${label} back, upload this same ZIP in Settings > Financial year archive.

The Excel file        the year's orders, bills, field jobs and payments, to read
Files                 every bill, photo and PDF
All records (CSV)     every record of every kind; opens in Excel
data, manifest.json   used by the software when the year is put back
`;

interface Manifest {
  format: "sbd-crm-fy-backup";
  version: 1;
  year: number;
  label: string;
  made_at: string;
  made_by: string;
  fingerprint: string;
  tables: { table: string; count: number; columns: string[] }[];
  links: LostLink[];
  files: (StoredFile & { path: string })[];
  missing: (StoredFile & { path: string })[];
}

// ---------------------------------------------------------------------------
// The one job at a time
// ---------------------------------------------------------------------------

export interface FyJob {
  kind: "backup" | "restore";
  year: number;
  state: "running" | "done" | "failed";
  step: string;
  done: number;
  total: number;
  error?: string;
  /** Said once it is done, when there is something to know. */
  note?: string;
}
let job: FyJob | null = null;
const ready = new Map<number, { file: string; filename: string; size: number; digest: string; until: number }>();
let upload: { id: string; year: number; file: string; size: number; got: number; busy: boolean } | null = null;

export const currentJob = () => job;
export function readyBackup(year: number) {
  const r = ready.get(year);
  return r && r.until > Date.now() ? r : null;
}

function startJob(kind: FyJob["kind"], year: number, work: (j: FyJob) => Promise<void>) {
  if (job?.state === "running") throw new ArchiveError(409, "A backup or restore is already running. Wait for it to finish.");
  const j: FyJob = { kind, year, state: "running", step: "Starting", done: 0, total: 0 };
  job = j;
  void work(j)
    .then(() => {
      j.state = "done";
    })
    .catch((err) => {
      j.state = "failed";
      j.error = err instanceof ArchiveError ? err.message : `Something went wrong: ${String(err?.message ?? err).slice(-300)}`;
      console.error(`[fy-archive] ${kind} of ${year} failed:`, err);
    });
  return j;
}

/** Clears backups older than a day, and files a stopped server left behind. */
async function cleanBackupFiles() {
  for (const [year, r] of ready) {
    if (r.until > Date.now()) continue;
    ready.delete(year);
    await fs.rm(r.file, { force: true });
  }
  for (const name of await fs.readdir(os.tmpdir())) {
    const dir = path.join(os.tmpdir(), name);
    if (!/^sbd-fy-\d+$/.test(name) || dir === DIR) continue;
    const old = await fs.stat(dir).then((s) => Date.now() - s.mtimeMs > KEEP_MS, () => false);
    if (old) await fs.rm(dir, { recursive: true, force: true });
  }
}

let cleaner: NodeJS.Timeout | null = null;
export function startBackupCleanup() {
  if (cleaner) return;
  const tick = () => void cleanBackupFiles().catch((err) => console.error("fy-archive: could not clear old backup files:", err?.message ?? err));
  cleaner = setInterval(tick, 3_600_000);
  cleaner.unref();
  tick();
}

/** SHA-256 over the SHA-256 of each piece, so a browser can work it out without holding the whole file. */
export async function fileDigest(file: string): Promise<string> {
  const all = createHash("sha256");
  const handle = await fs.open(file);
  try {
    const buf = Buffer.alloc(PIECE);
    for (let at = 0; ; ) {
      let n = 0;
      while (n < PIECE) {
        const { bytesRead } = await handle.read(buf, n, PIECE - n, at + n);
        if (!bytesRead) break;
        n += bytesRead;
      }
      if (n) all.update(createHash("sha256").update(buf.subarray(0, n)).digest());
      at += n;
      if (n < PIECE) return all.digest("hex");
    }
  } finally {
    await handle.close();
  }
}

// ---------------------------------------------------------------------------
// Making the backup
// ---------------------------------------------------------------------------

/** Starts the full backup of a year. */
export async function startBackup(year: number, by: By) {
  const fy = archivableFy(year);
  if ((await readArchiveState())[year]?.purged_at) throw new ArchiveError(409, `${fy.label} was already removed.`);
  return startJob("backup", year, (j) => makeBackup(j, year, by));
}

async function makeBackup(j: FyJob, year: number, by: By) {
  const fy = archivableFy(year);
  const work = path.join(DIR, randomUUID());
  await fs.mkdir(work, { recursive: true });
  try {
    j.step = "Collecting the records";
    const found = await prisma.$transaction(
      async (tx) => {
        const rows = await findYear(tx, fy);
        j.total = rows.tables.reduce((n, t) => n + t.count, 0);
        for (const { table } of rows.tables) j.done += await writeTable(work, table, rows.cat.columns.get(table)!, readRows(tx, rows, table));
        return { rows, files: await storedFiles(tx, rows) };
      },
      // One moment in time for every table.
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30 * 60_000, maxWait: 10_000 },
    );
    if (!objectStore && found.files.some((f) => f.storage_key)) {
      throw new ArchiveError(503, "The file storage is not set up on this server, so the bills and photos cannot be read.");
    }

    j.step = "Making the Excel file";
    const excel = await buildFyWorkbook(fy);

    const zip = new yazl.ZipFile();
    const file = path.join(work, "backup.zip");
    const written = pipeline(zip.outputStream, createWriteStream(file));
    // Watched from the start: a full disk must stop the job, not the server.
    let broken: unknown = null;
    written.catch((err) => (broken = err));
    zip.on("error", (err: unknown) => {
      broken = err;
      (zip.outputStream as unknown as { destroy(e: unknown): void }).destroy(err);
    });

    zip.addBuffer(Buffer.from(README(fy.label).replace(/\n/g, "\r\n")), "READ ME.txt");
    zip.addBuffer(excel.buffer, excel.filename, { compress: false });

    j.step = "Adding the bills and photos";
    j.done = 0;
    j.total = found.files.length;
    const names = await readableNames(found.files);
    const manifest: Manifest = {
      format: "sbd-crm-fy-backup",
      version: 1,
      year,
      label: fy.label,
      made_at: new Date().toISOString(),
      made_by: by.name,
      fingerprint: found.rows.fingerprint,
      tables: found.rows.tables.map((t) => ({ ...t, columns: found.rows.cat.columns.get(t.table)! })),
      links: found.rows.links,
      files: [],
      missing: [],
    };
    for (let i = 0; i < found.files.length; i += AT_ONCE) {
      if (broken) throw broken;
      const batch = found.files.slice(i, i + AT_ONCE);
      const data = await Promise.all(batch.map((f) => (f.storage_key ? objectStore!.get(f.storage_key) : readBytes(prisma, f))));
      batch.forEach((f, n) => {
        const bytes = data[n];
        const at = `Files/${names[i + n]}${bytes ? extension(names[i + n], bytes) : ""}`;
        if (bytes) {
          zip.addBuffer(bytes, at, { compress: false });
          manifest.files.push({ ...f, path: at });
        } else {
          manifest.missing.push({ ...f, path: at });
        }
        j.done++;
      });
    }

    for (const { table } of found.rows.tables) {
      zip.addFile(path.join(work, `${table}.csv`), `All records (CSV)/${table}.csv`);
      zip.addFile(path.join(work, `${table}.jsonl`), `data/${table}.jsonl`);
    }
    if (manifest.missing.length) {
      zip.addBuffer(Buffer.from(["These files were on record but not in storage:", ...manifest.missing.map((m) => m.path)].join("\r\n")), "Missing files.txt");
    }
    zip.addBuffer(Buffer.from(JSON.stringify(manifest)), "manifest.json");
    j.step = "Writing the ZIP";
    zip.end();
    await written;

    j.step = "Checking the ZIP";
    const { size } = await fs.stat(file);
    const backup: FyBackupRecord = {
      digest: await fileDigest(file),
      fingerprint: manifest.fingerprint,
      size,
      made_at: manifest.made_at,
      made_by: by.name,
      records: manifest.tables.reduce((n, t) => n + t.count, 0),
      files: manifest.files.length,
      missing: manifest.missing.length,
    };
    const kept = path.join(DIR, `${year}-${backup.digest.slice(0, 12)}.zip`);
    await fs.rename(file, kept);
    const before = ready.get(year);
    ready.set(year, { file: kept, filename: `SBD-BMS-${fy.label.replace(/\s+/g, "-")}-full-backup.zip`, size, digest: backup.digest, until: Date.now() + KEEP_MS });
    if (before && before.file !== kept) await fs.rm(before.file, { force: true }).catch(() => {});
    const earlier = (await readArchiveState())[year]?.backups ?? [];
    await saveRecord(year, { backups: [backup, ...earlier].slice(0, 5) }, by.id);
  } finally {
    await fs.rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

/** One table to disk, twice: as the database's JSON for the restore, and as CSV to read. */
async function writeTable(dir: string, table: string, columns: string[], pages: AsyncGenerator<string[]>): Promise<number> {
  const json = await fs.open(path.join(dir, `${table}.jsonl`), "w");
  const csv = await fs.open(path.join(dir, `${table}.csv`), "w");
  let n = 0;
  try {
    // The mark that makes Excel read it as UTF-8.
    await csv.appendFile(`\ufeff${columns.join(",")}\r\n`);
    for await (const page of pages) {
      await json.appendFile(page.join("\n") + "\n");
      await csv.appendFile(page.map((l) => csvLine(JSON.parse(l), columns)).join(""));
      n += page.length;
    }
  } finally {
    await json.close();
    await csv.close();
  }
  return n;
}

function csvLine(row: Record<string, unknown>, columns: string[]) {
  const cells = columns.map((c) => {
    const v = row[c];
    if (v == null) return "";
    if (typeof v !== "string") return typeof v === "object" ? `"${JSON.stringify(v).replace(/"/g, '""')}"` : String(v);
    // Typed text that starts like a formula must not run as one in Excel.
    const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  });
  return cells.join(",") + "\r\n";
}

const EXT: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "image/heic": ".heic", "application/pdf": ".pdf" };
const extension = (name: string, bytes: Buffer) => (/\.[a-z0-9]{2,5}$/i.test(name) ? "" : (EXT[detectFileType(bytes) ?? ""] ?? ""));

/** A name Windows accepts for a file or folder. */
const safe = (s: string) =>
  s
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/, "") || "unnamed";

/** A file name shortened from its front part, so ".pdf" stays. */
const safeFile = (s: string) => {
  const ext = /\.[a-z0-9]{2,5}$/i.exec(s)?.[0] ?? "";
  return safe(s.slice(0, s.length - ext.length)).slice(0, 75) + ext;
};

/** "Payment requests/ORD240123 PR-45/Bill 12 petrol.jpg": where each file goes, in the files' order. */
async function readableNames(files: StoredFile[]): Promise<string[]> {
  const idOf = (f: StoredFile) => Number(Object.values(f.key)[0]);
  const names = new Map<string, string>();
  type Put = (id: number, folders: string[], file: string) => void;
  const each = async (tables: string[], look: (ids: number[], put: Put) => Promise<void>) => {
    for (const table of tables) {
      const ids = files.filter((f) => f.table === table).map(idOf);
      const put: Put = (id, folders, file) => names.set(`${table}:${id}`, [...folders.map(safe), safeFile(file)].join("/"));
      for (let i = 0; i < ids.length; i += 5000) await look(ids.slice(i, i + 5000), put);
    }
  };

  await each(["PaymentAttachment", "PaymentAttachmentBlob"], async (ids, put) => {
    const rows = await prisma.paymentAttachment.findMany({
      where: { id: { in: ids } },
      select: { id: true, kind: true, original_name: true, request: { select: { id: true, request_no: true, order: { select: { order_no: true } } } } },
    });
    const kind = { BILL: "Bill", PHOTO: "Photo", RECEIPT: "Payment receipt" };
    for (const r of rows) put(r.id, ["Payment requests", `${r.request.order.order_no} ${r.request.request_no ?? r.request.id}`], `${kind[r.kind]} ${r.id} ${r.original_name}`);
  });
  await each(["BillRequestFile"], async (ids, put) => {
    const rows = await prisma.billRequest.findMany({ where: { id: { in: ids } }, select: { id: true, file_name: true, order: { select: { order_no: true } } } });
    for (const r of rows) put(r.id, ["Client bills", r.order.order_no], `Bill ${r.id} ${r.file_name ?? ""}`);
  });
  await each(["BillRequestAttachment"], async (ids, put) => {
    const rows = await prisma.billRequestAttachment.findMany({ where: { id: { in: ids } }, select: { id: true, file_name: true, billRequest: { select: { order: { select: { order_no: true } } } } } });
    for (const r of rows) put(r.id, ["Client bills", r.billRequest.order.order_no], `Paper ${r.id} ${r.file_name}`);
  });
  await each(["ClientPaymentClaim"], async (ids, put) => {
    const rows = await prisma.clientPaymentClaim.findMany({ where: { id: { in: ids } }, select: { id: true, photo_name: true, order: { select: { order_no: true } } } });
    for (const r of rows) put(r.id, ["Client payments", r.order.order_no], `Photo ${r.id} ${r.photo_name}`);
  });
  await each(["AttendancePhoto"], async (ids, put) => {
    const rows = await prisma.attendancePhoto.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, attendance: { select: { day: true, user: { select: { name: true } } } } } });
    for (const r of rows) put(r.id, ["Attendance photos", r.attendance.day.toISOString().slice(0, 10)], `${r.attendance.user.name} ${r.kind} ${r.id}`);
  });
  await each(["FuelFillPhoto"], async (ids, put) => {
    const rows = await prisma.fuelFillPhoto.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, fill: { select: { filled_on: true, vehicle: { select: { reg_no: true } } } } } });
    const kind: Record<string, string> = { METER: "Meter", PUMP_ZERO: "Pump at zero", PUMP_FULL: "Pump after filling", BILL: "Bill" };
    for (const r of rows) put(r.id, ["Fuel refills", r.fill.vehicle.reg_no], `${r.fill.filled_on.toISOString().slice(0, 10)} ${kind[r.kind] ?? r.kind} ${r.id}`);
  });
  await each(["PurchaseFile"], async (ids, put) => {
    const rows = await prisma.purchaseFile.findMany({ where: { id: { in: ids } }, select: { id: true, file_name: true, purchase: { select: { bill_no: true, supplier: { select: { name: true } } } } } });
    for (const r of rows) put(r.id, ["Purchase bills", r.purchase.supplier.name], `${r.purchase.bill_no} ${r.id} ${r.file_name}`);
  });
  await each(["RecceShot", "RecceShotBlob"], async (ids, put) => {
    const rows = await prisma.recceShot.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, recce: { select: { id: true, recce_no: true, store_name: true } } } });
    for (const r of rows) put(r.id, ["Recces", `${r.recce.recce_no ?? r.recce.id} ${r.recce.store_name}`], `${r.kind} ${r.id}`);
  });
  await each(["RecceFile", "RecceFileBlob"], async (ids, put) => {
    const rows = await prisma.recceFile.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, recce: { select: { id: true, recce_no: true, store_name: true } } } });
    for (const r of rows) put(r.id, ["Recces", `${r.recce.recce_no ?? r.recce.id} ${r.recce.store_name}`], `Report ${r.id}.${r.kind.toLowerCase()}`);
  });
  await each(["ClientTicketPhoto"], async (ids, put) => {
    const rows = await prisma.clientTicketPhoto.findMany({ where: { id: { in: ids } }, select: { id: true, ticket: { select: { ticket_no: true } } } });
    for (const r of rows) put(r.id, ["Client requests", r.ticket.ticket_no], `Photo ${r.id}`);
  });
  await each(["JobPhoto"], async (ids, put) => {
    const rows = await prisma.jobPhoto.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true, order: { select: { order_no: true } }, store: { select: { s_no: true, store_name: true } } } });
    for (const r of rows) put(r.id, ["Job photos", r.order.order_no], `${r.store.s_no} ${r.store.store_name} ${r.kind === "BEFORE" ? "Before" : "After"} ${r.id}`);
  });
  // A kind of file added later still goes in, under its table's name.
  return files.map((f) => names.get(`${f.table}:${idOf(f)}`) ?? `Other/${safe(f.table)}/${safe(Object.values(f.key).join("-"))}`);
}

// ---------------------------------------------------------------------------
// Putting a year back
// ---------------------------------------------------------------------------

/** The backups that hold a removed year exactly as it was when it was removed. */
async function restorable(year: number) {
  const fy = archivableFy(year);
  const r = (await readArchiveState())[year];
  if (!r?.purged_at) throw new ArchiveError(409, `${fy.label} is still in the software, so there is nothing to put back.`);
  const backups = (r.backups ?? []).filter((b) => b.fingerprint === r.purged_fingerprint);
  if (!backups.length) throw new ArchiveError(409, `${fy.label} was removed before full backups were made, so it cannot be put back from a file.`);
  return { fy, backups };
}
const wrongFile = (label: string) =>
  new ArchiveError(400, `That is not the full backup ${label} was removed with, or the file was changed. Pick the ZIP you downloaded, as it was.`);

/** Gets ready to receive the ZIP. `digest` (worked out in the browser) turns a wrong file away at once. */
export async function openUpload(year: number, digest: string, size: number) {
  const { fy, backups } = await restorable(year);
  if (!backups.some((b) => b.digest === digest && b.size === size)) throw wrongFile(fy.label);
  if (job?.state === "running") throw new ArchiveError(409, "A backup or restore is already running. Wait for it to finish.");
  if (upload) await fs.rm(upload.file, { force: true });
  await fs.mkdir(DIR, { recursive: true });
  const id = randomUUID();
  const file = path.join(DIR, `upload-${id}.zip`);
  await fs.writeFile(file, "");
  upload = { id, year, file, size, got: 0, busy: false };
  return { upload_id: id, piece: PIECE };
}

/** Adds a piece. A piece sent twice (its reply was lost) is taken as received. */
export async function addPiece(year: number, id: string, at: number, data: Buffer) {
  const u = upload;
  if (!u || u.id !== id || u.year !== year) throw new ArchiveError(409, "This upload was stopped. Pick the file again.");
  if (data.length && at + data.length <= u.got) return { got: u.got };
  if (u.busy || at !== u.got || !data.length || at + data.length > u.size) throw new ArchiveError(409, "The upload got out of step. Pick the file again.");
  u.busy = true;
  try {
    await fs.appendFile(u.file, data);
    u.got += data.length;
  } finally {
    u.busy = false;
  }
  return { got: u.got };
}

/** Checks the uploaded ZIP and starts putting the year back. */
export async function startRestore(year: number, id: string, by: By) {
  const { fy, backups } = await restorable(year);
  const u = upload;
  if (!u || u.id !== id || u.year !== year) throw new ArchiveError(409, "This upload was stopped. Pick the file again.");
  if (u.got !== u.size) throw new ArchiveError(400, "The file has not arrived in full. Pick it again.");
  const j = startJob("restore", year, async (run) => {
    try {
      run.step = "Checking the ZIP";
      const digest = await fileDigest(u.file);
      if (!backups.some((b) => b.digest === digest)) throw wrongFile(fy.label);
      await restoreFrom(run, u.file, year, by);
    } finally {
      await fs.rm(u.file, { force: true }).catch(() => {});
    }
  });
  upload = null;
  return j;
}

/** The ZIP's entries by name, read one by one straight from the disk. */
async function openZip(file: string) {
  const zip = await new Promise<yauzl.ZipFile>((ok, no) =>
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, z) => (err ? no(err) : ok(z!))),
  );
  const entries = new Map<string, yauzl.Entry>();
  await new Promise<void>((ok, no) => {
    zip.on("entry", (e: yauzl.Entry) => {
      entries.set(e.fileName, e);
      zip.readEntry();
    });
    zip.on("end", ok);
    zip.on("error", no);
    zip.readEntry();
  });
  const stream = (name: string) =>
    new Promise<NodeJS.ReadableStream>((ok, no) => {
      const e = entries.get(name);
      if (!e) return no(new Error(`The ZIP has no ${name}`));
      zip.openReadStream(e, (err, s) => (err ? no(err) : ok(s!)));
    });
  const bytes = async (name: string) => {
    const parts: Buffer[] = [];
    for await (const c of await stream(name)) parts.push(c as Buffer);
    return Buffer.concat(parts);
  };
  return { stream, bytes, close: () => zip.close() };
}

async function restoreFrom(j: FyJob, file: string, year: number, by: By) {
  // The removal may still be deleting this year's cloud files; they come back under the same names.
  await filesClearing();
  const zip = await openZip(file);
  try {
    const m = JSON.parse((await zip.bytes("manifest.json")).toString("utf8")) as Manifest;
    if (m.format !== "sbd-crm-fy-backup" || m.version !== 1 || m.year !== year) throw new ArchiveError(400, "This ZIP is not a full backup of this year.");

    const cloud = m.files.filter((f) => f.storage_key);
    if (cloud.length && !objectStore) throw new ArchiveError(503, "The file storage is not set up on this server, so the bills and photos cannot be put back.");
    j.step = "Putting back the bills and photos";
    j.total = cloud.length;
    // Before the records, so no record ever points at a file that is not there yet. If the
    // records then fail, trying again writes the same files over themselves.
    for (let i = 0; i < cloud.length; i += AT_ONCE) {
      await Promise.all(
        cloud.slice(i, i + AT_ONCE).map(async (f) => {
          const data = await zip.bytes(f.path);
          await objectStore!.put(f.storage_key!, data, detectFileType(data) ?? "application/octet-stream");
          j.done++;
        }),
      );
    }

    j.step = "Putting back the records";
    j.done = 0;
    j.total = m.tables.reduce((n, t) => n + t.count, 0);
    const { emptied } = await prisma
      .$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.skip_audit', 'on', true)`;
          const into = await openRestore(tx, m.tables);
          for (const { table, count } of m.tables) {
            let page: string[] = [];
            let n = 0;
            const flush = async () => {
              if (page.length) await into.add(table, page);
              j.done += page.length;
              page = [];
            };
            for await (const line of createInterface({ input: await zip.stream(`data/${table}.jsonl`), crlfDelay: Infinity })) {
              if (!line) continue;
              n++;
              if (page.push(line) >= 500) await flush();
            }
            await flush();
            if (n !== count) throw new Error(`${table}: ${n} records in the ZIP, ${count} expected`);
          }
          const out = await into.finish(m.links);
          for (const f of m.files) if (f.column) await into.setBytes(f.table, f.key, f.column, await zip.bytes(f.path));
          await into.close();
          await tx.auditLog.create({
            data: {
              table_name: "FinancialYear",
              record_id: year,
              action: "ARCHIVE_RESTORE",
              changed_by: by.id,
              user_name: by.name,
              new_data: { fy: m.label, records: j.total, files: m.files.length, backup_made_at: m.made_at },
            },
          });
          await saveRecord(
            year,
            { purged_at: undefined, purged_by: undefined, purged: undefined, purged_fingerprint: undefined, restored_at: new Date().toISOString(), restored_by: by.name },
            by.id,
            tx,
          );
          return out;
        },
        { timeout: 60 * 60_000, maxWait: 10_000 },
      )
      .catch(plainDbError);
    if (emptied) j.note = `${emptied} links to people or lists deleted since could not be set again. The records themselves are all back.`;
    await loadPurgedYears();
    bumpResponseCache();
    console.info(`[fy-archive] ${m.label} put back by ${by.name}: ${j.total} records, ${m.files.length} files`);
  } finally {
    zip.close();
  }
}
