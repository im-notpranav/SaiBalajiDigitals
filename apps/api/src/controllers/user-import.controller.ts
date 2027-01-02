import { writeBook } from "../utils/title-book";
import { guardRoster } from "../utils/roster";
import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import * as xlsx from "xlsx";
import type { RowProblem } from "../utils/upload-problems";
import { prisma } from "../utils/prisma";
import { branchProblemOf } from "../utils/branches";
import { ROLE_LABEL } from "../utils/roles";
import { indianMobile } from "../utils/validators";
import { linkCsmCode } from "./users.controller";
import { PASSWORD_HASH_ROUNDS } from "../utils/passwords";

/**
 * The staff sheet (OMS User Template): Emp Code, Employee Name, User Name, Role Name, Role
 * Code (Optional), Mobile Number, Email ID, Password, Machine for operators, and Branch for people
 * who work in one (left empty, they stay where they are, or start in the default branch). The super
 * admin uploads it to add people or update them. An existing username keeps its password unless
 * the Password cell is filled. The download never carries passwords.
 */

const HEADERS = ["Emp Code", "Employee Name", "User Name", "Role Name", "Role Code (Optional)", "Mobile Number", "Email ID", "Password", "Machine", "Additional roles (reference only)", "Status (reference only)", "Branch"];

/** Role names as people write them, spelling slips included. */
const ROLE_WORDS: Record<string, string> = {
  accountant: "ACCOUNTS",
  accounts: "ACCOUNTS",
  admin: "ADMIN",
  administrator: "ADMIN",
  "client service manager": "CSM",
  csm: "CSM",
  "cost control manager": "COST_CONTROL_MANAGER",
  "cost control": "COST_CONTROL_MANAGER",
  designer: "DESIGNER",
  driver: "DRIVER",
  helper: "HELPER",
  "sub paster": "HELPER",
  "sub-paster": "HELPER",
  "operation manager": "OPERATION_MANAGER",
  "operations manager": "OPERATION_MANAGER",
  "oparation manager": "OPERATION_MANAGER",
  "operational manager": "OPERATION_MANAGER",
  "operations head": "OPERATIONS_HEAD",
  "operation head": "OPERATIONS_HEAD",
  "ops head": "OPERATIONS_HEAD",
  operator: "PRODUCTION",
  "production team": "PRODUCTION",
  production: "PRODUCTION",
  paster: "PASTER",
  // Since the 2026-12-11 rename, "Production Manager" is the old Operation Manager.
  "production manager": "OPERATION_MANAGER",
  "production executive": "PRODUCTION_MANAGER",
  "prod executive": "PRODUCTION_MANAGER",
  telecaller: "TELECALLER",
  "branch manager": "BRANCH_MANAGER",
  "branch head": "BRANCH_MANAGER",
  "petty cash executive": "PETTY_CASH_EXECUTIVE",
  "petty cash executor": "PETTY_CASH_EXECUTIVE",
  "petty cash": "PETTY_CASH_EXECUTIVE",
  "inventory executive": "INVENTORY_EXECUTIVE",
  inventory: "INVENTORY_EXECUTIVE",
  "tele caller": "TELECALLER",
  "tele-caller": "TELECALLER",
};

const COLS: Record<string, string[]> = {
  emp_code: ["emp code", "employee code", "emp. code"],
  name: ["employee name", "name"],
  username: ["user name", "username", "login"],
  role: ["role name", "role"],
  role_code: ["role code (optional)", "role code", "csm code"],
  phone: ["mobile number", "mobile", "phone", "phone number"],
  email: ["email id", "email", "mail id"],
  password: ["password"],
  machine: ["machine", "default machine"],
  branch: ["branch", "branch name"],
};

const cellText = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ");

interface RowResult {
  row: number;
  username: string;
  name: string;
  action: "add" | "update" | "unchanged" | "error";
  detail: string;
}

/** GET /api/users/template — headings and one example row (skipped on upload). */
export const userTemplate = async (_req: Request, res: Response) => {
  const rows = [HEADERS, ["Example: 101", "Ravi Kumar", "RAVI101", "Operator", "", "9876543210", "ravi@example.com", "Change@123", "CNC", "", "", "Hyderabad"]];
  return sendBook(res, rows, "User_Template.xlsx");
};

