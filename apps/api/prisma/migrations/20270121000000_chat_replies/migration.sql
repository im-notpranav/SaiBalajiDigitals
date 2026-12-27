-- Staff chat, second round (owner, 2026-12-27): replies, tags, delivered and read times, reactions,
-- edit, delete for everyone, forward, pin and mute. No audit triggers here on purpose, as for the
-- other chat tables.

ALTER TABLE "ChatRoom" ADD COLUMN "rev" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "pinned_id" INTEGER;
ALTER TABLE "ChatRoom" ADD CONSTRAINT "ChatRoom_pinned_id_fkey" FOREIGN KEY ("pinned_id") REFERENCES "ChatMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ChatMember" ADD COLUMN "last_delivered_id" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "muted_until" TIMESTAMP(3);
UPDATE "ChatMember" SET "last_delivered_id" = "last_read_id";

ALTER TABLE "ChatMessage"
    ADD COLUMN "reply_to_id" INTEGER,
    ADD COLUMN "mentions" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    ADD COLUMN "mention_all" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "forwarded" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "edited_at" TIMESTAMP(3),
    ADD COLUMN "deleted_at" TIMESTAMP(3),
    ADD COLUMN "rev" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "ChatMessage_reply_to_id_idx" ON "ChatMessage"("reply_to_id");
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_reply_to_id_fkey" FOREIGN KEY ("reply_to_id") REFERENCES "ChatMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ChatReaction" (
    "message_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "emoji" TEXT NOT NULL,
    CONSTRAINT "ChatReaction_pkey" PRIMARY KEY ("message_id", "user_id")
);
ALTER TABLE "ChatReaction" ADD CONSTRAINT "ChatReaction_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatReaction" ADD CONSTRAINT "ChatReaction_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ChatRead" (
    "id" SERIAL NOT NULL,
    "room_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "up_to_id" INTEGER NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatRead_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChatRead_room_id_user_id_up_to_id_idx" ON "ChatRead"("room_id", "user_id", "up_to_id");
CREATE INDEX "ChatRead_at_idx" ON "ChatRead"("at");
ALTER TABLE "ChatRead" ADD CONSTRAINT "ChatRead_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "ChatRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatRead" ADD CONSTRAINT "ChatRead_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
