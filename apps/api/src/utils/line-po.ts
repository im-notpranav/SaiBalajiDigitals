import { prisma } from "./prisma";

/** Whether this client's orders take a PO on each line item (ticked by the admin, 2026-12-26). */
export const takesLinePo = async (clientName: string): Promise<boolean> =>
  (await prisma.client.count({ where: { line_po: true, name: { equals: clientName.trim(), mode: "insensitive" } } })) > 0;

/** Every client that does, by lower-cased full name. */
export async function linePoClients(): Promise<string[]> {
  const rows = await prisma.client.findMany({ where: { line_po: true }, select: { name: true } });
  return rows.map((r) => r.name.trim().toLowerCase());
}
