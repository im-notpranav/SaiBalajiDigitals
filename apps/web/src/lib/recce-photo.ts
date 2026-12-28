/**
 * Recce photos are finished on the phone before upload (owner, 2026-12-12):
 * - turned upright using the camera's rotation (EXIF), so a landscape shot stays landscape;
 * - shrunk to at most 1600 px on the long side;
 * - the paster's board markings drawn in;
 * - the location tag burned in at the bottom (store, address, coordinates, time, who, which photo).
 * The server keeps the result for 60 days after the recce is submitted.
 */

import { trackerAppName } from "@/lib/tracker";

export const MAX_SIDE = 1600;
/** Marking colours: yellow shows on most walls; the others for yellow or white walls. */
export const MARK_COLORS = ["#FFD400", "#FF3B30", "#FFFFFF", "#0A84FF"] as const;
export const MARK_COLOR = MARK_COLORS[0];

export type MarkKind = "box" | "circle" | "line" | "arrow" | "pen" | "text";

/**
 * A marking in photo-relative coordinates (0..1), so it survives any resize. Box, circle, line
 * and arrow use their first and last points; pen uses all; text sits at its first point.
 */
export interface Mark {
  kind: MarkKind;
  points: [number, number][];
  color?: string;
  text?: string;
  /** Text height as a share of the photo's shorter side. */
  size?: number;
}

export const TEXT_SIZE = 0.06;

export interface PhotoTag {
  store: string;
  area: string;
  address: string;
  /** Null when the phone gave no location. */
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  when: Date;
  by: string;
  /** "Outside", "Inside 1", "Work 03" ... */
  label: string;
}

/** Opens a picked photo upright. Throws a readable error for files the browser cannot open. */
export async function loadPhoto(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error(
      "This photo could not be opened. Take it again with the camera, or pick a JPEG photo.",
    );
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function tagTime(d: Date): string {
  const h = d.getHours();
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} · ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** Line width for a photo of this size, the same on screen and in the saved photo. */
export const markWidth = (w: number, h: number) => Math.max(3, Math.round(Math.min(w, h) * 0.008));

/** The box a mark covers, in photo-relative coordinates. */
export function markBounds(
  m: Mark,
  w = 1,
  h = 1,
): { x1: number; y1: number; x2: number; y2: number } {
  if (m.kind === "text") {
    const [x, y] = m.points[0];
    const th = (m.size ?? TEXT_SIZE) * Math.min(w, h);
    // about 0.55 em per letter in a bold sans font
    const tw = (m.text ?? "").length * th * 0.55;
    return { x1: x, y1: y - th / h, x2: x + tw / w, y2: y + (th * 0.25) / h };
  }
  const xs = m.points.map((p) => p[0]);
  const ys = m.points.map((p) => p[1]);
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) };
}

