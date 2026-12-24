-- Location of field staff while on duty (owner, 2026-12-24). Two new tables; no existing row is changed.

CREATE TABLE "TrackSession" (
    "id" SERIAL NOT NULL,
    "attendance_id" INTEGER NOT NULL,
    "code_hash" TEXT,
    "code_expires_at" TIMESTAMP(3),
    "token_hash" TEXT,
    "paired_at" TIMESTAMP(3),
    "stop_at" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3),
    "state" TEXT,
    "battery_pct" INTEGER,
    "charging" BOOLEAN,
    "location_ok" BOOLEAN,
    "power_saver" BOOLEAN,
    "device" TEXT,
    "last_at" TIMESTAMP(3),
    "last_lat" DOUBLE PRECISION,
    "last_lng" DOUBLE PRECISION,
    "last_accuracy_m" DOUBLE PRECISION,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrackSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "TrackPoint" (
    "id" SERIAL NOT NULL,
    "session_id" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "accuracy_m" REAL,
    "stop" BOOLEAN NOT NULL DEFAULT false,
    "mocked" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "TrackPoint_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TrackSession_attendance_id_key" ON "TrackSession"("attendance_id");
CREATE UNIQUE INDEX "TrackSession_code_hash_key" ON "TrackSession"("code_hash");
CREATE UNIQUE INDEX "TrackSession_token_hash_key" ON "TrackSession"("token_hash");
CREATE UNIQUE INDEX "TrackPoint_session_id_at_key" ON "TrackPoint"("session_id", "at");
CREATE INDEX "TrackPoint_at_idx" ON "TrackPoint"("at");

ALTER TABLE "TrackSession" ADD CONSTRAINT "TrackSession_attendance_id_fkey"
    FOREIGN KEY ("attendance_id") REFERENCES "Attendance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TrackPoint" ADD CONSTRAINT "TrackPoint_session_id_fkey"
    FOREIGN KEY ("session_id") REFERENCES "TrackSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
