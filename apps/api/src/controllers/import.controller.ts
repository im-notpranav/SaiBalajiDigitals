import { Request, Response } from "express";
import { prisma } from "../utils/prisma";
import { withRole } from "../utils/roles";
import { checkMasterNames, groupMissingNames, loadAllMasterNames, missingNamesBody, namesOfOrder, spellOrder } from "../utils/lookups";
import { notifyUser } from "../services/notifications.service";
import { notifyApprovers } from "../services/approval-alerts";
import { kindOfRemark } from "../utils/approval-kinds";
import { generateOrderId, isOrderNumbersUsedUp, previewOrderNumbers } from "../utils/order-sequence";
import { buildOrderTemplate, parseOrderTemplate } from "../utils/order-template";
import { lineMoney, perPieceNames, sizeProblem } from "../utils/line-money";
import { lowRateCheck, lowRateReasonBody } from "../utils/low-rate";
import { tellLowRates } from "../services/low-rate";
import { blockedClients } from "../utils/upload-problems";
import { bulkOrdersSchema } from "../utils/validators";
import { hidesOutward, outwardNames, outwardProblem } from "../utils/outward";
import { notifyNewMachineWork } from "../services/machine-notices";
import { settleOthers } from "./orders.controller";
import { sanitizeZodErrors } from "../utils/sanitize-errors";
import { fileRateCards } from "../utils/rate-card";
import { csmBranch } from "../utils/branches";
import { clearTransportMachine, outOfBaseCity, settleTransport, transportName } from "../utils/order-transport";
import { reactivateClient, tellAdminsReactivated, tellClientOfOrder } from "../utils/client-orders";
import { assertNotBlocked, OrderBlockedError, spendHoldPass, type HoldPass } from "../utils/order-blocks";
import { isSharedCash, sharedCashProblem } from "../utils/cash-customer";
import { uniqueClientId, clientsShownTo, csmMayOpen, orderCsm, ownerProblem, ownersOf } from "../utils/client-owner";

/**
 * GET /api/orders/template — the company's order sheet, ready to fill in. It carries pick-lists
 * from the Master Library (D20): a CSM gets their own clients, the ones they back up and the open
 * ones; the admin gets every client.
 */
