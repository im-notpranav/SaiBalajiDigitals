import type { NextFunction, Request, Response } from "express";
import { currentBranch } from "./branch-scope";

/**
 * A short-lived memory of GET replies, for the pages many people open at once (dashboards, the
 * sidebar's waiting counts, lists of masters).
 *
 * Correctness comes first: ANY successful change through the API (a POST, PUT, PATCH or DELETE
 * that does not fail) moves a version number, and entries from an older version are never served
 * again. So nobody sees their own change missing. Only changes made outside the API (the
 * WhatsApp sender, payment reminders, command-line imports) can show up to `ttlMs` late.
 *
 * It lives in this one process. That is right for a single API server; with several copies each
 * would keep its own memory and see only its own changes, so turn it off before running more.
 * RESPONSE_CACHE=off turns it off; it is off under test unless RESPONSE_CACHE=on.
 */

const MAX_ENTRIES = 2_000;

let version = 0;
const store = new Map<string, { body: unknown; until: number }>();

function enabled(): boolean {
  const flag = (process.env.RESPONSE_CACHE || "").trim().toLowerCase();
  if (flag === "off") return false;
  if (flag === "on") return true;
  return process.env.NODE_ENV !== "test";
}

/** Who may share a cached reply: one person only, or everyone with the same role and branch. */
export type CacheScope = "user" | "role";

/**
 * Cache the JSON reply of a GET route for `ttlMs`. Put it after `authenticate` and `authorize`,
 * so access is checked on every request and only the work behind the reply is skipped.
 */
export function cacheResponse(ttlMs: number, scope: CacheScope) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" || !req.user || !enabled()) return next();

    const who = scope === "user" ? `u:${req.user.id}:${req.user.role}:${Number(!!req.user.view_only)}` : `r:${req.user.role}:${Number(!!req.user.view_only)}:${req.user.is_super_admin ? 1 : 0}:b${req.user.branch_id ?? ""}`;
    // The financial year changes most replies, and it travels in a header, not the URL.
    // So does the branch head office picked.
    const key = `${version}|${who}|fy:${req.fy?.start_year ?? ""}|at:${currentBranch() ?? ""}|${req.originalUrl}`;
    const now = Date.now();
    const hit = store.get(key);
    if (hit && hit.until > now) {
      res.setHeader("X-Cache", "HIT");
      return res.json(hit.body);
    }

    const send = res.json.bind(res);
    res.json = (body: unknown) => {
      if (res.statusCode === 200) remember(key, body, now + ttlMs);
      if (!res.headersSent) res.setHeader("X-Cache", "MISS");
      return send(body);
    };
    next();
  };
}

function remember(key: string, body: unknown, until: number) {
  if (store.size >= MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of store) if (v.until <= now) store.delete(k);
    // Still full of live entries: drop the oldest ones (a Map keeps insertion order).
    for (const k of store.keys()) {
      if (store.size < MAX_ENTRIES) break;
      store.delete(k);
    }
  }
  store.set(key, { body, until });
}

/**
 * Mount once, ahead of every route: after any successful change, everything cached so far is
 * out of date. Entries from older versions are no longer reachable and are cleared here too.
 */
export function invalidateOnWrite(req: Request, res: Response, next: NextFunction) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  // Chat messages, a person's own menu, their notes and the alerts they mark read are on no cached
  // page, and are sent far too often to empty the cache each time.
  if (/^\/api\/(chat\/(rooms|direct)|nav|notifications|notes)(\/|$)/.test(req.originalUrl.split("?")[0]!)) return next();
  res.on("finish", () => {
    if (res.statusCode < 400) bumpResponseCache();
  });
  next();
}

/** Mark everything cached as out of date (also for changes made outside an HTTP request). */
export function bumpResponseCache() {
  version++;
  store.clear();
}

/** For tests and diagnostics. */
export function responseCacheSize(): number {
  return store.size;
}
