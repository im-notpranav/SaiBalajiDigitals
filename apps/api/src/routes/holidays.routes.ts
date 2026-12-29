import { Router } from "express";
import { z } from "zod";
import { authenticate, authorize } from "../middlewares/auth.middleware";
import { prisma } from "../utils/prisma";

/** Public holidays (owner, 2026-12-27): kept by the Admin in Master Library, read by all staff. */
const router = Router();
router.use(authenticate);

const bodySchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), "Pick a date").refine((d) => d >= "2020" && d < "2100", "Check the year of the date"),
  name: z.string().trim().min(2, "Write the holiday's name").max(80),
});
const out = (h: { id: number; day: Date; name: string }) => ({ id: h.id, day: h.day.toISOString().slice(0, 10), name: h.name });

router.get("/", async (_req, res, next) => {
  try {
    res.json({ holidays: (await prisma.publicHoliday.findMany({ orderBy: { day: "asc" } })).map(out) });
  } catch (err) {
    next(err);
  }
});

router.post("/", authorize("ADMIN"), async (req, res, next) => {
  try {
    const b = bodySchema.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the details." });
    const day = new Date(`${b.data.day}T00:00:00Z`);
    if (await prisma.publicHoliday.findUnique({ where: { day } })) return res.status(409).json({ message: "This date already has a holiday." });
    res.status(201).json(out(await prisma.publicHoliday.create({ data: { day, name: b.data.name } })));
  } catch (err) {
    next(err);
  }
});

const importSchema = z.object({ rows: z.array(bodySchema).min(1, "The sheet has no holidays.").max(200, "Up to 200 holidays at a time.") });

/** A year's list from Excel. A date that already has a holiday is left as it is. */
router.post("/import", authorize("ADMIN"), async (req, res, next) => {
  try {
    const b = importSchema.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the sheet." });
    const { count } = await prisma.publicHoliday.createMany({ data: b.data.rows.map((r) => ({ day: new Date(`${r.day}T00:00:00Z`), name: r.name })), skipDuplicates: true });
    res.status(201).json({ added: count, skipped: b.data.rows.length - count });
  } catch (err) {
    next(err);
  }
});

router.put("/:id", authorize("ADMIN"), async (req, res, next) => {
  try {
    const b = bodySchema.safeParse(req.body);
    if (!b.success) return res.status(400).json({ message: b.error.issues[0]?.message ?? "Check the details." });
    const id = Number(req.params.id) || 0;
    const day = new Date(`${b.data.day}T00:00:00Z`);
    if (await prisma.publicHoliday.findFirst({ where: { day, id: { not: id } } })) return res.status(409).json({ message: "This date already has a holiday." });
    const { count } = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
      return tx.publicHoliday.updateMany({ where: { id }, data: { day, name: b.data.name } });
    });
    if (!count) return res.status(404).json({ message: "Holiday not found" });
    res.json({ id, ...b.data });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id", authorize("ADMIN"), async (req, res, next) => {
  try {
    const { count } = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${String(req.user!.id)}, true)`;
      return tx.publicHoliday.deleteMany({ where: { id: Number(req.params.id) || 0 } });
    });
    if (!count) return res.status(404).json({ message: "Holiday not found" });
    res.json({ message: "Holiday removed" });
  } catch (err) {
    next(err);
  }
});

export default router;
