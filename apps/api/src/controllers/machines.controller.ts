import { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../utils/prisma";
import { holdsRole, withRole } from "../utils/roles";
import { notifyRole } from "../services/notifications.service";
import { notifyNewMachineWork, waitingLines } from "../services/machine-notices";
import { serializeDecimals } from "../utils/serialize";
import {
  MAX_MACHINES_PER_LINE,
  WAITING_PART,
  isWaitingPart,
  lineMachinesInclude,
  partSelect,
  partToSendBack,
  sendLineBack,
  setLineMachines,
} from "../utils/line-machines";
import { OTHERS_LINE } from "../utils/install";
import { CLOSED_STATUSES } from "../utils/order-status";
import { OPEN_WORK, isOpenWork, machinesToFinish, operatorTodo } from "../utils/operator-lines";
import { PRINTABLE, isPrintable, isUrgent } from "../utils/redo";
import { machineIdsOf } from "../services/operator-work";
import { recomputeOrderStatus } from "../utils/order-derive";
import { announceInstalled } from "./orders.controller";
import { machineBranch, machineLabel, machinesExist, machinesInBranch, mediaMachinesSelect, setMediaMachines, withDefaultMachines } from "../utils/media-machines";

/**
 * Machines and the operators' queue. Each line item has default machines, one or several; a
 * new line takes them (database triggers fill them) and waits in each one's queue for every
 * operator on that machine, who marks it complete with no start before it (owner, 2026-12-29;
 * services/operator-work.ts). An operator who can't do a line rejects
 * it with a reason and it goes to the Production Executive, who may change a line's machine at
 * any time. A line may be on several machines at once (utils/line-machines.ts).
 */

const sNo = (n: number) => `S${String(n).padStart(2, "0")}`;

const machineSchema = z.object({
  name: z.string().trim().min(1, "Give the machine a name.").max(60),
  is_active: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(999).optional(),
  /** Work on it is given to others, so production never sees its lines. */
  no_production: z.boolean().optional(),
  /** Its line items are material given from stock, which a CSM cannot order (utils/outward.ts). */
  is_outward: z.boolean().optional(),
});
/** A machine is put in its branch when it is added, and stays there. */
const newMachineSchema = machineSchema.extend({ branch_id: z.number().int().positive().optional() });
const machineIdSchema = z.object({ machine_id: z.number().int().positive().nullable() });
/** An operator's machines, any number. A single machine_id is what older pages send. */
const operatorMachinesSchema = z.union([
  z.object({ machine_ids: z.array(z.number().int().positive()).max(50) }),
  machineIdSchema.transform((v) => ({ machine_ids: v.machine_id ? [v.machine_id] : [] })),
]);
const reasonSchema = z.object({
  reason: z.string().trim().min(3, "Give a reason.").max(500),
  /** On a line with several machines: which one. */
  machine_id: z.number().int().positive().optional(),
});
const startSchema = z.object({ machine_id: z.number().int().positive().optional() });
/** A line's machines: any number up to the limit, or one as older pages send. */
const lineMachinesSchema = z.union([
  z.object({ machine_ids: z.array(z.number().int().positive()).max(MAX_MACHINES_PER_LINE) }),
  machineIdSchema.transform((v) => ({ machine_ids: v.machine_id ? [v.machine_id] : [] })),
]);

const fail = (res: Response, err: unknown, where: string) => {
  console.error(where, err);
  return res.status(500).json({ message: "Internal server error" });
};

/** `machines` rows flattened to the ids the pages use. */
const withMachineIds = <T extends { machines: { machine_id: number }[] }>({ machines, ...rest }: T) => ({
  ...rest,
  machine_ids: machines.map((m) => m.machine_id),
});

// --- Machines ---------------------------------------------------------------

/** GET /api/machines — every machine with how many operators and line items use it. */
export const listMachines = async (_req: Request, res: Response) => {
  try {
    const machines = await prisma.machine.findMany({
      orderBy: [{ sort_order: "asc" }, { name: "asc" }],
      include: { ...machineBranch, _count: { select: { workedBy: { where: { user: { is_active: true, deleted_at: null, ...withRole("PRODUCTION") } } }, media: true } } },
    });
    return res.json({
      machines: machines.map((m) => ({
        id: m.id,
        name: machineLabel(m),
        branch_id: m.branch_id,
        is_active: m.is_active,
        sort_order: m.sort_order,
        no_production: m.no_production,
        is_outward: m.is_outward,
        operator_count: m._count.workedBy,
        media_count: m._count.media,
      })),
    });
  } catch (err) {
    return fail(res, err, "listMachines");
  }
};

/** POST /api/machines — super admin. In a branch not open yet too, so it can be made ready first. */
export const createMachine = async (req: Request, res: Response) => {
  try {
    const parsed = newMachineSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
    const branch = await prisma.branch.findFirst({ where: parsed.data.branch_id ? { id: parsed.data.branch_id } : { is_default: true } });
    if (!branch) return res.status(400).json({ message: "Pick a branch." });
    const clash = await prisma.machine.findFirst({ where: { branch_id: branch.id, name: { equals: parsed.data.name, mode: "insensitive" } } });
    if (clash) return res.status(409).json({ message: `${clash.name} is already a machine in ${branch.name}.` });
    const max = await prisma.machine.aggregate({ _max: { sort_order: true } });
    const machine = await prisma.machine.create({
      data: { name: parsed.data.name, sort_order: parsed.data.sort_order ?? (max._max.sort_order ?? 0) + 1, no_production: parsed.data.no_production, is_outward: parsed.data.is_outward, branch_id: branch.id },
    });
    return res.status(201).json({ machine });
  } catch (err) {
    return fail(res, err, "createMachine");
  }
};

/** PATCH /api/machines/:id — super admin: rename, reorder, or switch off. */
export const updateMachine = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = machineSchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
    const current = await prisma.machine.findUnique({ where: { id } });
    if (!current) return res.status(404).json({ message: "Machine not found." });
    if (parsed.data.name) {
      const clash = await prisma.machine.findFirst({ where: { id: { not: id }, branch_id: current.branch_id, name: { equals: parsed.data.name, mode: "insensitive" } } });
      if (clash) return res.status(409).json({ message: `${clash.name} is already a machine.` });
    }
    const machine = await prisma.machine.update({ where: { id }, data: parsed.data });
    return res.json({ machine });
  } catch (err) {
    return fail(res, err, "updateMachine");
  }
};

