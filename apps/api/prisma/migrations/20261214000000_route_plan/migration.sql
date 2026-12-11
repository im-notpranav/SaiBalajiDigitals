-- Role review phase 5 (2026-12-11), D19: Route Plan. One team visits several orders on one
-- day in a set order. Each stop stays an ordinary WorkJob linked to the plan with its visit
-- number; only the first stop holds the team's calendar.

CREATE TABLE "RoutePlan" (
    "id" SERIAL NOT NULL,
    "day" DATE NOT NULL,
    "created_by" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoutePlan_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RoutePlan_day_idx" ON "RoutePlan"("day");

ALTER TABLE "RoutePlan" ADD CONSTRAINT "RoutePlan_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "WorkJob" ADD COLUMN "route_plan_id" INTEGER,
ADD COLUMN "route_seq" INTEGER;

CREATE INDEX "WorkJob_route_plan_id_idx" ON "WorkJob"("route_plan_id");

ALTER TABLE "WorkJob" ADD CONSTRAINT "WorkJob_route_plan_id_fkey" FOREIGN KEY ("route_plan_id") REFERENCES "RoutePlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
