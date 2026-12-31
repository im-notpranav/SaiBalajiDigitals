/** The largest id a PostgreSQL integer column holds; a query with a larger one fails. */
const MAX_ID = 2_147_483_647;

/** The id in a web address, or null when no row could have it. */
export function dbId(raw: unknown): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 && id <= MAX_ID ? id : null;
}