/** GET /api/users/export — every active and inactive account, without passwords. */
export const exportUsers = async (_req: Request, res: Response) => {
  try {
    const users = await prisma.user.findMany({
      where: { deleted_at: null, role: { not: "CLIENT" } },
      orderBy: [{ role: "asc" }, { name: "asc" }],
      select: {
        emp_code: true,
        name: true,
        username: true,
        role: true, extra_roles: true, is_active: true,
        phone: true,
        email: true,
        machines: { select: { machine: { select: { name: true } } } },
        branch: { select: { name: true } },
        csmCodes: { where: { is_active: true }, select: { code: true } },
      },
    });
    const body = users.map((u) => [
      u.emp_code ?? "",
      u.name,
      u.username,
      ROLE_LABEL[u.role] ?? u.role,
      u.csmCodes.map((c) => c.code).join(", "),
      (u.phone ?? "").replace(/^\+91/, ""),
      u.email ?? "",
      "",
      u.machines.map((m) => m.machine.name).join(", "),
      u.extra_roles.map(r => ROLE_LABEL[r] ?? r).join(", "), u.is_active ? "Active" : "Inactive", u.branch?.name ?? "",
    ]);
    const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    return sendBook(res, [HEADERS, ...body], `Users_${day}.xlsx`);
  } catch (err) {
    console.error("exportUsers", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

function sendBook(res: Response, rows: unknown[][], filename: string) {
  const wb = xlsx.utils.book_new();
  const ws = xlsx.utils.aoa_to_sheet(rows);
  ws["!cols"] = [10, 26, 16, 24, 14, 14, 30, 14, 14, 24, 14, 14].map((wch) => ({ wch }));
  xlsx.utils.book_append_sheet(wb, ws, "OMS User Template");
  res.setHeader("Content-Disposition", `attachment; filename=${filename}`);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  return res.send(writeBook(wb));
}

/**
 * POST /api/users/import[?preview=1] — adds new usernames and updates existing ones, all together.
 * Nothing is saved while any row has a problem (owner, 2026-12-25).
 */
export const importUsers = async (req: Request, res: Response) => {
  try {
    const buf = req.body;
    if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) return res.status(400).json({ message: "No file received." });
    let rows: unknown[][];
    try {
      const wb = xlsx.read(buf, { type: "buffer", sheetRows: 2100, cellFormula: false, cellHTML: false });
      const sheet = wb.Sheets[wb.SheetNames[0]!]!;
      rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: "", blankrows: true });
    } catch {
      return res.status(400).json({ message: "Could not read that file. Upload the .xlsx user sheet." });
    }
    const headerAt = rows.slice(0, 10).findIndex((r) => r.some((c) => COLS.username!.includes(cellText(c).toLowerCase())));
    if (headerAt === -1) return res.status(400).json({ message: "The sheet needs a User Name column." });
    const heads = rows[headerAt]!.map((h) => cellText(h).toLowerCase());
    const at = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, heads.findIndex((h) => names.includes(h))])) as Record<string, number>;
    const data = rows.slice(headerAt + 1);
    if (data.filter((r) => r.some((c) => cellText(c))).length > 2000) return res.status(400).json({ message: "Up to 2,000 people at a time." });

    const [existing, machines, branches] = await Promise.all([
      prisma.user.findMany({
        where: { deleted_at: null },
        select: { id: true, username: true, name: true, role: true, phone: true, email: true, emp_code: true, machines: { select: { machine_id: true } }, is_super_admin: true, branch_id: true },
      }),
      prisma.machine.findMany({ select: { id: true, name: true, branch_id: true } }),
      prisma.branch.findMany({ select: { id: true, name: true, code: true, is_active: true, is_default: true } }),
    ]);
    const byUsername = new Map(existing.map((u) => [u.username.toUpperCase(), u]));
    const byEmp = new Map(existing.filter((u) => u.emp_code).map((u) => [u.emp_code!.toUpperCase(), u]));
    /** Two branches may each have an "Epson": the operator's own branch says which. */
    const machineBy = new Map(machines.map((m) => [`${m.branch_id}|${m.name.toLowerCase()}`, m]));
    const branchBy = new Map(branches.flatMap((b) => [[b.name.toLowerCase(), b] as const, [b.code.toLowerCase(), b] as const]));
    const seen = new Set<string>();

    type Plan = { row: number; userId?: number; data: Record<string, unknown>; password?: string; csmCode?: string; machineIds?: number[] };
    const plans: Plan[] = [];
    const results: RowResult[] = [];
    const errors: RowProblem[] = [];

    data.forEach((r, i) => {
      const row = headerAt + i + 2;
      const get = (k: string) => (at[k]! >= 0 ? cellText(r[at[k]!]) : "");
      const username = get("username").toUpperCase();
      const name = get("name");
      // Blank under every heading we read; a stray note in another column is not a person.
      if (!Object.keys(COLS).some((k) => get(k))) return;
      if (get("emp_code").toLowerCase().startsWith("example") || name.toLowerCase().startsWith("example:")) return;
      const err = (detail: string, k?: string) => {
        results.push({ row, username, name, action: "error", detail });
        errors.push({ row, message: detail, ...(k && at[k]! >= 0 ? { col: at[k] } : {}) });
      };
      if (!/^[A-Z0-9_]{3,50}$/.test(username) || username.startsWith("DELETED_")) return err("User Name must be 3–50 letters, numbers or _.", "username");
      if (seen.has(username)) return err("Same User Name is on an earlier row.", "username");
      seen.add(username);

      const current = byUsername.get(username);
      if (current?.role === "CLIENT") return err("Client logins cannot be edited in the staff sheet.", "username");
      const roleText = get("role").toLowerCase();
      const role = roleText ? ROLE_WORDS[roleText] : undefined;
      if (roleText && !role) return err(`Role "${get("role")}" is not known.`, "role");
      const update: Record<string, unknown> = {};
      const notes: string[] = [];
      if (name && name !== current?.name) {
        update.name = name.slice(0, 100);
        if (current) notes.push(`name → ${name}`);
      }
      if (role && role !== current?.role) {
        if (current?.is_super_admin) return err("The super admin's role is not changed from a sheet.", "role");
        update.role = role;
        notes.push(`role ${current ? `${ROLE_LABEL[current.role]} → ` : ""}${ROLE_LABEL[role]}`);
      }
      const phoneText = get("phone");
      if (phoneText) {
        const p = indianMobile.safeParse(phoneText);
        if (!p.success) return err("Mobile Number must be a 10-digit Indian mobile number.", "phone");
        if (p.data !== current?.phone) {
          update.phone = p.data;
          if (current) notes.push("mobile");
        }
      }
      const email = get("email").toLowerCase();
      if (email) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return err("Email ID is not a valid address.", "email");
        if (email !== current?.email) {
          update.email = email;
          if (current) notes.push("email");
        }
      }
      const emp = get("emp_code");
      if (emp && emp.toUpperCase() !== (current?.emp_code ?? "").toUpperCase()) {
        const owner = byEmp.get(emp.toUpperCase());
        if (owner && owner.id !== current?.id) return err(`Emp Code ${emp} already belongs to ${owner.name}.`, "emp_code");
        update.emp_code = emp.slice(0, 20);
        if (current) notes.push(`emp code ${emp}`);
      }
      const machineText = get("machine");
      let machineIds: number[] | undefined;
      if (machineText) {
        // Several machines are written with commas: "Epson, UV Machine".
        const ids = new Set<number>();
        const home = branchBy.get(get("branch").toLowerCase())?.id ?? current?.branch_id ?? branches.find((b) => b.is_default)?.id;
        for (const word of machineText.split(",").map((w) => w.trim()).filter(Boolean)) {
          const m = machineBy.get(`${home}|${word.toLowerCase()}`);
          if (!m) return err(`Machine "${word}" is not in the machine list of their branch.`, "machine");
          ids.add(m.id);
        }
        const now = new Set(current?.machines.map((m) => m.machine_id) ?? []);
        if (ids.size > 0 && (ids.size !== now.size || [...ids].some((id) => !now.has(id)))) {
          machineIds = [...ids];
          notes.push(`machines ${machineText}`);
        }
      }
      const password = get("password");
      if (password && password.length < 8) return err("Password must be at least 8 characters.", "password");
      const roleCode = get("role_code").toUpperCase();
      const finalRole = (update.role as string | undefined) ?? current?.role;
      const branchText = get("branch");
      if (branchText) {
        const branch = branchBy.get(branchText.toLowerCase());
        if (!branch) return err(`Branch "${branchText}" is not in the branch list.`, "branch");
        const problem = finalRole ? branchProblemOf(finalRole, branch, current?.branch_id) : null;
        if (problem) return err(problem, "branch");
        if (branch.id !== current?.branch_id) {
          update.branch_id = branch.id;
          if (current) notes.push(`branch ${branch.name}`);
        }
      }
      if (roleCode && !/^[A-Z0-9]{1,20}$/.test(roleCode)) return err("Role Code can only have letters and numbers.", "role_code");

      if (!current) {
        if (!name) return err("Employee Name is needed for a new user.", "name");
        if (!role) return err("Role Name is needed for a new user.", "role");
        if (!password) return err("Password is needed for a new user.", "password");
        if (role === "CSM" && !roleCode) return err("Role Code (the CSM code) is needed for a new CSM.", "role_code");
        plans.push({ row, data: { ...update, username }, password, csmCode: role === "CSM" ? roleCode : undefined, machineIds });
        results.push({ row, username, name, action: "add", detail: `${ROLE_LABEL[role]}${machineIds ? ` · ${machineText}` : ""}` });
        return;
      }
      if (password) notes.push("password");
      const csmCode = finalRole === "CSM" && roleCode ? roleCode : undefined;
      if (csmCode) notes.push(`CSM code ${csmCode}`);
      if (notes.length === 0) {
        results.push({ row, username, name: current.name, action: "unchanged", detail: "" });
        return;
      }
      plans.push({ row, userId: current.id, data: update, password: password || undefined, csmCode, machineIds });
      results.push({ row, username, name: current.name, action: "update", detail: notes.join(" · ") });
    });

    const preview = req.query.preview === "1" || req.query.preview === "true";
    if (!preview && errors.length > 0) {
      return res.status(400).json({ message: "Fix the rows with problems first. Nothing was saved.", errors: errors.slice(0, 200), error_count: errors.length });
    }
    if (!preview && plans.length > 0) {
      // Hashed before the transaction: bcrypt is slow.
      const hashed = new Map<number, string>();
      for (const p of plans) if (p.password) hashed.set(p.row, await bcrypt.hash(p.password, PASSWORD_HASH_ROUNDS));
      const me = req.user!.id;
      await prisma.$transaction(
        async (tx) => {
          const validate = await guardRoster(tx, me);
          for (const p of plans) {
            const pw = hashed.get(p.row);
            const id = p.userId
              ? (
                  await tx.user.update({
                    where: { id: p.userId },
                    data: { ...p.data, ...(pw ? { password: pw, password_changed_at: new Date() } : {}) } as any,
                    select: { id: true },
                  })
                ).id
              : (await tx.user.create({ data: { ...(p.data as any), password: pw! }, select: { id: true } })).id;
            if (p.machineIds) {
              await tx.operatorMachine.deleteMany({ where: { user_id: id } });
              await tx.operatorMachine.createMany({ data: p.machineIds.map((machine_id) => ({ user_id: id, machine_id })) });
            }
            if (p.csmCode) await linkCsmCode(tx, id, p.csmCode);
          }
          await validate();
        },
        { timeout: 120_000 },
      );
    }
    const count = (a: RowResult["action"]) => results.filter((r) => r.action === a).length;
    return res.json({
      applied: !preview,
      add: count("add"),
      update: count("update"),
      unchanged: count("unchanged"),
      error_count: count("error"),
      errors: errors.slice(0, 200),
      header_row: headerAt + 1,
      rows: results.filter((r) => r.action !== "unchanged").sort((a, b) => a.row - b.row).slice(0, 500),
    });
  } catch (err: any) {
    if (err?.status && err?.message) return res.status(err.status).json({ message: err.message });
    if (err?.code === "P2002") return res.status(409).json({ message: "A username, emp code or CSM code in the sheet is already taken." });
    console.error("importUsers", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
