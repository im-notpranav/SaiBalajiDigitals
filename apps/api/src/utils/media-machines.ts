import type { Prisma } from "@prisma/client";
import { currentBranch } from "./branch-scope";

/**
 * The default machines of a line item (owner, 2026-12-25: any number). One machine is kept in
 * Media.default_machine_id alone; several also have a MediaMachine row each, with
 * default_machine_id as the main one. A database trigger puts new order lines on all of them that
 * are in the order's branch: the list holds every branch's machines together (2026-12-29).
 */

export const mediaMachinesSelect = {
  default_machine_id: true,
  machines: { select: { machine_id: true }, orderBy: { machine_id: "asc" } },
} as const;

interface WithMachines {
  default_machine_id: number | null;
  machines: { machine_id: number }[];
}

/** Every default machine, the main one first. */
export function mediaMachineIds(m: WithMachines): number[] {
  const main = m.default_machine_id;
  const rest = m.machines.map((x) => x.machine_id).filter((id) => id !== main);
  return main ? [main, ...rest] : rest;
}

/** The entry as the API sends it: `default_machine_ids` in place of the rows. */
export const withDefaultMachines = <T extends WithMachines>({ machines, ...rest }: T) => ({
  ...rest,
  default_machine_ids: mediaMachineIds({ default_machine_id: rest.default_machine_id, machines }),
});

/**
 * The machines a body asks for, or undefined when it says nothing about them. Pages opened before
 * this release send a single id; one that repeats the main machine changes nothing.
 */
export function machinesAsked(
  body: { ids?: number[] | null; id?: number | null },
  currentMain?: number | null,
): number[] | undefined {
  if (body.ids !== undefined) return [...new Set(body.ids ?? [])];
  if (body.id === undefined || (currentMain != null && body.id === currentMain)) return undefined;
  return body.id === null ? [] : [body.id];
}

export const machinesExist = async (db: Prisma.TransactionClient, ids: number[]) =>
  (await db.machine.count({ where: { id: { in: ids } } })) === new Set(ids).size;

/** A machine as head office reads it: another branch's says so, since two may share a name. */
export const machineLabel = (m: { name: string; branch?: { code: string; is_default: boolean } | null }) =>
  m.branch && !m.branch.is_default && currentBranch() === null ? `${m.name} (${m.branch.code})` : m.name;
export const machineBranch = { branch: { select: { code: true, name: true, is_default: true } } } as const;

/** Whether these machines are all in use in one branch. No line and no operator goes to another's. */
export const machinesInBranch = async (db: Prisma.TransactionClient, ids: number[], branch: number | null) =>
  (await db.machine.count({ where: { id: { in: ids }, is_active: true, ...(branch === null ? {} : { branch_id: branch }) } })) === new Set(ids).size;

/** Put a line item on exactly these machines. The main one stays when it is still among them. */
export async function setMediaMachines(tx: Prisma.TransactionClient, mediaId: number, ids: number[]): Promise<void> {
  const target = [...new Set(ids)];
  const { default_machine_id: main } = await tx.media.findUniqueOrThrow({ where: { id: mediaId }, select: { default_machine_id: true } });
  await tx.mediaMachine.deleteMany({ where: { media_id: mediaId } });
  if (target.length > 1) {
    await tx.mediaMachine.createMany({ data: target.map((machine_id) => ({ media_id: mediaId, machine_id })) });
  }
  await tx.media.update({
    where: { id: mediaId },
    data: { default_machine_id: main && target.includes(main) ? main : (target[0] ?? null) },
  });
}