export const orderTemplate = async (req: Request, res: Response) => {
  try {
    const user = req.user!;
    const masters = await loadAllMasterNames(prisma);
    const clients =
      user.role === "CSM"
        ? (await prisma.client.findMany({ where: { ...clientsShownTo(user.id), is_cash: false }, select: { name: true }, orderBy: { name: "asc" } })).map((c) => c.name)
        : [...masters.CLIENT.values()].filter((name) => !isSharedCash(name));
    // A CSM's sheet offers no outward line item (owner, 2027-01-02).
    const isOutward = hidesOutward(user.role) ? await outwardNames() : () => false;
    const media = [...masters.MEDIA.values()].filter((name) => !isOutward(name));
    const lists = { clients, locations: [...masters.LOCATION.values()], media, per_piece: media.filter(await perPieceNames()) };
    res.setHeader("Content-Disposition", "attachment; filename=Bulk_Order_Request.xlsx");
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    return res.send(buildOrderTemplate(lists));
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/orders/bulk/preview — reads an uploaded sheet and saves nothing, so the person can
 * see each client's order first. The numbers shown are what the sequence would give right now.
 *
 * A client whose rows name a client, location or media missing from the Master Library is held
 * whole (owner, 2026-12-22), to be saved as a draft. Its missing names are listed per row, and
 * per name with its rows, so the CSM can ask the admin for each name once.
 *
 * With ?partial=1 a client with a wrong row is left out of the orders, and named in
 * `blocked_clients` until its rows are right (owner, 2026-12-25). A wrong row with no client
 * could belong to any of them, so it holds back every order (`blocks_all`).
 */
export const previewBulkOrders = async (req: Request, res: Response) => {
  try {
    const buf = req.body;
    if (!buf || !Buffer.isBuffer(buf) || buf.length === 0) {
      return res.status(400).json({ message: "No file received. Upload the .xlsx file as the request body." });
    }
    const masters = await loadAllMasterNames(prisma);
    const isFar = await outOfBaseCity(prisma, [...masters.LOCATION.values()], req.user!.branch_id);
    const parsed = parseOrderTemplate(buf, masters, req.user!.role !== "ADMIN", await perPieceNames(), { isFar, name: await transportName() }, hidesOutward(req.user!.role) ? await outwardNames() : undefined);
    const { errors, rejected, fileError } = parsed;
    if (fileError) return res.status(400).json({ message: fileError });
    const { blocked, blocksAll } = blockedClients(errors);
    const clear = (o: { client_name: string }) => req.query.partial !== "1" || (!blocksAll && !blocked.has(o.client_name.toLowerCase()));
    const orders = parsed.orders.filter(clear);
    const held = parsed.held.filter(clear);
    const numbers = await previewOrderNumbers(orders.length);
    // Each client's CSM: an admin's screen picks them by default; a CSM sees a client that is not theirs.
    const user = req.user!;
    const [owned, heldBy] = await Promise.all([orders, held].map((list) => Promise.all(list.map((o) => ownersOf(prisma, o.client_name)))));
    return res.status(200).json({
      orders: orders.map((o, i) => ({
        ...o,
        expected_order_no: numbers[i] ?? null,
        client_csm: owned![i]?.csm ?? null,
        client_backup_csm: owned![i]?.backup ?? null,
        client_csms: owned![i]?.branches ?? [],
        owner_problem: user.role === "ADMIN" ? null : ownerProblem(owned![i] ?? null, user.id),
      })),
      held: held.map((o, i) => ({
        ...o,
        client_csm: heldBy![i]?.csm ?? null,
        client_backup_csm: heldBy![i]?.backup ?? null,
        client_csms: heldBy![i]?.branches ?? [],
        owner_problem: user.role === "ADMIN" ? null : ownerProblem(heldBy![i] ?? null, user.id),
      })),
      errors: errors.slice(0, 200),
      error_count: errors.length,
      wrong_rows: new Set(errors.map((e) => e.row)).size,
      blocked_clients: [...blocked.values()],
      blocks_all: blocksAll,
      header_row: parsed.header_row,
      cols: parsed.cols,
      rejected_rows: rejected,
      rejected_count: rejected.length,
      missing_names: groupMissingNames(rejected),
    });
  } catch (err) {
    console.error("Bulk preview error:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};

/**
 * POST /api/orders/bulk — saves the orders from the review screen, all or none. A CSM's orders
 * are their own; an admin picks a CSM for each. Figures are worked out again here rather than
 * trusted from the browser, and so are the names: each must still be an active one in the
 * Master Library, and is saved in its spelling.
 */
export const createBulkOrders = async (req: Request, res: Response) => {
  try {
    const parsed = bulkOrdersSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid input", errors: sanitizeZodErrors(parsed.error) });
    const user = req.user!;
    const isAdmin = user.role === "ADMIN";

    const owners = new Map<number, string>();
    if (isAdmin) {
      const missing = parsed.data.orders.find((o) => !o.csm_user_id);
      if (missing) return res.status(400).json({ message: `Pick a CSM for ${missing.client_name}.` });
      const ids = [...new Set(parsed.data.orders.map((o) => o.csm_user_id!))];
      const csms = await prisma.user.findMany({ where: { id: { in: ids }, ...withRole("CSM"), is_active: true }, select: { id: true, name: true } });
      csms.forEach((c) => owners.set(c.id, c.name));
      if (csms.length !== ids.length) return res.status(400).json({ message: "Pick an active CSM for every order." });
    } else {
      const me = await prisma.user.findUnique({ where: { id: user.id }, select: { name: true } });
      owners.set(user.id, me?.name ?? user.username);
    }

    // The admin may have archived a name between the preview and this save.
    const names = await checkMasterNames(prisma, parsed.data.orders.flatMap(namesOfOrder));
    if (names.missing.length) return res.status(400).json(missingNamesBody(names.missing));
    parsed.data.orders.forEach((o) => spellOrder(o, names.spell));
    const outward = await outwardProblem(user.role, parsed.data.orders.flatMap((o) => o.stores.flatMap((s) => s.items.map((i) => i.media))));
    if (outward) return res.status(400).json({ message: outward });
    const shared = parsed.data.orders.map((o) => sharedCashProblem(o.client_name)).find(Boolean);
    if (shared) return res.status(400).json({ message: shared });

    const byPiece = await perPieceNames();
    for (const it of parsed.data.orders.flatMap((o) => o.stores.flatMap((s) => s.items))) {
      const noSize = sizeProblem({ media: it.media, width: it.width_inches, height: it.height_inches }, byPiece(it.media));
      if (noSize) return res.status(400).json({ message: noSize });
    }
    // A CSM's rates below the standard wait for approval; the orders are made all the same.
    const lowRates = await Promise.all(parsed.data.orders.map((o) => lowRateCheck(user, o.client_name, o.date, parsed.data.low_rate_reason)));
    const whyLow = parsed.data.orders.map((o, i) => lowRateReasonBody(lowRates[i]!, o.stores.flatMap((s) => s.items), parsed.data.low_rate_reason)).filter((x) => x !== null);
    if (whyLow.length) return res.status(400).json({ ...whyLow[0], low_rate_lines: whyLow.flatMap((w) => w.low_rate_lines).slice(0, 50) });

    // An order with a store Out of Base City carries one transportation line (owner, 2026-12-29).
    const only = parsed.data.orders.length === 1;
    for (const o of parsed.data.orders) {
      const problem = await settleTransport(prisma, o.stores, o.transport ?? (only ? parsed.data.transport : null), await csmBranch(prisma, isAdmin ? o.csm_user_id! : user.id));
      // With several orders one answer would not fit them all, so the sheet is corrected instead.
      if (problem) return res.status(400).json(only ? problem : { message: `${o.client_name}: ${problem.message}` });
    }

    // Each order's CSM must own the client, back it up, or the client must be open to all (D8).
    for (const o of parsed.data.orders) {
      const ownerId = isAdmin ? o.csm_user_id! : user.id;
      const notTheirs = await csmMayOpen(prisma, o.client_name, ownerId, isAdmin ? owners.get(ownerId) : "you");
      if (notTheirs) return res.status(isAdmin ? 400 : 403).json({ message: notTheirs });
    }

    if (!isAdmin && parsed.data.orders.some((o) => o.stores.some((s) => s.items.some((i) => i.remarks && (i.remarks_other_text ?? "").length < 3)))) {
      return res.status(400).json({ message: "Write the Reason beside every remark. The admin reads it to approve." });
    }

    // A CSM's sheet: a client on hold stops the upload. An allowed exception covers one order;
    // the admin's release covers as many orders as it has left (any number when date-only).
    const spend = new Map<string, HoldPass>();
    if (!isAdmin) {
      const perClient = new Map<string, number>();
      for (const o of parsed.data.orders) perClient.set(o.client_name, (perClient.get(o.client_name) ?? 0) + 1);
      for (const [client, count] of perClient) {
        const pass = await assertNotBlocked(user, client);
        const room = !pass ? Infinity : pass.kind === "exception" ? 1 : (pass.ordersLeft ?? Infinity);
        if (count > room)
          return res.status(403).json({ blocked: true, client_name: client, reasons: [], message: `${client} is on hold. The admin allowed ${room} order${room === 1 ? "" : "s"}, but the sheet has ${count}.` });
        if (pass) spend.set(client, pass);
      }
    }

    // A client of a CSM on leave: the order stays that CSM's (owner, 2026-12-30).
    const madeFor = new Map<string, number>();
    if (!isAdmin) {
      for (const o of parsed.data.orders) {
        const csm = await orderCsm(prisma, o.client_name, { id: user.id, name: owners.get(user.id)! });
        owners.set(csm.id, csm.name);
        madeFor.set(o.client_name, csm.id);
      }
    }

    // Numbers are taken first, as the sequence runs its own transaction. A failure below leaves a gap.
    const numbers: string[] = [];
    for (let i = 0; i < parsed.data.orders.length; i++) numbers.push(await generateOrderId());

    /** Archived clients these orders brought back, each with the first order that did. */
    const back = new Map<string, string>();
    const created = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_user_id', ${user.id.toString()}, true)`;
      const saved: { id: number; order_no: string; client_name: string; created_by: number; remarks: string[] }[] = [];
      for (const [i, o] of parsed.data.orders.entries()) {
        const ownerId = isAdmin ? o.csm_user_id! : (madeFor.get(o.client_name) ?? user.id);
        const date = new Date(`${o.date}T00:00:00.000Z`);
        const order = await tx.order.create({
          data: {
            order_no: numbers[i]!,
            client_name: o.client_name,
            client_id: await uniqueClientId(tx, o.client_name),
            date,
            created_at: date, // the sheet's date drives the turnaround clock
            created_by: ownerId,
            creator_name: owners.get(ownerId)!,
            status: "Active",
            stores: { create: o.stores.map((s, n) => ({ s_no: n + 1, store_name: s.store_name, location: s.location })) },
          },
          include: { stores: { orderBy: { s_no: "asc" } } },
        });
        if (await reactivateClient(tx, o.client_name, order.order_no, user)) back.set(o.client_name, order.order_no);
        await tx.orderItem.createMany({
          data: order.stores.flatMap((row, n) =>
            o.stores[n]!.items.map((it, k) => {
              const trip = !!(it as { is_transport?: boolean }).is_transport;
              const per_piece = trip || byPiece(it.media);
              return {
                order_id: order.id,
                order_store_id: row.id,
                s_no: k + 1,
                media: it.media,
                width_inches: it.width_inches,
                height_inches: it.height_inches,
                qty: it.qty,
                rate: it.rate,
                per_piece,
                ...lineMoney({ width: it.width_inches, height: it.height_inches, qty: it.qty, rate: it.rate, per_piece }),
                ...(trip ? { is_transport: true, transport_km: it.qty } : lowRates[i]!(it.media, it.rate)),
                // A remark from the sheet (D20): the admin's stands; a CSM's waits for the admin.
                ...(it.remarks
                  ? {
                      remarks: it.remarks,
                      remarks_other_text: it.remarks_other_text || null,
                      remarks_set_at: new Date(),
                      remarks_set_by: user.id,
                      remarks_confirmed: isAdmin,
                      remarks_confirmed_at: isAdmin ? new Date() : null,
                      remarks_confirmed_by: isAdmin ? user.id : null,
                    }
                  : {}),
              };
            }),
          ),
        });
        await clearTransportMachine(tx, order.id);
        // The audit trigger only sees updates and deletes, and created_by may name someone else.
        await tx.auditLog.create({
          data: {
            table_name: "Order",
            record_id: order.id,
            action: "INSERT",
            changed_by: user.id,
            user_name: user.username,
            new_data: { order_no: order.order_no, client_name: o.client_name, source: "bulk upload", csm_user_id: ownerId },
          },
        });
        saved.push({ id: order.id, order_no: order.order_no, client_name: o.client_name, created_by: ownerId, remarks: o.stores.flatMap((s) => s.items).flatMap((i) => (i.remarks ? [String(i.remarks)] : [])) });
      }
      return saved;
    }, { timeout: 120000 });

    for (const [client, orderNo] of back) await tellAdminsReactivated(client, orderNo, user.name);
    for (const o of created) {
      await tellClientOfOrder(o.id);
      const ex = spend.get(o.client_name);
      if (ex) await spendHoldPass(ex, o.id);
      // The sheet's rates stand; the rate card learns new ones and files changes.
      await fileRateCards(o.id, user).catch((err) => console.error("fileRateCards", err));
      await tellLowRates(o.id, user);
      await settleOthers(o.id, { id: user.id, name: owners.get(user.id) ?? user.username });
      await notifyNewMachineWork(o.id);
      const marked = o.remarks.length;
      if (!isAdmin && marked > 0) {
        await notifyApprovers({
          kinds: [...new Set(o.remarks.map(kindOfRemark))],
          parties: [user.id],
          title: `Loss remark proposed on ${o.order_no}`,
          body: `${user.name} marked ${marked} line${marked === 1 ? "" : "s"} in an uploaded sheet. Review and confirm to write ${marked === 1 ? "it" : "them"} off.`,
          orderId: o.id,
          adminLink: `review/order/${o.id}`,
        });
      }
      if (o.created_by !== user.id) {
        await notifyUser(o.created_by, `New order ${o.order_no} for you`, `Client: ${o.client_name}. Uploaded by ${user.username}.`, "info", o.id).catch(() => {});
      }
    }
    return res.status(201).json({ orders: created.map(({ id, order_no, client_name }) => ({ id, order_no, client_name })) });
  } catch (err) {
    if (err instanceof OrderBlockedError) return res.status(403).json(err.body);
    // ORD{YY}9999 reached: say so instead of a bare server error.
    if (isOrderNumbersUsedUp(err)) return res.status(409).json({ message: (err as Error).message });
    console.error("Bulk upload error:", err);
    return res.status(500).json({ message: "Internal server error" });
  }
};
