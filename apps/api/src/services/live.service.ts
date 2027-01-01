import type { Request, Response } from "express";
import { prisma } from "../utils/prisma";

/**
 * The live line to every open page (owner, 2026-12-27: the bell updates at once, also where alerts
 * are off). The page keeps one request open (Server-Sent Events) and the server writes "bell" on it
 * when that person has a new notification, or "chat" when something came in a chat; the page then
 * loads its list as usual. Nothing private goes over the line. One API process, so the open lines are simply kept here.
 */
const lines = new Map<number, Set<Response>>();
/** More pages than anyone keeps open; the oldest line is closed when there is one more. */
const MAX_PER_PERSON = 10;
/** A small message now and then, so nothing on the way closes a quiet line. */
const KEEP_ALIVE_MS = 25_000;
/** Several notifications written together make one refresh. */
const GATHER_MS = 100;

/** GET /api/notifications/live */
export function openLine(req: Request, res: Response) {
  const id = req.user!.id;
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    // no-transform: neither Express nor Caddy may compress it, which would hold messages back.
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 3000\n\n");
  const mine = lines.get(id) ?? new Set<Response>();
  lines.set(id, mine);
  if (mine.size >= MAX_PER_PERSON) {
    const [oldest] = mine;
    mine.delete(oldest!);
    oldest!.end();
  }
  mine.add(res);
  const beat = setInterval(() => res.write(": still here\n\n"), KEEP_ALIVE_MS);
  beat.unref();
  res.on("close", () => {
    clearInterval(beat);
    mine.delete(res);
    if (!mine.size && lines.get(id) === mine) lines.delete(id);
  });
}

const gathering = new Set<string>();

function ring(event: "bell" | "chat", userIds: number[]) {
  for (const id of userIds) {
    const key = `${event}${id}`;
    if (!lines.has(id) || gathering.has(key)) continue;
    gathering.add(key);
    setTimeout(() => {
      gathering.delete(key);
      for (const res of lines.get(id) ?? []) res.write(`event: ${event}\ndata: 1\n\n`);
    }, GATHER_MS);
  }
}

/** Tells these people's open pages to load the bell again. */
export const ringBell = (userIds: number[]) => ring("bell", userIds);
/** The same for the count on the Chat button. */
export const ringChat = (userIds: number[]) => ring("chat", userIds);

/** Looks this long after the write, one wait after the other: about 16 seconds in all. */
const LOOK_MS = [0, 200, 500, 1_500, 4_000, 10_000];

/**
 * Rings once the notifications can be read. Many are written inside a transaction, and a page
 * told before it is saved would load the old list and wait a minute for the next look. Rows
 * written together are saved together, so looking for one is enough.
 */
export async function ringWhenSaved(notes: { id?: number; user_id: number; title: string; body: string }[]) {
  const one = notes[0];
  const people = [...new Set(notes.map((n) => n.user_id))];
  if (!one || !people.some((id) => lines.has(id))) return;
  const since = new Date(Date.now() - 5_000);
  for (const wait of LOOK_MS) {
    await new Promise((r) => setTimeout(r, wait));
    const saved = await prisma.notification.findFirst({
      where: one.id ? { id: one.id } : { user_id: one.user_id, title: one.title, body: one.body, created_at: { gte: since } },
      select: { id: true },
    });
    if (saved) return ringBell(people);
  }
}
