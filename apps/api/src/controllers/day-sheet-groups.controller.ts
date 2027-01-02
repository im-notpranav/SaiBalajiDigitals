import { z } from "zod";
import { safely } from "../middlewares/errors";
import { NO_SHEET } from "../services/day-sheet-given";
import { isGroupLink } from "../utils/whatsapp-group";
import { prisma } from "../utils/prisma";
import { rolesOf } from "../utils/roles";

/**
 * The WhatsApp group each person sends the day sheet to (owner, 2027-01-02), set by the Admin for
 * many people at once, field staff included. An invite link lets anyone who has it into the group,
 * so the list goes to the Admin alone, and not to those who read as the Admin.
 */

const KEEPS_SHEET = { role: { notIn: NO_SHEET }, is_active: true, deleted_at: null };
const ADMIN_ONLY = "Only the Admin sets the WhatsApp groups.";

/** GET /api/day-sheets/groups — everyone who keeps a day sheet, with their group or none. */
export const listDaySheetGroups = safely(async (req, res) => {
  if (req.user!.view_only) return res.status(403).json({ message: ADMIN_ONLY });
  const people = await prisma.user.findMany({
    where: KEEPS_SHEET,
    select: { id: true, name: true, role: true, extra_roles: true, whatsapp_group_link: true, whatsapp_group_name: true },
    orderBy: [{ role: "asc" }, { name: "asc" }],
  });
  return res.json({
    people: people.map(({ extra_roles, whatsapp_group_link, whatsapp_group_name, ...p }) => ({ ...p, roles: rolesOf({ role: p.role, extra_roles }), link: whatsapp_group_link, group: whatsapp_group_name })),
  });
});

const groupSchema = z
  .object({
    user_ids: z.array(z.number().int().positive()).min(1, "Pick who the group is for.").max(1000),
    /** Both blank takes the group away. */
    name: z.string().trim().max(100).nullable(),
    link: z.string().trim().max(200).nullable(),
  })
  .refine((g) => !g.link === !g.name, "Give both the group's name and its invite link.")
  .refine((g) => !g.link || isGroupLink(g.link), "That is not a WhatsApp group link. In the group, open Invite To Group Via Link and copy it. It starts with https://chat.whatsapp.com/");

/** PUT /api/day-sheets/groups — one group for all of these people. */
export const setDaySheetGroup = safely(async (req, res) => {
  const parsed = groupSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message ?? "Invalid input" });
  const { name, link } = parsed.data;
  const user_ids = [...new Set(parsed.data.user_ids)];
  const where = { ...KEEPS_SHEET, id: { in: user_ids } };
  if ((await prisma.user.count({ where })) !== user_ids.length) return res.status(400).json({ message: "Someone you picked is no longer active. Load the page again." });
  const { count } = await prisma.user.updateMany({ where, data: { whatsapp_group_link: link || null, whatsapp_group_name: name || null } });
  return res.json({ people: count });
});
