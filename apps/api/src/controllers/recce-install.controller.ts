/**
 * Installations on a recce (owner, 2026-12-27). The client's CSM or the Admin asks for one on a
 * submitted recce and picks the Pasters or Helpers; it reaches them at once, with no approval.
 * They pick a measurement by its number and send its after photo, which fills the After box of the
 * recce's PDF and PPT. It is finished when every measurement has one; the office may send a photo
 * back with a reason. Photos still go 60 days after the recce was submitted.
 */
import type { Request, Response } from "express";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { objectStore } from "../utils/object-store";
import { prisma } from "../utils/prisma";
import { clientLabel, jpegSize, measurementNo, putShotBytes, recceScope } from "../utils/recce";
import { clientsByShortName } from "../utils/client-short-names";
import { clearsAt, dropReportFiles } from "../services/recce/job";
import { notifyUser } from "../services/notifications.service";
import { dayKey, parseDay, todayIST } from "../utils/work-allocation";
import { INSTALL, actor, dayText, fail, findVisible, idOf, installOf, isDay, optText, present, reload, serverError, surveyors } from "./recce.controller";

const isOffice = (role: string) => role === "ADMIN" || role === "CSM";
const tell = (userId: number, title: string, body: string, kind: string, recceId: number) =>
  notifyUser(userId, title, body, kind, null, `installs/${recceId}`).catch(() => undefined);

/** Removes photos no row points to any more; those kept in the database went with their rows. */
async function dropStored(files: { storage: string; key: string | null }[]) {
  for (const f of files) {
    if (f.storage === "r2" && f.key && objectStore) await objectStore.remove(f.key).catch((err) => console.error(`[recce] could not delete ${f.key}:`, err));
  }
}

/** The Pasters and Helpers an installation can be given to. */
export async function installPeople(_req: Request, res: Response) {
  try {
    res.json((await surveyors()).map((p) => ({ id: p.id, name: p.name, username: p.username })));
  } catch (err) {
    serverError(res, "install people", err);
  }
}

const listQuery = z.object({
  state: z.enum(["open", "done"]).default("open"),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(50),
});

/** GET /api/recces/installs : a field person's own, or those on the recces the office may open. */
export async function listInstalls(req: Request, res: Response) {
  const parsed = listQuery.safeParse(req.query);
  if (!parsed.success) return fail(res, 400, "Invalid filters.");
  const { state, q, page, page_size } = parsed.data;
  const a = actor(req);
  try {
    const and: Prisma.RecceInstallWhereInput[] = [
      isOffice(a.role) ? { recce: recceScope(a) } : { members: { some: { user_id: a.id } } },
      { finished_at: state === "done" ? { not: null } : null },
    ];
    if (q) {
      const has = { contains: q, mode: "insensitive" as const };
      and.push({
        OR: [
          { recce: { OR: [{ recce_no: has }, { store_name: has }, { area_name: has }, { client_name: has }, { client_name: { in: await clientsByShortName(q) } }] } },
          { members: { some: { user: { name: has } } } },
        ],
      });
    }
    const where: Prisma.RecceInstallWhereInput = { AND: and };
    const [total, rows] = await Promise.all([
      prisma.recceInstall.count({ where }),
      prisma.recceInstall.findMany({
        where,
        // To do: by the day wanted. Finished: the latest first.
        orderBy: state === "done" ? [{ finished_at: "desc" }, { id: "desc" }] : [{ due_date: { sort: "asc", nulls: "last" } }, { id: "asc" }],
        skip: (page - 1) * page_size,
        take: page_size,
        include: {
          ...INSTALL,
          recce: {
            select: {
              id: true, recce_no: true, client_name: true, store_name: true, area_name: true, address: true, manager_name: true, manager_phone: true,
              lat: true, lng: true, submitted_at: true, purged_at: true,
              client: { select: { short_name: true } },
              works: { select: { after_at: true, redo_reason: true } },
            },
          },
        },
      }),
    ]);
    res.json({
      total,
      page,
      page_size,
      installs: rows.map((i) => {
        const { client, works, submitted_at, purged_at, client_name, ...r } = i.recce;
        return {
          ...r,
          client_label: clientLabel(client_name, client?.short_name),
          works: works.length,
          done: works.filter((w) => w.after_at).length,
          redo: works.filter((w) => w.redo_reason).length,
          can_make: !purged_at,
          clears_at: submitted_at && !purged_at ? clearsAt(submitted_at) : null,
          install: installOf(i)!,
        };
      }),
    });
  } catch (err) {
    serverError(res, "installs", err);
  }
}

const askBody = z.object({
  user_ids: z.array(z.number().int().positive()).min(1, "Pick at least one Paster or Helper.").max(10, "Pick at most 10 people."),
  due_date: optText(10),
  notes: optText(1000),
});

