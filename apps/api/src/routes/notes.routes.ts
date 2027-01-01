import { isDeepStrictEqual } from "node:util";
import { Router } from "express";
import { z } from "zod";
import { authenticate } from "../middlewares/auth.middleware";
import { prisma } from "../utils/prisma";

const router = Router();
router.use(authenticate);
const staff = { is_active: true, deleted_at: null, role: { not: "CLIENT" as const } };
const id = z.number().int().positive().max(2147483647);
const share = z.object({ userId: id, edit: z.boolean() });
const schema = z
  .object({
    id: id.optional(),
    version: id.optional(),
    title: z.string().trim().max(180),
    body: z.string().max(30000),
    items: z
      .array(z.object({ text: z.string().trim().min(1).max(500), done: z.boolean() }))
      .max(200),
    colour: z.enum(["Ivory", "Honey", "Mint", "Sky", "Rose", "Lilac"]),
    orderRef: z.string().max(120),
    pinned: z.boolean(),
    archived: z.boolean(),
    reminder: z.string().datetime().nullable(),
    trashed: z.boolean(),
    shares: z.array(share).max(500),
  })
  .refine((n) => n.title || n.body.trim() || n.items.length);

router.get("/", async (req, res, next) => {
  try {
    const userId = req.user!.id;
    res.set("Cache-Control", "private, no-store");
    const visible = { userId, note: { OR: [{ ownerId: userId }, { trashed: false }] } };
    if (req.query.due) {
      const due = await prisma.noteAccess.count({
        where: { ...visible, reminder: { lte: new Date() }, note: { trashed: false } },
      });
      res.json({ due });
      return;
    }
    const rows = await prisma.noteAccess.findMany({
      where: visible,
      include: {
        note: {
          include: {
            owner: { select: { name: true } },
            access: { select: { userId: true, edit: true } },
          },
        },
      },
      orderBy: { note: { updatedAt: "desc" } },
    });
    const people = await prisma.user.findMany({
      where: { ...staff, id: { not: userId } },
      select: { id: true, name: true, role: true },
      orderBy: { name: "asc" },
    });
    res.json({
      people,
      notes: rows.map(({ note, pinned, archived, reminder, edit }) => {
        const { access, owner, ...data } = note;
        const mine = data.ownerId === userId;
        return {
          ...data,
          ownerName: owner.name,
          mine,
          edit,
          pinned,
          archived,
          reminder,
          shares: mine ? access.filter((a) => a.userId !== userId) : [],
        };
      }),
    });
  } catch (e) {
    next(e);
  }
});

router.post("/", async (req, res, next) => {
  try {
    const userId = req.user!.id;
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ message: "Check note length, checklist and reminder." });
      return;
    }
    const {
      id: noteId,
      version,
      pinned,
      archived,
      reminder,
      shares,
      trashed,
      ...content
    } = parsed.data;
    const prefs = { pinned, archived, reminder: reminder ? new Date(reminder) : null };
    const status = await prisma.$transaction(async (tx) => {
      const row = noteId
        ? await tx.noteAccess.findUnique({
            where: { noteId_userId: { noteId, userId } },
            include: { note: true },
          })
        : null;
      if (noteId && (!row || (row.note.trashed && row.note.ownerId !== userId))) return 404;
      const mine = !row || row.note.ownerId === userId;
      if (mine) {
        const ids = shares.map((s) => s.userId);
        if (
          ids.includes(userId) ||
          ids.length !== (await tx.user.count({ where: { ...staff, id: { in: ids } } }))
        )
          return 400;
      } else if (trashed || shares.length) return 403;
      if (!noteId) {
        await tx.workNote.create({
          data: {
            ...content,
            ownerId: userId,
            access: { create: [{ userId, edit: true, ...prefs }, ...shares] },
          },
        });
        return 201;
      }
      if (!row || version !== row.note.version) return 409;
      if (row.edit) {
        const result = await tx.workNote.updateMany({
          where: { id: noteId, version },
          data: { ...content, trashed, version: { increment: 1 } },
        });
        if (!result.count) return 409;
      } else if (
        Object.entries(content).some(
          ([k, v]) => !isDeepStrictEqual(v, row.note[k as keyof typeof row.note]),
        )
      ) {
        return 403;
      }
      if (mine) {
        await tx.noteAccess.deleteMany({
          where: { noteId, userId: { notIn: [userId, ...shares.map((s) => s.userId)] } },
        });
        for (const s of shares)
          await tx.noteAccess.upsert({
            where: { noteId_userId: { noteId, userId: s.userId } },
            create: { noteId, ...s },
            update: { edit: s.edit },
          });
      }
      await tx.noteAccess.update({ where: { noteId_userId: { noteId, userId } }, data: prefs });
      return 200;
    });
    res
      .status(status)
      .json({
        message:
          status === 409
            ? "Note changed. Reopen it before saving."
            : status >= 400
              ? "Check access and selected employees."
              : "Saved",
      });
  } catch (e) {
    next(e);
  }
});

