-- Staff chat (owner, 2026-12-27). No audit triggers here on purpose: the audit log would keep the
-- words of messages that must be gone after 15 days.

CREATE TYPE "ChatRoomKind" AS ENUM ('DIRECT', 'GROUP');
CREATE TYPE "ChatRoomStatus" AS ENUM ('PENDING', 'ACTIVE', 'REJECTED');

CREATE TABLE "ChatRoom" (
    "id" SERIAL NOT NULL,
    "kind" "ChatRoomKind" NOT NULL,
    "status" "ChatRoomStatus" NOT NULL DEFAULT 'ACTIVE',
    "name" TEXT,
    "direct_key" TEXT,
    "owner_id" INTEGER,
    "auto_roles" "Role"[] DEFAULT ARRAY[]::"Role"[],
    "decided_by" INTEGER,
    "decided_at" TIMESTAMP(3),
    "reject_reason" TEXT,
    "last_message_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatRoom_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChatRoom_direct_key_key" ON "ChatRoom"("direct_key");
CREATE INDEX "ChatRoom_kind_status_idx" ON "ChatRoom"("kind", "status");
ALTER TABLE "ChatRoom" ADD CONSTRAINT "ChatRoom_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ChatRoom" ADD CONSTRAINT "ChatRoom_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ChatMember" (
    "id" SERIAL NOT NULL,
    "room_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "left_at" TIMESTAMP(3),
    "last_read_id" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "ChatMember_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChatMember_room_id_user_id_key" ON "ChatMember"("room_id", "user_id");
CREATE INDEX "ChatMember_user_id_idx" ON "ChatMember"("user_id");
ALTER TABLE "ChatMember" ADD CONSTRAINT "ChatMember_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "ChatRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatMember" ADD CONSTRAINT "ChatMember_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "ChatMessage" (
    "id" SERIAL NOT NULL,
    "room_id" INTEGER NOT NULL,
    "sender_id" INTEGER,
    "system" BOOLEAN NOT NULL DEFAULT false,
    "body" TEXT NOT NULL,
    "client_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ChatMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ChatMessage_room_id_id_idx" ON "ChatMessage"("room_id", "id");
CREATE INDEX "ChatMessage_created_at_idx" ON "ChatMessage"("created_at");
CREATE UNIQUE INDEX "ChatMessage_sender_id_client_key_key" ON "ChatMessage"("sender_id", "client_key");
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "ChatRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatMessage" ADD CONSTRAINT "ChatMessage_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
