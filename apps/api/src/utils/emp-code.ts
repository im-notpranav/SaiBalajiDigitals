/**
 * An employee's code is their username without its leading SBD (owner, 2026-12-29): SBD300 is 300.
 * A username without that prefix is shown whole. The old emp_code column is kept, but not shown.
 */
export const empCode = (username: string) => username.replace(/^SBD(?=.)/i, "");

/** A person for a reply, with the code worked out and the username left out. */
export function withEmpCode<U extends { username: string }>({ username, ...person }: U) {
  return { ...person, emp_code: empCode(username) };
}