/** Draws the markings onto a canvas of size w x h. */
export function drawMarks(ctx: CanvasRenderingContext2D, marks: Mark[], w: number, h: number) {
  const lw = markWidth(w, h);
  ctx.save();
  ctx.lineWidth = lw;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.shadowColor = "rgba(0,0,0,0.45)";
  ctx.shadowBlur = lw;
  for (const m of marks) {
    const color = m.color ?? MARK_COLOR;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    if (m.kind === "text") {
      if (!m.text) continue;
      const size = Math.round((m.size ?? TEXT_SIZE) * Math.min(w, h));
      ctx.font = `700 ${size}px Calibri, Carlito, "Segoe UI", Roboto, sans-serif`;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(m.text, m.points[0][0] * w, m.points[0][1] * h);
      continue;
    }
    if (m.points.length < 2) continue;
    const [x1, y1] = [m.points[0][0] * w, m.points[0][1] * h];
    const last = m.points[m.points.length - 1];
    const [x2, y2] = [last[0] * w, last[1] * h];
    ctx.beginPath();
    if (m.kind === "box")
      ctx.rect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    else if (m.kind === "circle") {
      ctx.ellipse(
        (x1 + x2) / 2,
        (y1 + y2) / 2,
        Math.abs(x2 - x1) / 2,
        Math.abs(y2 - y1) / 2,
        0,
        0,
        Math.PI * 2,
      );
    } else if (m.kind === "line" || m.kind === "arrow") {
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      if (m.kind === "arrow") {
        const a = Math.atan2(y2 - y1, x2 - x1);
        const head = lw * 5;
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(a - Math.PI / 7), y2 - head * Math.sin(a - Math.PI / 7));
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - head * Math.cos(a + Math.PI / 7), y2 - head * Math.sin(a + Math.PI / 7));
      }
    } else {
      ctx.moveTo(x1, y1);
      for (const [x, y] of m.points.slice(1)) ctx.lineTo(x * w, y * h);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function ellipsize(ctx: CanvasRenderingContext2D, s: string, max: number): string {
  if (ctx.measureText(s).width <= max) return s;
  let t = s;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

/** The location strip across the bottom of the photo. */
function tagSizes(w: number, h: number) {
  const base = Math.min(w, h);
  const big = Math.max(13, Math.round(base * 0.034));
  const small = Math.max(10, Math.round(base * 0.025));
  const pad = Math.round(base * 0.025);
  const gap = Math.round(small * 0.35);
  const lines = 3;
  return { base, big, small, pad, gap, lines, stripH: pad * 2 + big + lines * (small + gap) };
}

/**
 * The share of a photo's height the location tag covers at the bottom, once the photo is
 * shrunk to the saved size. The marking tool shades it so no mark is hidden under the tag.
 */
export function tagShare(photoW: number, photoH: number): number {
  const scale = Math.min(1, MAX_SIDE / Math.max(photoW, photoH));
  const w = Math.round(photoW * scale);
  const h = Math.round(photoH * scale);
  return tagSizes(w, h).stripH / h;
}

function drawTag(ctx: CanvasRenderingContext2D, tag: PhotoTag, w: number, h: number) {
  const { base, big, small, pad, gap, stripH } = tagSizes(w, h);
  const y0 = h - stripH;
  ctx.save();
  ctx.fillStyle = "rgba(20, 24, 62, 0.74)";
  ctx.fillRect(0, y0, w, stripH);
  ctx.fillStyle = "#F5A01A";
  ctx.fillRect(0, y0, w, Math.max(2, Math.round(base * 0.004)));

  // pin
  const pr = big * 0.42;
  const px = pad + pr;
  const py = y0 + pad + pr;
  ctx.fillStyle = "#0A8BD6";
  ctx.beginPath();
  ctx.arc(px, py, pr, Math.PI, 0);
  ctx.lineTo(px, py + pr * 1.9);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.arc(px, py, pr * 0.42, 0, Math.PI * 2);
  ctx.fill();

  const tx = pad + pr * 2 + pad * 0.7;
  const maxW = w - tx - pad;
  ctx.textBaseline = "top";
  ctx.fillStyle = "#FFFFFF";
  ctx.font = `700 ${big}px Calibri, Carlito, "Segoe UI", Roboto, sans-serif`;
  let y = y0 + pad;
  ctx.fillText(ellipsize(ctx, `${tag.store} · ${tag.area}`, maxW), tx, y);
  y += big + gap;
  ctx.font = `400 ${small}px Calibri, Carlito, "Segoe UI", Roboto, sans-serif`;
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  const acc = tag.accuracy != null ? `  ·  ±${Math.round(tag.accuracy)} m` : "";
  const rows = [
    tag.address || "Address not given",
    tag.lat != null && tag.lng != null
      ? `Lat ${tag.lat.toFixed(6)}°  Long ${tag.lng.toFixed(6)}°${acc}`
      : "Location not available",
    `${tagTime(tag.when)}  ·  ${tag.by}  ·  ${tag.label}`,
  ];
  for (const r of rows) {
    ctx.fillText(ellipsize(ctx, r, maxW), tx, y);
    y += small + gap;
  }
  ctx.restore();
}

/** The finished photo: upright, shrunk, marked and tagged, as a JPEG. */
export async function finishPhoto(
  bitmap: ImageBitmap,
  tag: PhotoTag,
  marks: Mark[] = [],
): Promise<Blob> {
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This phone cannot prepare photos.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  drawMarks(ctx, marks, w, h);
  drawTag(ctx, tag, w, h);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.82),
  );
  if (!blob) throw new Error("This phone cannot prepare photos.");
  return blob;
}

