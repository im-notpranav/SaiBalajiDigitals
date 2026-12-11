-- Change list 2026-12-12 C: the Operations Head, a view-only overseer. Sees every page and all
-- the money, approves and changes nothing (the API refuses its writes).
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'OPERATIONS_HEAD';