const ID = /^\d{1,9}$/;
router.param("id", (_req, res, next, value) => {
  if (ID.test(value)) next();
  else res.status(404).json({ message: "Note not found." });
});
const GONE = { message: "This note is no longer there." };
/** What this person has to do with the note: null when it is not theirs to see. */
const seat = async (noteId: number, userId: number) => {
  const row = await prisma.noteAccess.findUnique({
    where: { noteId_userId: { noteId, userId } },
    include: { note: { select: { ownerId: true, trashed: true, owner: { select: { name: true } } } } },
  });
  if (!row) return null;
  const mine = row.note.ownerId === userId;
  return row.note.trashed && !mine ? null : { mine, trashed: row.note.trashed, owner: row.note.owner.name };
};

/** To the trash and back (owner, 2027-01-01). It leaves everyone's list, so only its writer may. */
router.post("/:id/trash", async (req, res, next) => {
  try {
    const noteId = Number(req.params.id);
    const userId = req.user!.id;
    const parsed = z.object({ trashed: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ message: "Say if the note goes to the trash or comes back." });
    const at = await seat(noteId, userId);
    if (!at) return void res.status(404).json(GONE);
    if (!at.mine) return void res.status(403).json({ message: `Only ${at.owner} can move this note to the trash. You can remove it from your own list.` });
    // Someone with the note open is told that it changed, and does not save over this.
    await prisma.workNote.updateMany({ where: { id: noteId, ownerId: userId, trashed: !parsed.data.trashed }, data: { trashed: parsed.data.trashed, version: { increment: 1 } } });
    res.json({ message: parsed.data.trashed ? "Moved to trash" : "Note restored" });
  } catch (e) {
    next(e);
  }
});

/** A note someone shared leaves this person's list alone; its writer and the others keep it. */
router.post("/:id/leave", async (req, res, next) => {
  try {
    const noteId = Number(req.params.id);
    const userId = req.user!.id;
    const at = await seat(noteId, userId);
    if (!at) return void res.status(404).json(GONE);
    if (at.mine) return void res.status(409).json({ message: "This is your own note. Move it to the trash instead." });
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.noteAccess.deleteMany({ where: { noteId, userId, note: { ownerId: { not: userId } } } });
      // A copy the writer has open still lists this person: saving it must not bring the note back here.
      if (count) await tx.workNote.update({ where: { id: noteId }, data: { version: { increment: 1 } } });
    });
    res.json({ message: "Removed from your notes" });
  } catch (e) {
    next(e);
  }
});

/** For good, and only from the trash. */
router.delete("/:id", async (req, res, next) => {
  try {
    const noteId = Number(req.params.id);
    const userId = req.user!.id;
    const at = await seat(noteId, userId);
    if (!at) return void res.status(404).json(GONE);
    if (!at.mine) return void res.status(403).json({ message: `Only ${at.owner} can delete this note.` });
    const { count } = await prisma.workNote.deleteMany({ where: { id: noteId, ownerId: userId, trashed: true } });
    if (!count) return void res.status(409).json({ message: "Move the note to the trash first." });
    res.json({ message: "Deleted for good" });
  } catch (e) {
    next(e);
  }
});
export default router;
