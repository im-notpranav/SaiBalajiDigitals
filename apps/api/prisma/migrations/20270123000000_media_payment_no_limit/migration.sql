-- Line items such as recce and rectification: payment requests on an order with one are never
-- flagged over the order value (owner, 2026-12-28). The Admin ticks them in Master Library.
ALTER TABLE "Media" ADD COLUMN "payment_no_limit" BOOLEAN NOT NULL DEFAULT false;
