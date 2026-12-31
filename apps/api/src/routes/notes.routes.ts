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
export default router;