/** GET /api/machines/setup — line items with their default machines, and operators with theirs. */
export const machineSetup = async (_req: Request, res: Response) => {
  try {
    const [machines, media, operators] = await Promise.all([
      prisma.machine.findMany({ orderBy: [{ sort_order: "asc" }, { name: "asc" }], include: machineBranch }),
      prisma.media.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, is_active: true, ...mediaMachinesSelect } }),
      prisma.user.findMany({
        where: { ...withRole("PRODUCTION"), deleted_at: null },
        orderBy: { name: "asc" },
        select: { id: true, name: true, username: true, is_active: true, branch_id: true, machines: { select: { machine_id: true } } },
      }),
    ]);
    // A branch's own page counts a line item made only elsewhere as having no machine.
    const known = new Set(machines.map((m) => m.id));
    const items = media.map(withDefaultMachines).map((m) => ({ ...m, default_machine_ids: m.default_machine_ids.filter((x) => known.has(x)) }));
    return res.json({ machines: machines.map((m) => ({ ...m, name: machineLabel(m) })), media: items, operators: operators.map(withMachineIds) });
  } catch (err) {
    return fail(res, err, "machineSetup");
  }
};

/** PUT /api/machines/media/:id {machine_ids} — super admin: a line item's default machines, any number. */
export const setMediaMachine = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = lineMachinesSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: `Pick up to ${MAX_MACHINES_PER_LINE} machines.` });
    const ids = parsed.data.machine_ids;
    if (!(await machinesExist(prisma, ids))) return res.status(400).json({ message: "Machine not found." });
    if (!(await prisma.media.findUnique({ where: { id }, select: { id: true } }))) return res.status(404).json({ message: "Line item not found." });
    const media = await prisma.$transaction(async (tx) => {
      await setMediaMachines(tx, id, ids);
      return tx.media.findUniqueOrThrow({ where: { id }, select: { id: true, name: true, is_active: true, ...mediaMachinesSelect } });
    });
    return res.json({ media: withDefaultMachines(media) });
  } catch (err) {
    return fail(res, err, "setMediaMachine");
  }
};

