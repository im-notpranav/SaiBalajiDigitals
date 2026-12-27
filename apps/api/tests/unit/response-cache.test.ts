import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bumpResponseCache, cacheResponse, invalidateOnWrite, responseCacheSize } from "../../src/utils/response-cache";

type User = { id: number; username: string; name: string; role: string; is_super_admin: boolean };
const admin: User = { id: 1, username: "A", name: "A", role: "ADMIN", is_super_admin: false };
const admin2: User = { id: 2, username: "B", name: "B", role: "ADMIN", is_super_admin: false };
const csm: User = { id: 3, username: "C", name: "C", role: "CSM", is_super_admin: false };

function fakeRes() {
  const res = new EventEmitter() as any;
  res.statusCode = 200;
  res.headersSent = false;
  res.headers = {} as Record<string, string>;
  res.body = undefined;
  res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: unknown) => { res.body = b; res.headersSent = true; return res; };
  return res;
}

/** Runs the cache middleware then, on a miss, a handler that answers with `answer()`. */
function get(mw: ReturnType<typeof cacheResponse>, user: User, url: string, answer: () => unknown, status = 200) {
  const req = { method: "GET", user, originalUrl: url } as any;
  const res = fakeRes();
  let ran = false;
  mw(req, res, () => {
    ran = true;
    res.status(status).json(answer());
  });
  return { body: res.body, cache: res.headers["X-Cache"], ran };
}

function write(method: string, status: number) {
  const res = fakeRes();
  invalidateOnWrite({ method, originalUrl: "/api/orders" } as any, res, () => {});
  res.statusCode = status;
  res.emit("finish");
}

describe("response cache", () => {
  beforeEach(() => {
    vi.stubEnv("RESPONSE_CACHE", "on");
    bumpResponseCache();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("serves a repeat GET from memory", () => {
    const mw = cacheResponse(30_000, "user");
    let n = 0;
    expect(get(mw, admin, "/api/dashboard/admin", () => ({ n: ++n }))).toMatchObject({ body: { n: 1 }, cache: "MISS", ran: true });
    expect(get(mw, admin, "/api/dashboard/admin", () => ({ n: ++n }))).toMatchObject({ body: { n: 1 }, cache: "HIT", ran: false });
  });

  it("keeps people apart in user scope and shares within a role in role scope", () => {
    const perUser = cacheResponse(30_000, "user");
    get(perUser, admin, "/x", () => "admin-1");
    expect(get(perUser, admin2, "/x", () => "admin-2").body).toBe("admin-2");

    const perRole = cacheResponse(30_000, "role");
    get(perRole, admin, "/y", () => "for-admins");
    expect(get(perRole, admin2, "/y", () => "other").body).toBe("for-admins");
    expect(get(perRole, csm, "/y", () => "for-csm").body).toBe("for-csm");
  });

  it("treats a different query string as a different reply", () => {
    const mw = cacheResponse(30_000, "role");
    get(mw, admin, "/api/clients?q=ab", () => ["ab"]);
    expect(get(mw, admin, "/api/clients?q=abc", () => ["abc"]).body).toEqual(["abc"]);
  });

  it("forgets everything after a successful change", () => {
    const mw = cacheResponse(30_000, "user");
    get(mw, admin, "/d", () => "before");
    write("POST", 201);
    expect(get(mw, admin, "/d", () => "after")).toMatchObject({ body: "after", ran: true });
  });

  it("keeps the cache when a change fails", () => {
    const mw = cacheResponse(30_000, "user");
    get(mw, admin, "/d", () => "before");
    write("PATCH", 400);
    expect(get(mw, admin, "/d", () => "after").body).toBe("before");
  });

  it("never stores an error reply", () => {
    const mw = cacheResponse(30_000, "user");
    get(mw, admin, "/e", () => ({ message: "boom" }), 500);
    expect(responseCacheSize()).toBe(0);
    expect(get(mw, admin, "/e", () => "ok").body).toBe("ok");
  });

  it("expires entries after the time limit", () => {
    vi.useFakeTimers();
    try {
      const mw = cacheResponse(1_000, "user");
      get(mw, admin, "/t", () => "old");
      vi.advanceTimersByTime(1_001);
      expect(get(mw, admin, "/t", () => "new").body).toBe("new");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not let a reply computed before a change be served after it", () => {
    const mw = cacheResponse(30_000, "user");
    const req = { method: "GET", user: admin, originalUrl: "/race" } as any;
    const res = fakeRes();
    let finish!: () => void;
    mw(req, res, () => { finish = () => res.json("stale"); });
    write("DELETE", 204); // the change lands while the slow read is still running
    finish();
    expect(get(mw, admin, "/race", () => "fresh").body).toBe("fresh");
  });

  it("is off when RESPONSE_CACHE=off", () => {
    vi.stubEnv("RESPONSE_CACHE", "off");
    const mw = cacheResponse(30_000, "user");
    get(mw, admin, "/o", () => 1);
    expect(get(mw, admin, "/o", () => 2).body).toBe(2);
  });
});
