/**
 * Everything one recce report shows, gathered once for the PDF and the PPT makers.
 */
import { clientCsms, csmIn } from "../../utils/client-owner";
import path from "node:path";
import { prisma } from "../../utils/prisma";
import { getSetting } from "../../utils/app-settings";
import { clientLabel, readShot, reportBaseName, sftOf } from "../../utils/recce";

/** Brand files (logos, icons, font), kept outside src so tsc leaves them alone. */
export const ASSETS = path.resolve(__dirname, "../../../assets/recce");
export const asset = (name: string) => path.join(ASSETS, name);

export interface Photo {
  data: Buffer;
  width: number;
  height: number;
}

export interface Person {
  name: string;
  phone: string;
}

export interface ReportWork {
  media: string;
  placement: string;
  w: number;
  h: number;
  qty: number;
  sft: number;
  photo: Photo;
  /** The installed work's photo, once it was sent in and not sent back (2026-12-27). */
  after: Photo | null;
}

export interface MediaTotal {
  name: string;
  works: number;
  qty: number;
  sft: number;
}

export interface ReportData {
  baseName: string;
  recce_no: string;
  date_long: string;
  time: string;
  client: string;
  /** The client's short name, or the whole name when it has none (owner, 2026-12-14). */
  client_label: string;
  store: string;
  area: string;
  address: string;
  geo: { lat: number; lng: number; acc: number | null } | null;
  map_link: string | null;
  notes: string;
  store_manager: Person;
  csm: Person | null;
  recce_by: Person;
  outside: Photo;
  inside1: Photo;
  inside2: Photo;
  works: ReportWork[];
  total_sft: number;
  total_qty: number;
  media: MediaTotal[];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "12 Dec 2026" and "11:42 AM" in India time. */
export function istParts(d: Date): { date_long: string; time: string } {
  const ist = new Date(d.getTime() + 330 * 60_000);
  const h = ist.getUTCHours();
  const mm = String(ist.getUTCMinutes()).padStart(2, "0");
  return {
    date_long: `${ist.getUTCDate()} ${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}`,
    time: `${h % 12 || 12}:${mm} ${h < 12 ? "AM" : "PM"}`,
  };
}

/** Adds up SFT and pieces per media, biggest first. */
export function mediaTotals(works: { media: string; qty: number; sft: number }[]): MediaTotal[] {
  const map = new Map<string, MediaTotal>();
  for (const w of works) {
    const m = map.get(w.media) ?? { name: w.media, works: 0, qty: 0, sft: 0 };
    m.works += 1;
    m.qty += w.qty;
    m.sft = Math.round((m.sft + w.sft) * 100) / 100;
    map.set(w.media, m);
  }
  return [...map.values()].sort((a, b) => b.sft - a.sft);
}

/**
 * The Admin picked in Settings to stand in for the CSM when the client has none of its own
 * (an open client, such as one whose CSM is "Sai Balaji Digitals"). Null when none is picked
 * or that person is no longer an active Admin.
 */
export async function houseAdmin(): Promise<{ id: number; name: string; phone: string } | null> {
  const id = await getSetting("recce_house_admin");
  if (!id) return null;
  const u = await prisma.user.findFirst({ where: { id, role: "ADMIN", is_active: true, deleted_at: null }, select: { id: true, name: true, phone: true } });
  return u ? { id: u.id, name: u.name, phone: u.phone ?? "" } : null;
}

/** Loads a submitted recce with its photo bytes. Throws when something it needs is missing. */
export async function loadReportData(recceId: number): Promise<ReportData> {
  const r = await prisma.recce.findUniqueOrThrow({
    where: { id: recceId },
    include: {
      creator: { select: { name: true, phone: true } },
      client: { select: { short_name: true, ...clientCsms } },
      lead: { select: { csm: { select: { name: true, phone: true } } } },
      works: { orderBy: { seq: "asc" } },
      shots: true,
    },
  });
  const photo = async (shot: (typeof r.shots)[number] | undefined, label: string): Promise<Photo> => {
    if (!shot) throw new Error(`The ${label} photo is missing.`);
    const data = await readShot(shot);
    if (!data) throw new Error(`The ${label} photo could not be read from storage.`);
    return { data, width: shot.width, height: shot.height };
  };
  // Not there yet, or lost, leaves the After box empty: it never stops the report.
  const afterPhoto = async (w: (typeof r.works)[number]): Promise<Photo | null> => {
    const shot = w.after_at ? r.shots.find((s) => s.kind === "AFTER" && s.work_id === w.id) : undefined;
    const data = shot ? await readShot(shot) : null;
    return shot && data ? { data, width: shot.width, height: shot.height } : null;
  };
  const byKind = (k: string) => r.shots.find((s) => s.kind === k);

  const works: ReportWork[] = [];
  for (const [i, w] of r.works.entries()) {
    const wv = Number(w.width_in);
    const hv = Number(w.height_in);
    works.push({
      media: w.media_name,
      placement: w.placement,
      w: wv,
      h: hv,
      qty: w.qty,
      sft: sftOf(wv, hv, w.qty),
      photo: await photo(
        r.shots.find((s) => s.kind === "WORK" && s.work_id === w.id),
        `work ${i + 1}`,
      ),
      after: await afterPhoto(w),
    });
  }
  const { date_long, time } = istParts(r.submitted_at ?? new Date());
  const csm = csmIn(r.client, r.branch_id)?.csmUser ?? (r.client_id ? null : r.lead?.csm) ?? (await houseAdmin());
  return {
    baseName: reportBaseName(r, r.client?.short_name),
    recce_no: r.recce_no ?? "DRAFT",
    date_long,
    time,
    client: r.client_name,
    client_label: clientLabel(r.client_name, r.client?.short_name),
    store: r.store_name,
    area: r.area_name,
    address: r.address?.trim() || "",
    geo: r.lat != null && r.lng != null ? { lat: r.lat, lng: r.lng, acc: r.accuracy_m != null ? Math.round(r.accuracy_m) : null } : null,
    map_link: r.lat != null && r.lng != null ? `https://www.google.com/maps?q=${r.lat.toFixed(6)},${r.lng.toFixed(6)}` : null,
    notes: r.notes?.trim() || "",
    store_manager: { name: r.manager_name?.trim() || "Store manager", phone: r.manager_phone?.trim() || "" },
    csm: csm ? { name: csm.name, phone: csm.phone ?? "" } : null,
    recce_by: { name: r.creator.name, phone: r.creator.phone ?? "" },
    outside: await photo(byKind("OUTSIDE"), "outside"),
    inside1: await photo(byKind("INSIDE1"), "Inside 1"),
    inside2: await photo(byKind("INSIDE2"), "Inside 2"),
    works,
    total_sft: Math.round(works.reduce((a, w) => a + w.sft, 0) * 100) / 100,
    total_qty: works.reduce((a, w) => a + w.qty, 0),
    media: mediaTotals(works),
  };
}