/** PUT /api/machines/operators/:id — the PM or super admin: the machines an operator works. */
export const setOperatorMachine = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = operatorMachinesSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Pick the machines." });
    const ids = [...new Set(parsed.data.machine_ids)];
    const op = await prisma.user.findUnique({ where: { id } });
    if (!op || !holdsRole(op, "PRODUCTION")) return res.status(404).json({ message: "Operator not found." });
    if (!(await machinesExist(prisma, ids))) return res.status(400).json({ message: "Machine not found." });
    const had = await prisma.operatorMachine.findMany({ where: { user_id: id }, select: { machine_id: true } });
    const added = ids.filter((x) => !had.some((h) => h.machine_id === x));
    if (await prisma.machine.count({ where: { id: { in: added }, branch_id: { not: op.branch_id } } }))
      return res.status(400).json({ message: "Pick machines of the operator's own branch." });
    await prisma.$transaction([
      prisma.operatorMachine.deleteMany({ where: { user_id: id } }),
      prisma.operatorMachine.createMany({ data: ids.map((machine_id) => ({ user_id: id, machine_id })) }),
    ]);
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "setOperatorMachine");
  }
};

// --- The machine queue ------------------------------------------------------

const lineSelect = {
  id: true,
  s_no: true,
  media: true,
  width_inches: true,
  height_inches: true,
  qty: true,
  total_sft: true,
  machine_id: true,
  machine_assigned_at: true,
  started_at: true,
  started_by: true,
  returned_reason: true,
  returned_at: true,
  is_flagged: true,
  flag_reason: true,
  redo_kind: true,
  redo_state: true,
  redo_reason: true,
  redo_at: true,
  is_transport: true,
  production_completed: true,
  installed_at: true,
  orderStore: { select: { s_no: true, store_name: true, location: true, no_printing: true } },
  order: { select: { id: true, order_no: true, branch_id: true, status: true, cancelled_at: true, client_name: true, date: true, created_by: true, creator_name: true, design_path: true } },
  assignments: { select: { user_id: true, completed: true, assigned_at: true, user: { select: { id: true, name: true } } } },
  /** Every machine when the line needs more than one; empty for one machine. */
  parts: { select: partSelect, orderBy: { machine_id: "asc" } },
} as const;

/** A line's age runs from its order's date; a line made again, from when it was asked for. */
const since = (l: { redo_at: Date | null; order: { date: Date } }) => l.redo_at ?? l.order.date;
const urgentThenOldest = <L extends { id: number; redo_at: Date | null; redo_kind: string | null; redo_state: string | null; order: { date: Date } }>(a: L, b: L) =>
  Number(isUrgent(b)) - Number(isUrgent(a)) || since(a).getTime() - since(b).getTime() || a.id - b.id;

/**
 * GET /api/production/my-queue — everything this operator can complete now: the lines on their
 * machines and the lines given to them, in one list (owner, 2026-12-29). Urgent reprints first, then
 * the oldest. A line on several of their machines comes once for each. No money.
 */
export const myQueue = async (req: Request, res: Response) => {
  try {
    const me = req.user!.id;
    const [machines, found] = await Promise.all([
      prisma.machine.findMany({ where: { workedBy: { some: { user_id: me } } }, orderBy: [{ sort_order: "asc" }, { name: "asc" }] }),
      prisma.orderItem.findMany({
        where: operatorTodo(me),
        select: { ...lineSelect, machine: { select: { id: true, name: true } } },
        orderBy: [{ order: { date: "asc" } }, { id: "asc" }],
        take: 2000,
      }),
    ]);
    const ids = machines.map((m) => m.id);
    const lines = found.sort(urgentThenOldest).flatMap((l) =>
      machinesToFinish(l, { status: l.order.status, cancelled_at: l.order.cancelled_at, no_printing: l.orderStore.no_printing }, me, ids).map((machine_id) => {
        const part = l.parts.find((p) => p.machine_id === machine_id);
        const mine = l.assignments.find((a) => a.user_id === me);
        return {
          ...l,
          machine_id,
          machine: part?.machine ?? (machine_id ? l.machine : null),
          since: since(l),
          given_at: part?.assigned_at ?? l.machine_assigned_at ?? mine?.assigned_at ?? null,
          urgent: isUrgent(l),
          warranty: l.redo_kind === "WARRANTY",
        };
      }),
    );
    return res.json({ machines, lines: serializeDecimals(lines) });
  } catch (err) {
    return fail(res, err, "myQueue");
  }
};

