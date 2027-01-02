-- New roles and kinds of attendance request (owner, 2027-01-02). On their own, because Postgres
-- cannot use a new enum value in the transaction that adds it.
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'BRANCH_MANAGER';
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'PETTY_CASH_EXECUTIVE';
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'INVENTORY_EXECUTIVE';
ALTER TYPE "AttendanceRequestKind" ADD VALUE IF NOT EXISTS 'LATE';
ALTER TYPE "AttendanceRequestKind" ADD VALUE IF NOT EXISTS 'EARLY';
