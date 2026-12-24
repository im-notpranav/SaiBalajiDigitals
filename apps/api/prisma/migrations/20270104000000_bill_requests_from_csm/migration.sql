-- The CSM asks for a bill and Accounts makes it (owner, 2026-12-24). Requests still open move to
-- Accounts. What a CSM already entered (number, amount, date, stores, file) stays on the request.
UPDATE "BillRequest" SET "status" = 'REQUESTED' WHERE "status" IN ('SUBMITTED', 'RETURNED');
