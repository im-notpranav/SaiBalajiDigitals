import type { Request, Response } from "express";
import { notifyUser } from "../services/notifications.service";
import { qrView, savedQrs } from "../utils/pay-qr";
import { keepsPayDetailsOf } from "../utils/payment-payees";
import { prisma } from "../utils/prisma";
import { rolesOf } from "../utils/roles";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { employeeBankSchema } from "../utils/validators";

/**
 * Bank details and payment QR of every employee (owner, 2026-12-31): kept by the Admin and Cost
 * Control. A CSM gets the field staff, to add their QR, and never a bank account.
 */

const fail = (res: Response, err: unknown) => {
  console.error(err);
  return res.status(500).json({ message: "Internal server error" });
};

const bankSelect = { account_name: true, account_number: true, bank_name: true, ifsc: true, upi_number: true, updated_at: true, updater: { select: { id: true, name: true } } } as const;
const seesBank = (role: string) => role !== "CSM";
/** The Operations Head reads as an Admin; people's bank accounts are not part of that. */
const barred = (req: Request) => !!req.user!.view_only;
const ending = (n: string) => `ending ${n.slice(-4)}`;
const ACCOUNT = ["account_name", "account_number", "bank_name", "ifsc"] as const;
type Details = Record<(typeof ACCOUNT)[number] | "upi_number", string>;
/** "Test Bank account ending 1234 and UPI number ending 3210", or less when parts were left out. */
const named = (b: Details) => {
  const account = b.account_number
    ? [b.bank_name, "account", ending(b.account_number)].filter(Boolean).join(" ")
    : ACCOUNT.some((k) => b[k]) && ["bank details", b.bank_name && `(${b.bank_name})`].filter(Boolean).join(" ");
  return [account, b.upi_number && `UPI number ${ending(b.upi_number)}`].filter(Boolean).join(" and ");
};

/** GET / : everyone this person keeps the details of. */
export const listEmployeeBanks = async (req: Request, res: Response) => {
  try {
    const who = keepsPayDetailsOf(req.user!);
    if (!who || barred(req)) return res.status(403).json({ message: "You don't have access to bank details." });
    const people = await prisma.user.findMany({
      where: { AND: [who, { is_active: true }] },
      select: { id: true, name: true, username: true, role: true, extra_roles: true, branch: { select: { id: true, name: true } }, bank: { select: bankSelect } },
      orderBy: { name: "asc" },
    });
    const withBank = seesBank(req.user!.role);
    const qrs = await savedQrs(prisma, people.map((p) => p.id));
    res.setHeader("Cache-Control", "no-store");
    return res.json({ people: people.map(({ extra_roles, bank, ...p }) => ({ ...p, bank: withBank ? bank : null, roles: rolesOf({ role: p.role, extra_roles }), qr: qrView(qrs.get(p.id)) })) });
  } catch (err) {
    return fail(res, err);
  }
};

/** Loads the employee when this person keeps their bank details, or answers the request. */
async function employeeOf(req: Request, res: Response) {
  const id = Number(req.params.userId);
  const who = seesBank(req.user!.role) && !barred(req) ? keepsPayDetailsOf(req.user!) : null;
  const person = who && Number.isInteger(id) ? await prisma.user.findFirst({ where: { AND: [who, { id }] }, select: { id: true, name: true, bank: { select: bankSelect } } }) : null;
  if (!person) res.status(404).json({ message: "You can't open this person's bank details." });
  return person;
}

/** GET /:userId */
export const getEmployeeBank = async (req: Request, res: Response) => {
  try {
    const person = await employeeOf(req, res);
    if (!person) return;
    res.setHeader("Cache-Control", "no-store");
    return res.json({ bank: person.bank });
  } catch (err) {
    return fail(res, err);
  }
};

/** PUT /:userId: any of the details, a UPI number alone included. `{ bank: null }`, or all of them blank, removes them. */
export const saveEmployeeBank = async (req: Request, res: Response) => {
  try {
    const person = await employeeOf(req, res);
    if (!person) return;
    const actor = req.user!;
    const removing = req.body?.bank === null;
    const parsed = removing ? null : employeeBankSchema.safeParse(req.body?.bank);
    if (parsed && !parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const before = person.bank;
    // A page opened before the UPI number existed does not send one, and must not wipe it.
    const sent: Details | null = parsed && { ...parsed.data, upi_number: parsed.data.upi_number ?? before?.upi_number ?? "" };
    const next = sent && Object.values(sent).some(Boolean) ? sent : null;
    const same = ([...ACCOUNT, "upi_number"] as const).every((k) => before?.[k] === next?.[k]);
    if (same) return res.json({ bank: before });

    const bank = await prisma.$transaction(async (tx) => {
      // The log names the account by its last digits only: more people read it than may see the number.
      const masked = (b: Details | null) => (b ? { bank: b.bank_name, account: b.account_number && ending(b.account_number), upi: b.upi_number && ending(b.upi_number) } : {});
      await tx.auditLog.create({
        data: { table_name: "EmployeeBank", record_id: person.id, action: !before ? "INSERT" : next ? "UPDATE" : "DELETE", changed_by: actor.id, user_name: actor.name, old_data: { name: person.name, ...masked(before) }, new_data: { name: person.name, ...masked(next) } },
      });
      if (!next) {
        await tx.employeeBank.deleteMany({ where: { user_id: person.id } });
        return null;
      }
      const data = { ...next, updated_by: actor.id };
      return tx.employeeBank.upsert({ where: { user_id: person.id }, create: { user_id: person.id, ...data }, update: data, select: bankSelect });
    });
    // Money may go to this account, so its owner hears of every change.
    if (person.id !== actor.id)
      await notifyUser(
        person.id,
        next ? "Your bank details were updated" : "Your bank details were removed",
        next ? `${actor.name} saved your ${named(next)}. Tell the Admin if it is not yours.` : `${actor.name} removed your bank details from SBD BMS.`,
        "info",
      ).catch((err) => console.error("[employee-bank] notify:", err));
    return res.json({ bank });
  } catch (err) {
    return fail(res, err);
  }
};
