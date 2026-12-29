import { titleCase } from "../utils/title-case";
import { withShortClients } from "../utils/client-short-names";
import { Agent } from "node:https";
import webpush from "web-push";
import { prisma } from "../utils/prisma";
import { ringWhenSaved } from "./live.service";
import { PUSH_ENABLED, VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY, VAPID_SUBJECT } from "../utils/config";

/**
 * Push alerts: every in-app notification also goes to the phones and browsers its reader turned
 * alerts on for (the Android app, an iPhone home-screen icon, a desktop browser). The in-app
 * notification is the record; a push that fails is only logged.
 */

if (PUSH_ENABLED) webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

/**
 * The push services browsers use. The address to send to comes from the browser, so only these
 * hosts are accepted: otherwise a signed-in person could make the server post to any address.
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge, Samsung Internet, the Android app
  /^android\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/, // Firefox
  /(^|\.)notify\.windows\.com$/, // older Edge
  /(^|\.)push\.apple\.com$/, // Safari, iPhone home-screen apps
];

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(url.hostname));
  } catch {
    return false;
  }
}

export interface PushNote {
  id?: number;
  user_id: number;
  title: string;
  body: string;
  link?: string | null;
  order_id?: number | null;
  /** Alerts with the same tag replace each other on the phone: one per chat, not one per message. */
  tag?: string;
  /** The chat it is about: a device showing that chat right now needs no alert (public/sw.js). */
  chat?: number;
}

/** Sends at most this many at once, so one message to every office user does not flood out. */
const AT_ONCE = 40;
/** Connections to the push services stay open between alerts, so each one leaves sooner. */
const agent = new Agent({ keepAlive: true, maxSockets: AT_ONCE });
const TIMEOUT_MS = 10_000;
/** A send that failed for a passing reason is tried again after these waits. */
const RETRY_MS = [1_000, 5_000];
/** No status: the connection failed or timed out. */
const passing = (status?: number) => status === undefined || status === 429 || status >= 500;
/** A push waits this long for a phone that is off; after that it is dropped (the app still has it). */
const TTL_SECONDS = 24 * 60 * 60;

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export async function pushNotifications(written: PushNote[]): Promise<void> {
  if (!PUSH_ENABLED || written.length === 0) return;
  const subs = await prisma.pushSubscription.findMany({
    where: { user_id: { in: [...new Set(written.map((n) => n.user_id))] } },
  });
  if (subs.length === 0) return;
  const notes = await withShortClients(written);

  const jobs = subs.flatMap((sub) =>
    notes
      .filter((n) => n.user_id === sub.user_id)
      .map((n) => ({
        sub,
        payload: JSON.stringify({
          // Chat messages go out as they were typed.
          title: clip(n.chat ? n.title : titleCase(n.title), 120),
          body: clip(n.chat ? n.body : titleCase(n.body), 400),
          // The /go page works out the right page for the reader's role, as WhatsApp links do.
          // A stored page path ("/admin/lump-sum") opens as it is; any other link goes through /go,
          // which works out the page for the reader's role.
          // ?alert=1: opening it from the alert reads it, as clicking it in the bell does.
          url: n.link?.startsWith("/") ? n.link : `/go/${n.link ?? (n.order_id ? `order/${n.order_id}` : "notifications")}?alert=1`,
          tag: n.tag ?? (n.id ? `n${n.id}` : undefined),
          chat: n.chat,
        }),
      })),
  );

  const gone = new Set<number>();
  const sent = new Set<number>();
  const sendOne = async ({ sub, payload }: (typeof jobs)[number], attempt = 0): Promise<void> => {
    if (gone.has(sub.id)) return;
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload,
        { TTL: TTL_SECONDS, urgency: "high", timeout: TIMEOUT_MS, agent },
      );
      sent.add(sub.id);
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      // 404/410: the person uninstalled the app or turned alerts off. Forget that device.
      if (status === 404 || status === 410) return void gone.add(sub.id);
      const wait = RETRY_MS[attempt];
      if (passing(status) && wait !== undefined) {
        await new Promise((r) => setTimeout(r, wait));
        return sendOne({ sub, payload }, attempt + 1);
      }
      console.warn(`[push] send failed (${status ?? "no status"}): ${(err as Error).message}`);
    }
  };
  // Each free place takes the next alert, so one slow phone service does not hold up the rest.
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) await sendOne(jobs[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, jobs.length) }, worker));

  if (gone.size) await prisma.pushSubscription.deleteMany({ where: { id: { in: [...gone] } } });
  const delivered = [...sent].filter((id) => !gone.has(id));
  if (delivered.length) {
    await prisma.pushSubscription.updateMany({ where: { id: { in: delivered } }, data: { last_sent_at: new Date() } });
  }
}

type Row = Record<string, unknown>;
const asNote = (row: Row): PushNote | null =>
  typeof row.user_id === "number" && typeof row.title === "string" && typeof row.body === "string"
    ? {
        id: typeof row.id === "number" ? row.id : undefined,
        user_id: row.user_id,
        title: row.title,
        body: row.body,
        link: typeof row.link === "string" ? row.link : null,
        order_id: typeof row.order_id === "number" ? row.order_id : null,
      }
    : null;

/**
 * Rings the bell on open pages, and sends a push, for every notification written anywhere in the
 * API (notifyUser, notifyRole and the
 * controllers that write notifications themselves), without touching each of them. The push goes
 * out after the write has returned, and never holds up or fails the request.
 */
export function installPushHook(): void {
  prisma.$use(async (params, next) => {
    const result = await next(params);
    if (params.model === "Notification" && (params.action === "create" || params.action === "createMany")) {
      const rows: Row[] =
        params.action === "create"
          ? [result as Row]
          : ([] as Row[]).concat((params.args?.data ?? []) as Row | Row[]);
      const notes = rows.map(asNote).filter((n): n is PushNote => !!n);
      // After this tick, so a write inside a transaction has the chance to commit first.
      if (notes.length) {
        setTimeout(() => {
          ringWhenSaved(notes).catch((err) => console.warn(`[bell] ${(err as Error).message}`));
          pushNotifications(notes).catch((err) => console.warn(`[push] ${(err as Error).message}`));
        }, 0);
      }
    }
    return result;
  });
}