/**
 * GET /api/production/machine-queue — the operator's machines and the lines waiting on them. A line
 * on several of their machines comes once for each, with that machine's id. Kept, with the two start
 * calls below, for pages left open since before the one list (2026-12-29).
 */
export const myMachineQueue = async (req: Request, res: Response) => {
  try {
    const machines = await prisma.machine.findMany({
      where: { workedBy: { some: { user_id: req.user!.id } } },
      orderBy: [{ sort_order: "asc" }, { name: "asc" }],
    });
    if (machines.length === 0) return res.json({ machines: [], lines: [] });
    const ids = machines.map((m) => m.id);
    const found = await prisma.orderItem.findMany({
      where: {
        production_completed: false,
        installed_at: null,
        AND: [PRINTABLE, OPEN_WORK],
        OR: [
          { machine_id: { in: ids }, returned_at: null, assignments: { none: {} }, parts: { none: {} } },
          { parts: { some: { machine_id: { in: ids }, ...WAITING_PART } } },
        ],
      },
      select: lineSelect,
      orderBy: [{ order: { date: "asc" } }, { id: "asc" }],
      // An order can hold 150 lines a store (owner, 2026-12-25), so this is well above one order.
      take: 2000,
    });
    const lines = found.flatMap((l) =>
      l.parts.length === 0
        ? [l]
        : l.parts
            .filter((p) => ids.includes(p.machine_id) && isWaitingPart(p))
            .map((p) => ({ ...l, machine_id: p.machine_id, machine_assigned_at: p.assigned_at })),
    );
    return res.json({ machines, lines: serializeDecimals(lines) });
  } catch (err) {
    return fail(res, err, "myMachineQueue");
  }
};

/**
 * One operator takes one line. From the machine queue the first to start takes it; on a line
 * already given to them it records the start. On a line with several machines they take one
 * machine's part, and `asked` says which.
 */
async function takeLine(user: { id: number }, id: number, myMachines: number[], asked?: number): Promise<{ status: number; body: Record<string, unknown> }> {
  const line = await prisma.orderItem.findUnique({ where: { id }, select: { ...lineSelect, order: { select: { id: true, order_no: true, status: true, cancelled_at: true } } } });
  if (!line) return { status: 404, body: { message: "Line not found." } };
  if (line.production_completed || line.installed_at) return { status: 400, body: { message: "This line is already made." } };
  if (!isPrintable(line)) return { status: 400, body: { message: "This line waits for the admin's approval." } };
  if (!isOpenWork(line.order, line)) return { status: 400, body: { message: line.order.cancelled_at ? "This order is cancelled." : "This order is closed." } };

  if (line.parts.length > 0) {
    const running = line.parts.some((p) => p.started_by === user.id && !p.completed_at && (!asked || p.machine_id === asked));
    if (running) return { status: 200, body: { ok: true, taken: false } };
    const onMine = line.parts.filter((p) => myMachines.includes(p.machine_id) && (!asked || p.machine_id === asked));
    if (onMine.length === 0) return { status: 403, body: { message: "This line is not on your machines." } };
    const part = onMine.find(isWaitingPart);
    if (!part) {
      const first = onMine[0]!;
      return { status: 409, body: {
        message: first.returned_at
          ? "This line was sent to the Production Executive."
          : first.completed_at
            ? `${first.machine.name} is already done on this line.`
            : `${first.starter?.name ?? "Another operator"} already took this line on ${first.machine.name}.`,
      } };
    }
    const got = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const now = new Date();
      const claim = await tx.orderItemMachine.updateMany({
        where: { order_item_id: id, machine_id: part.machine_id, ...WAITING_PART },
        data: { started_at: now, started_by: user.id },
      });
      if (claim.count === 0) return false;
      // Someone who finished their part on one machine is working on the line again.
      await tx.orderItemAssignment.upsert({
        where: { order_item_id_user_id: { order_item_id: id, user_id: user.id } },
        create: { order_item_id: id, user_id: user.id, assigned_by: user.id },
        update: { completed: false, completed_at: null },
      });
      await tx.orderItem.updateMany({ where: { id, started_at: null }, data: { started_at: now, started_by: user.id } });
      return true;
    });
    if (!got) return { status: 409, body: { message: "Another operator started this line first." } };
    return { status: 200, body: { ok: true, taken: true } };
  }

  const mine = line.assignments.find((a) => a.user_id === user.id);
  if (mine) {
    if (!line.started_at) await prisma.orderItem.update({ where: { id }, data: { started_at: new Date(), started_by: user.id } });
    return { status: 200, body: { ok: true, taken: false } };
  }
  if (line.assignments.length > 0) {
    return { status: 409, body: { message: `${line.assignments.map((a) => a.user.name).join(", ")} already took this line.` } };
  }
  if (!line.machine_id || !myMachines.includes(line.machine_id)) return { status: 403, body: { message: "This line is not on your machines." } };
  if (line.returned_at) return { status: 409, body: { message: "This line was sent to the Production Executive." } };

  const taken = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
    // Only one operator can move started_at off null: that one takes the line.
    const claim = await tx.orderItem.updateMany({ where: { id, started_at: null }, data: { started_at: new Date(), started_by: user.id } });
    if (claim.count === 0) return false;
    const already = await tx.orderItemAssignment.count({ where: { order_item_id: id } });
    if (already > 0) return false;
    await tx.orderItemAssignment.create({ data: { order_item_id: id, user_id: user.id, assigned_by: user.id } });
    return true;
  });
  if (!taken) return { status: 409, body: { message: "Another operator started this line first." } };
  return { status: 200, body: { ok: true, taken: true } };
}

