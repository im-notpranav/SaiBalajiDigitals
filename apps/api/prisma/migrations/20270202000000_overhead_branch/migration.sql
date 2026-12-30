-- Monthly costs may be put on a branch, or left as head office costs (owner, 2026-12-29).
-- Every cost typed so far stays a head office cost.
ALTER TABLE "OverheadCost" ADD COLUMN "branch_id" INTEGER;
ALTER TABLE "OverheadCost" ADD CONSTRAINT "OverheadCost_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
