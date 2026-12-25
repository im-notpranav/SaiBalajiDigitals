/** A wrong row of an uploaded sheet, with the cell to correct when one cell is at fault. */
export interface RowProblem {
  row: number;
  message: string;
  /** Counted from 0. */
  col?: number;
  /** The row's client as typed; empty when the row names none. */
  client?: string;
}

/**
 * The clients a sheet's wrong rows hold back (owner, 2026-12-25): the others can be submitted.
 * A wrong row that names no client could be anyone's, so it holds back them all.
 */
export function blockedClients(errors: RowProblem[]) {
  const blocked = new Map<string, string>();
  for (const { client } of errors) if (client && !blocked.has(client.toLowerCase())) blocked.set(client.toLowerCase(), client);
  return { blocked, blocksAll: errors.some((e) => !e.client) };
}