/** POST /api/production/lines/:id/start {machine_id?} — the operator starts a line (takeLine). */
export const startLine = async (req: Request, res: Response) => {
  try {
    const wanted = startSchema.safeParse(req.body ?? {});
    if (!wanted.success) return res.status(400).json({ message: "Pick a machine." });
    const { status, body } = await takeLine(req.user!, Number(req.params.id), await machineIdsOf(req.user!.id), wanted.data.machine_id);
    return res.status(status).json(body);
  } catch (err) {
    return fail(res, err, "startLine");
  }
};

const startManySchema = z.object({
  lines: z.array(z.object({ id: z.number().int().positive(), machine_id: z.number().int().positive().nullish() })).min(1).max(200),
});

/**
 * POST /api/production/lines/start-many {lines: [{id, machine_id?}]} — the operator downloads a
 * sheet of waiting lines to work from, so those lines become theirs (owner, 2026-12-25). `failed`
 * lists the ones they did not get, with why; the rest are taken.
 */
export const startLines = async (req: Request, res: Response) => {
  try {
    const parsed = startManySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Select up to 200 lines at a time." });
    const machines = await machineIdsOf(req.user!.id);
    const failed: { id: number; machine_id: number | null; message: string }[] = [];
    let taken = 0;
    for (const l of parsed.data.lines) {
      const r = await takeLine(req.user!, l.id, machines, l.machine_id ?? undefined);
      if (r.status === 200) taken++;
      else failed.push({ id: l.id, machine_id: l.machine_id ?? null, message: String(r.body.message) });
    }
    return res.json({ taken, failed });
  } catch (err) {
    return fail(res, err, "startLines");
  }
};

/**
 * POST /api/production/lines/:id/reject — the operator can't do a line, from the queue or
 * their own: it leaves the queue and goes to the Production Manager with the reason.
 */