export interface Fix {
  lat: number;
  lng: number;
  accuracy: number;
}

/** Good enough to stop early: within this many metres. */
export const GOOD_ACCURACY_M = 15;

/**
 * The phone's location, as accurately as it can (owner, 2026-12-12: a single reading was often
 * off). The first reading usually comes from Wi-Fi or the mobile network and can be 50-500 m
 * out; the GPS sharpens it over the next seconds. So this watches the readings for up to
 * `maxMs`, keeps the best one, reports each improvement, and stops early once it is within
 * GOOD_ACCURACY_M. `signal` stops it early (the form closed): it then rejects with an
 * AbortError, which callers ignore.
 *
 * Only time with the page on screen counts. The phone gives a page no location while the camera
 * covers it, so a slow photo used to use up the whole time and end in "Could not get the location".
 * When the time runs out with nothing, one rough reading (Wi-Fi or mobile network) is tried, for
 * places indoors that GPS does not reach.
 */
/**
 * What to do when the phone refuses the location. The Android app before 1.3.0 always refused it
 * (its delegation service had no location handler), and no phone setting changes that.
 */
function blockedLocationMessage(): string {
  // The apps with a tracker can always use the location, so there it is the phone's setting.
  const app = trackerAppName();
  if (app)
    return `Location is blocked. Open the phone's Settings > Apps > ${app} > Permissions > Location, choose "Allow only while using the app" and turn on "Use precise location". Then try again.`;
  let inApp = false;
  try {
    inApp =
      /Android/.test(navigator.userAgent) &&
      (sessionStorage.getItem("sb-twa") === "1" ||
        document.referrer.startsWith("android-app://") ||
        !!window.matchMedia?.("(display-mode: standalone)").matches);
  } catch {
    /* ignore */
  }
  return inApp
    ? "Location is blocked. Install the new SBD BMS app (account menu > Install app), or open bms.saibalajidigitals.com in Chrome for now. If it still asks, tap Allow."
    : "Location is blocked. Tap the icon left of the web address > Permissions > Location > Allow, then try again.";
}

export function takeLocation(
  onProgress?: (best: Fix) => void,
  maxMs = 25_000,
  signal?: AbortSignal,
): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator))
      return reject(new Error("This phone cannot share its location."));
    let best: Fix | null = null;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let left = maxMs;
    let shownAt = 0;
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      navigator.geolocation.clearWatch(watch);
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShown);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) reject(new DOMException("Location stopped.", "AbortError"));
      else if (best) resolve(best);
      else
        reject(
          err ??
            new Error("Could not get the location. Step outside or turn on GPS, then try again."),
        );
    };
    const watch = navigator.geolocation.watchPosition(
      (p) => {
        const fix = {
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          accuracy: p.coords.accuracy,
        };
        if (!best || fix.accuracy < best.accuracy) {
          best = fix;
          onProgress?.(fix);
        }
        if (fix.accuracy <= GOOD_ACCURACY_M) finish();
      },
      (e) => {
        // Permission refused ends it at once; a timeout or a lost signal waits for the next reading.
        if (e.code === e.PERMISSION_DENIED) finish(new Error(blockedLocationMessage()));
      },
      { enableHighAccuracy: true, timeout: maxMs, maximumAge: 0 },
    );
    const timeUp = () => {
      if (best) return finish();
      navigator.geolocation.getCurrentPosition(
        (p) => {
          best ??= {
            lat: p.coords.latitude,
            lng: p.coords.longitude,
            accuracy: p.coords.accuracy,
          };
          if (!done) onProgress?.(best);
          finish();
        },
        () => finish(),
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 },
      );
    };
    const run = () => {
      shownAt = Date.now();
      timer = setTimeout(() => {
        timer = undefined;
        left = 0;
        timeUp();
      }, left);
    };
    const onShown = () => {
      if (document.hidden) {
        if (timer === undefined) return;
        clearTimeout(timer);
        timer = undefined;
        // At least a few seconds after coming back: the GPS starts again from there.
        left = Math.max(5_000, left - (Date.now() - shownAt));
      } else if (timer === undefined && left > 0) run();
    };
    document.addEventListener("visibilitychange", onShown);
    if (!document.hidden) run();
    const stop = () => finish();
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop);
  });
}
