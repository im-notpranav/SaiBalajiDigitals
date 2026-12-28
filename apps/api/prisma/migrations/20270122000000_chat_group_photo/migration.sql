-- A chat group's own picture, set by its owner or an Admin (owner, 2026-12-28).
ALTER TABLE "ChatRoom" ADD COLUMN "photo_url" TEXT, ADD COLUMN "photo_key" TEXT;
