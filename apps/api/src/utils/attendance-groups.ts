/** The groups that the attendance page and its report are filtered by (owner, 2027-01-02). */
export const ATTENDANCE_GROUPS = {
  CSM: "CSM",
  PASTER: "Pasters",
  HELPER: "Helpers",
  DRIVER: "Drivers",
  PRODUCTION: "Operators and Production",
  ACCOUNTS: "Accounts",
  OFFICE: "Other Office Staff",
  NO_LOGIN: "People Without A Login",
} as const;
export type AttendanceGroup = keyof typeof ATTENDANCE_GROUPS;
export const isAttendanceGroup = (v: unknown): v is AttendanceGroup => typeof v === "string" && Object.hasOwn(ATTENDANCE_GROUPS, v);

const MAKES = ["PRODUCTION", "PRODUCTION_MANAGER", "OPERATION_MANAGER"];
/** By the main role; field staff by the field role they hold first. */
export const officeGroup = (role: string): AttendanceGroup => (MAKES.includes(role) ? "PRODUCTION" : role === "ACCOUNTS" ? "ACCOUNTS" : "OFFICE");
