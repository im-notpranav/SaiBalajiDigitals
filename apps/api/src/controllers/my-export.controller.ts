import { writeBook } from "../utils/title-book";
import { expenseLabel } from "../utils/expense-labels";
import { Request, Response } from "express";
import * as xlsx from "xlsx";
import { prisma } from "../utils/prisma";
import { todayIst } from "../utils/report-range";
import { vehicleMileage } from "../utils/fuel";

/**
 * GET /api/my/export?month=YYYY-MM — one Excel of a field person's month (owner, 2026-12-20):
 * jobs, leave, overtime and payment requests, plus fuel fills for a driver. The same for a
 * Paster, a Helper and a Driver; only their own records.
 */

const ymd = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : "");
const num = (d: unknown) => (d == null ? "" : Number(d));
const hours = (m: number) => Math.round((m / 60) * 100) / 100;

export const myMonthExport = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const raw = typeof req.query.month === "string" && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : todayIst().slice(0, 7);
    const [y, m] = raw.split("-").map(Number);
    const from = new Date(Date.UTC(y, m - 1, 1));
    const to = new Date(Date.UTC(y, m, 0)); // last day, for date-only columns
    const end = new Date(Date.UTC(y, m, 1));

    const [jobs, leave, overtime, payments, fills, clients] = await Promise.all([
      prisma.workJobMember.findMany({
        where: { user_id: user.id, start_date: { lte: to }, end_date: { gte: from } },
        select: {
          slot_role: true,
          start_date: true,
          end_date: true,
          job: {
            select: {
              status: true,
              custom_name: true,
              order: { select: { order_no: true, client_name: true } },
              area: { select: { name: true } },
              vehicle: { select: { reg_no: true } },
            },
          },
        },
        orderBy: { start_date: "asc" },
      }),
      prisma.leaveRecord.findMany({
        where: { user_id: user.id, from_date: { lte: to }, to_date: { gte: from } },
        select: { from_date: true, to_date: true, reason: true, status: true, cancelled_at: true, reject_reason: true },
        orderBy: { from_date: "asc" },
      }),
      prisma.overtimeEntry.findMany({
        where: { user_id: user.id, work_date: { gte: from, lte: to } },
        select: { work_date: true, start_time: true, end_time: true, minutes: true, status: true },
        orderBy: { work_date: "asc" },
      }),
      prisma.paymentRequest.findMany({
        where: { OR: [{ requested_by: user.id }, { payee_id: user.id }], created_at: { gte: from, lt: end } },
        select: {
          request_no: true,
          created_at: true,
          purpose: true,
          category: true,
          amount: true,
          status: true,
          paid_amount: true,
          paid_at: true,
          order: { select: { order_no: true } },
        },
        orderBy: { created_at: "asc" },
      }),
      user.role === "DRIVER"
        ? prisma.fuelFill.findMany({
            where: { driver_id: user.id, filled_on: { gte: from, lte: to } },
            select: { id: true, vehicle_id: true, filled_on: true, odometer_km: true, litres: true, amount: true, full_tank: true, bill_no: true, voucher_no: true, vehicle: { select: { reg_no: true } } },
            orderBy: { odometer_km: "asc" },
          })
        : Promise.resolve([]),
      // Operations staff see clients by short name (2026-12-20).
      prisma.client.findMany({ where: { short_name: { not: null } }, select: { name: true, short_name: true } }),
    ]);
    const short = new Map(clients.map((c) => [c.name.trim().toLowerCase(), c.short_name!]));
    const client = (n: string | null | undefined) => (n ? (short.get(n.trim().toLowerCase()) ?? n) : "");

    // Mileage needs each vehicle's whole run of fills.
    const mileage = new Map<number, { km: number | null; kmpl: number | null }>();
    const vehicleIds = [...new Set(fills.map((f) => f.vehicle_id))];
    if (vehicleIds.length) {
      const all = await prisma.fuelFill.findMany({ where: { vehicle_id: { in: vehicleIds } }, select: { id: true, vehicle_id: true, odometer_km: true, litres: true, full_tank: true } });
      for (const vid of vehicleIds) {
        const r = vehicleMileage(all.filter((f) => f.vehicle_id === vid).map((f) => ({ ...f, litres: Number(f.litres) })));
        for (const row of r.rows) mileage.set(row.id, row);
      }
    }

    const wb = xlsx.utils.book_new();
    const add = (name: string, rows: Record<string, unknown>[], empty: string) => {
      const sheet = rows.length ? xlsx.utils.json_to_sheet(rows) : xlsx.utils.aoa_to_sheet([[empty]]);
      if (rows.length) sheet["!cols"] = Object.keys(rows[0]).map((k) => ({ wch: Math.max(10, Math.min(40, k.length + 4)) }));
      xlsx.utils.book_append_sheet(wb, sheet, name);
    };
    add(
      "Jobs",
      jobs.map((j) => ({
        From: ymd(j.start_date),
        To: ymd(j.end_date),
        Order: j.job.order?.order_no ?? j.job.custom_name ?? "",
        Client: client(j.job.order?.client_name),
        Area: j.job.area?.name ?? "",
        Vehicle: j.job.vehicle?.reg_no ?? "",
        "As": j.slot_role,
        Status: j.job.status,
      })),
      "No jobs this month.",
    );
    add(
      "Leave",
      leave.map((l) => ({
        From: ymd(l.from_date),
        To: ymd(l.to_date),
        Reason: l.reason ?? "",
        Status: l.cancelled_at ? "CANCELLED" : l.status,
        "Why rejected": l.reject_reason ?? "",
      })),
      "No leave this month.",
    );
    add(
      "Overtime",
      overtime.map((o) => ({ Date: ymd(o.work_date), From: o.start_time, To: o.end_time, Hours: hours(o.minutes), Status: o.status })),
      "No overtime this month.",
    );
    add(
      "Payments",
      payments.map((p) => ({
        "Request no": p.request_no ?? "",
        Date: ymd(p.created_at),
        Order: p.order?.order_no ?? "",
        For: expenseLabel(p.category),
        Purpose: p.purpose,
        Asked: num(p.amount),
        Status: p.status,
        Paid: num(p.paid_amount),
        "Paid on": ymd(p.paid_at),
      })),
      "No payment requests this month.",
    );
    if (user.role === "DRIVER") {
      add(
        "Fuel",
        fills.map((f) => ({
          Date: ymd(f.filled_on),
          Vehicle: f.vehicle.reg_no,
          "Meter km": f.odometer_km,
          Litres: Number(f.litres),
          Amount: Number(f.amount),
          "Full tank": f.full_tank ? "Yes" : "No",
          "Bill number": f.bill_no ?? "",
          "Voucher number": f.voucher_no ?? "",
          "km since last full": mileage.get(f.id)?.km ?? "",
          "km per litre": mileage.get(f.id)?.kmpl ?? "",
        })),
        "No fuel fills this month.",
      );
    }

    const name = `${(user.username ?? "me").replace(/[^A-Za-z0-9_-]/g, "")}-${raw}.xlsx`;
    res.setHeader("Content-Disposition", `attachment; filename=${name}`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    return res.send(writeBook(wb));
  } catch (err) {
    console.error("myMonthExport", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
