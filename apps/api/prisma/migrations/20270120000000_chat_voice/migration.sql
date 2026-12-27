-- Voice messages in staff chat (owner, 2026-12-27). The recording goes with its message after 15 days
-- (ON DELETE CASCADE). No audit triggers here on purpose, as for the other chat tables.

ALTER TABLE "ChatMessage" ADD COLUMN "voice_seconds" INTEGER;

CREATE TABLE "ChatVoice" (
    "message_id" INTEGER NOT NULL,
    "mime" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    CONSTRAINT "ChatVoice_pkey" PRIMARY KEY ("message_id")
);
ALTER TABLE "ChatVoice" ADD CONSTRAINT "ChatVoice_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
