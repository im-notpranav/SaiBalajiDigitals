-- Monthly work on day sheets (owner, 2026-12-26): a job a person sets once, which comes back on
-- their day sheet, with a reminder, on the same day of every month.
CREATE TABLE "MonthlyJob" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "starts_on" DATE NOT NULL,
    "time" TEXT NOT NULL DEFAULT '09:00',
    "note" TEXT NOT NULL,
    "client_name" TEXT,
    "area" TEXT,
    "remarks" TEXT,
    "order_id" INTEGER,
    "last_day" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MonthlyJob_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MonthlyJob_user_id_idx" ON "MonthlyJob"("user_id");
ALTER TABLE "MonthlyJob" ADD CONSTRAINT "MonthlyJob_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DaySheetEntry" ADD COLUMN "monthly_id" INTEGER;
CREATE INDEX "DaySheetEntry_monthly_id_idx" ON "DaySheetEntry"("monthly_id");
ALTER TABLE "DaySheetEntry" ADD CONSTRAINT "DaySheetEntry_monthly_id_fkey"
    FOREIGN KEY ("monthly_id") REFERENCES "MonthlyJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;