export const rejectLine = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = reasonSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Give a reason." });
    const user = req.user!;
    const myMachines = await machineIdsOf(user.id);
    const line = await prisma.orderItem.findUnique({ where: { id }, select: lineSelect });
    if (!line) return res.status(404).json({ message: "Line not found." });
    const part = line.parts.length ? partToSendBack(line.parts, user.id, myMachines, parsed.data.machine_id) : null;
    const mine = line.assignments.find((a) => a.user_id === user.id);
    const inMyQueue = !!part || line.assignments.length === 0 && !!line.machine_id && myMachines.includes(line.machine_id) && !line.returned_at;
    if (line.parts.length ? !part && !mine : !mine && !inMyQueue) return res.status(403).json({ message: "This line is not yours or on your machines." });
    if ((!part && mine?.completed) || line.production_completed) return res.status(400).json({ message: "This line is already made." });

    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      await sendLineBack(tx, line, user.id, parsed.data.reason, part);
    });
    const where = line.orderStore ? `${sNo(line.orderStore.s_no)} ` : "";
    const on = part ? ` on ${part.machine.name}` : "";
    await notifyRole(
      "PRODUCTION_MANAGER",
      `Line rejected on ${line.order.order_no}`,
      `${user.name} can't do ${where}line ${line.s_no} (${line.media})${on}: ${parsed.data.reason}. Change its machine.`,
      "warning",
      line.order.id,
    ).catch(() => {});
    return res.json({ ok: true });
  } catch (err) {
    return fail(res, err, "rejectLine");
  }
};

/**
 * PATCH /api/production/lines/:id/machine {machine_ids} — the PM says which machines a line is on,
 * at any time. A machine that stays keeps its operator; work not yet finished on one that goes
 * leaves its operator, and a machine that is new queues the line.
 */
export const changeLineMachine = async (req: Request, res: Response) => {
  try {
    const id = Number(req.params.id);
    const parsed = lineMachinesSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Pick a machine." });
    const machineIds = [...new Set(parsed.data.machine_ids)];
    const line = await prisma.orderItem.findUnique({ where: { id }, include: { ...lineMachinesInclude, order: { select: { id: true, order_no: true, client_name: true, status: true, branch_id: true } } } });
    if (!line) return res.status(404).json({ message: "Line not found." });
    if (line.production_completed || line.installed_at) return res.status(400).json({ message: "This line is already made." });
    if (!(await machinesInBranch(prisma, machineIds, line.order.branch_id))) {
      return res.status(400).json({ message: "Pick an active machine of the order's branch." });
    }
    const user = req.user!;
    const waitingBefore = await waitingLines(line.order_id);
    const status = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      await setLineMachines(tx, line, machineIds);
      // A warranty job on a closed order moves nothing on the order itself.
      if (CLOSED_STATUSES.includes(line.order.status)) return line.order.status;
      // A line given to others is installed at once (2026-12-25).
      return recomputeOrderStatus(tx, line.order_id);
    });
    if (status === "Installed" && line.order.status === "Active") await announceInstalled(line.order, user);
    await notifyNewMachineWork(line.order_id, waitingBefore);
    const fresh = await prisma.orderItem.findUnique({ where: { id }, select: lineSelect });
    return res.json({ line: serializeDecimals(fresh) });
  } catch (err) {
    return fail(res, err, "changeLineMachine");
  }
};

/**
 * GET /api/production/board — the Production Manager's machine board: every open line with its
 * machine, who has it, whether it was rejected, plus the machines and their operators.
 */
export const machineBoard = async (_req: Request, res: Response) => {
  try {
    const [machines, operators, lines] = await Promise.all([
      prisma.machine.findMany({ where: { is_active: true, no_production: false }, orderBy: [{ sort_order: "asc" }, { name: "asc" }], include: machineBranch }),
      prisma.user.findMany({
        where: { ...withRole("PRODUCTION"), is_active: true, deleted_at: null },
        orderBy: { name: "asc" },
        select: { id: true, name: true, machines: { select: { machine_id: true } } },
      }),
      prisma.orderItem.findMany({
        where: { production_completed: false, installed_at: null, AND: [PRINTABLE, OPEN_WORK], NOT: OTHERS_LINE },
        select: lineSelect,
        orderBy: [{ order: { date: "asc" } }, { id: "asc" }],
        take: 2000,
      }),
    ]);
    const completedToday = await prisma.orderItem.count({
      where: { production_completed: true, production_completed_at: { gte: new Date(new Date().setHours(0, 0, 0, 0)) } },
    });
    return res.json({ machines: machines.map((m) => ({ ...m, name: machineLabel(m) })), operators: operators.map(withMachineIds), lines: serializeDecimals(lines.sort(urgentThenOldest)), completed_today: completedToday });
  } catch (err) {
    return fail(res, err, "machineBoard");
  }
};
