/**
 * Share links for a Recce's PPT (owner, 2026-12-14). Android Chrome and the SBD OMS app will not
 * share a .pptx file from a web page (only PDF, pictures and text), so "Share PPT" sends a link
 * instead: anyone with it downloads the file without signing in, until the photos are cleared.
 *
 * The link carries no database row: it is the Recce id, the file kind and the expiry, signed with
 * the server's secret. Changing JWT_SECRET ends every link.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { JWT_SECRET } from "./config";

export type ShareKind = "PDF" | "PPTX";

const KIND_CODE: Record<ShareKind, string> = { PDF: "d", PPTX: "p" };
const CODE_KIND: Record<string, ShareKind> = { d: "PDF", p: "PPTX" };

const sign = (body: string) => createHmac("sha256", `${JWT_SECRET}:recce-share`).update(body).digest("base64url").slice(0, 22);

/** "1g-p-sxk2b0-<signature>": the Recce id and expiry in base 36, then 22 signature characters. */
export function shareToken(recceId: number, kind: ShareKind, expires: Date): string {
  const body = `${recceId.toString(36)}-${KIND_CODE[kind]}-${Math.floor(expires.getTime() / 1000).toString(36)}`;
  return `${body}-${sign(body)}`;
}

/** The Recce and kind a token opens, or null when it is forged, malformed or expired. */
export function readShareToken(token: string, now = new Date()): { recceId: number; kind: ShareKind } | null {
  const m = /^([0-9a-z]{1,10})-([dp])-([0-9a-z]{1,10})-([A-Za-z0-9_-]{22})$/.exec(token);
  if (!m) return null;
  const body = `${m[1]}-${m[2]}-${m[3]}`;
  const want = Buffer.from(sign(body));
  const got = Buffer.from(m[4]);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  if (parseInt(m[3], 36) * 1000 < now.getTime()) return null;
  const recceId = parseInt(m[1], 36);
  return Number.isSafeInteger(recceId) && recceId > 0 ? { recceId, kind: CODE_KIND[m[2]] } : null;
}