/** PUT /api/recces/:id/install : asks for the installation, or changes who does it, the day or the note. */
export async function askInstall(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const parsed = askBody.safeParse(req.body);
  if (!id) return fail(res, 400, "Invalid recce.");
  if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Check the details.");
  const { due_date, notes } = parsed.data;
  const ids = [...new Set(parsed.data.user_ids)];
  try {
    const r = await findVisible(req, id);
    if (!r) return fail(res, 404, "Recce not found.");
    if (r.status !== "SUBMITTED") return fail(res, 409, "The Recce must be submitted before its installation.");
    const old = r.install;
    if (!old && r.purged_at) return fail(res, 409, "The photos of this Recce were cleared, so an installation can no longer be asked for on it.");
    if (old?.finished_at) return fail(res, 409, "This installation is finished. Send a measurement back to open it again.");
    const oldDue = old?.due_date ? dayKey(old.due_date) : null;
    if (due_date && due_date !== oldDue) {
      if (!isDay(due_date)) return fail(res, 400, "Pick a valid date.");
      if (due_date < todayIST()) return fail(res, 400, "The installation date has passed.");
    }
    const before = old?.members.map((m) => m.user.id) ?? [];
    // Someone already on it may stay though they have since been made inactive.
    const may = new Set([...(await surveyors()).map((p) => p.id), ...before]);
    if (ids.some((u) => !may.has(u))) return fail(res, 400, "Pick active Pasters or Helpers only.");

    const data = { due_date: due_date ? parseDay(due_date) : null, notes };
    await prisma.$transaction(async (tx) => {
      const i = await tx.recceInstall.upsert({ where: { recce_id: id }, create: { recce_id: id, requested_by: req.user!.id, ...data }, update: data });
      await tx.recceInstallMember.deleteMany({ where: { install_id: i.id, user_id: { notIn: ids } } });
      await tx.recceInstallMember.createMany({ data: ids.map((user_id) => ({ install_id: i.id, user_id })), skipDuplicates: true });
    });

    const label = clientLabel(r.client_name, r.client?.short_name);
    const what = `${r.recce_no} · ${r.store_name}, ${r.area_name} for ${label}.${due_date ? ` Install by ${dayText(due_date)}.` : ""}`;
    const changed = !!old && (oldDue !== due_date || (old.notes ?? null) !== notes);
    await Promise.all([
      ...ids.filter((u) => !before.includes(u)).map((u) => tell(u, "New installation to do", what, "info", id)),
      ...(changed ? ids.filter((u) => before.includes(u)).map((u) => tell(u, "Installation details changed", what, "info", id)) : []),
      ...before
        .filter((u) => !ids.includes(u))
        .map((u) => notifyUser(u, "Installation given to someone else", `${r.recce_no} · ${r.store_name}, ${r.area_name} is no longer yours to do.`, "info", null, "installs").catch(() => undefined)),
    ]);
    res.status(old ? 200 : 201).json(await present(await reload(id), req));
  } catch (err) {
    // Two people asking at the same moment: the first one stands.
    if ((err as { code?: string })?.code === "P2002") return fail(res, 409, "Someone else just asked for this installation. Reload and look again.");
    serverError(res, "ask install", err);
  }
}

/** DELETE /api/recces/:id/install : takes it back while no after photo has come in. */
export async function cancelInstall(req: Request, res: Response) {
  const id = idOf(req.params.id);
  if (!id) return fail(res, 400, "Invalid recce.");
  try {
    const r = await findVisible(req, id);
    if (!r?.install) return fail(res, 404, "There is no installation on this Recce.");
    // Checked again as it is deleted, so a photo sent this second is not lost.
    const gone = await prisma.recceInstall.deleteMany({ where: { recce_id: id, finished_at: null, recce: { shots: { none: { kind: "AFTER" } }, works: { every: { after_at: null } } } } });
    if (!gone.count) return fail(res, 409, "Work has started: after photos are in. Change the people instead.");
    await Promise.all(
      r.install.members.map((m) =>
        notifyUser(m.user.id, "Installation cancelled", `${r.recce_no} · ${r.store_name}, ${r.area_name}. You need not do it.`, "info", null, "installs").catch(() => undefined),
      ),
    );
    res.json(await present(await reload(id), req));
  } catch (err) {
    serverError(res, "cancel install", err);
  }
}

/**
 * PUT /api/recces/:id/works/:workId/after : one measurement's after photo, from someone on the
 * installation. A new one replaces the last, until the installation is finished.
 */
export async function uploadAfterPhoto(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const workId = idOf(req.params.workId);
  if (!id || !workId) return fail(res, 400, "Invalid measurement.");
  try {
    const me = req.user!;
    const r = await findVisible(req, id);
    if (!r?.install?.members.some((m) => m.user.id === me.id)) return fail(res, 404, "This installation is not yours.");
    const at = r.works.findIndex((w) => w.id === workId);
    if (at < 0) return fail(res, 404, "Measurement not found.");
    if (r.install.finished_at) return fail(res, 409, "This installation is finished. Ask the CSM to send the measurement back first.");
    const data = req.body as Buffer;
    if (!Buffer.isBuffer(data) || !data.length) return fail(res, 400, "No photo was sent.");
    const size = jpegSize(data);
    if (!size) return fail(res, 400, "The photo could not be read. Please take it again.");

    const stored = await putShotBytes(id, data);
    const out = await prisma.$transaction(async (tx) => {
      // One at a time per installation, so the last two photos cannot both miss the finish. It may
      // have been cancelled, finished or given to someone else since it was read above.
      const open = await tx.$queryRaw<unknown[]>`
        SELECT i.id FROM "RecceInstall" i JOIN "RecceInstallMember" m ON m.install_id = i.id AND m.user_id = ${me.id}
        WHERE i.recce_id = ${id} AND i.finished_at IS NULL FOR UPDATE OF i`;
      if (!open.length) return null;
      const old = await tx.recceShot.findMany({ where: { work_id: workId, kind: "AFTER" }, select: { id: true, storage: true, storage_key: true } });
      await tx.recceShot.deleteMany({ where: { id: { in: old.map((s) => s.id) } } });
      const shot = await tx.recceShot.create({
        data: { recce_id: id, kind: "AFTER", work_id: workId, width: size.width, height: size.height, size_bytes: data.length, storage: stored.storage, storage_key: stored.key },
      });
      if (stored.storage === "db") await tx.recceShotBlob.create({ data: { shot_id: shot.id, data } });
      await tx.recceWork.update({ where: { id: workId }, data: { after_at: new Date(), after_by: me.id, redo_reason: null } });
      await tx.recce.update({ where: { id }, data: { updated_at: new Date() } });
      const left = await tx.recceWork.count({ where: { recce_id: id, after_at: null } });
      if (!left) await tx.recceInstall.update({ where: { recce_id: id }, data: { finished_at: new Date() } });
      return { old, finished: !left };
    });
    if (!out) {
      await dropStored([stored]);
      return fail(res, 409, "This installation changed just now. Reload and look again.");
    }
    await dropStored(out.old.map((s) => ({ storage: s.storage, key: s.storage_key })));
    await dropReportFiles(id);
    if (out.finished) {
      await tell(r.install.requested_by, "Installation finished", `${r.recce_no} · ${r.store_name}, ${r.area_name}: every after photo is in. ${r.purged_at ? "" : "The updated PPT is ready."}`.trim(), "success", id);
    }
    res.json(await present(await reload(id), req));
  } catch (err) {
    if ((err as { code?: string })?.code === "P2002") return fail(res, 409, "Someone else just sent this photo. Reload and look again.");
    serverError(res, "after photo", err);
  }
}

const redoBody = z.object({ reason: z.string().trim().min(3, "Say what must be done again.").max(300) });

/** POST /api/recces/:id/works/:workId/redo : the office sends an after photo back with the reason. */
export async function redoWork(req: Request, res: Response) {
  const id = idOf(req.params.id);
  const workId = idOf(req.params.workId);
  const parsed = redoBody.safeParse(req.body);
  if (!id || !workId) return fail(res, 400, "Invalid measurement.");
  if (!parsed.success) return fail(res, 400, parsed.error.issues[0]?.message ?? "Say what must be done again.");
  try {
    const r = await findVisible(req, id);
    if (!r?.install) return fail(res, 404, "There is no installation on this Recce.");
    const at = r.works.findIndex((w) => w.id === workId);
    if (at < 0) return fail(res, 404, "Measurement not found.");
    const sent = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "RecceInstall" WHERE recce_id = ${id} FOR UPDATE`;
      const back = await tx.recceWork.updateMany({ where: { id: workId, after_at: { not: null } }, data: { after_at: null, after_by: null, redo_reason: parsed.data.reason } });
      if (!back.count) return false;
      await tx.recceInstall.update({ where: { recce_id: id }, data: { finished_at: null } });
      await tx.recce.update({ where: { id }, data: { updated_at: new Date() } });
      return true;
    });
    if (!sent) return fail(res, 409, "This measurement has no after photo to send back.");
    await dropReportFiles(id);
    await Promise.all(
      r.install.members.map((m) => tell(m.user.id, "Installation photo sent back", `${measurementNo(r.recce_no, at)} · ${r.store_name}: ${parsed.data.reason}`, "warning", id)),
    );
    res.json(await present(await reload(id), req));
  } catch (err) {
    serverError(res, "redo", err);
  }
}
