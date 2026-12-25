-- Uploaded sheets with rows still to correct (owner, 2026-12-25).
CREATE TABLE "UploadFix" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "owner_id" INTEGER NOT NULL,
    "owner_role" TEXT NOT NULL,
    "file_name" TEXT,
    "path" TEXT NOT NULL,
    "wrong_count" INTEGER NOT NULL,
    "data" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UploadFix_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "UploadFix_owner_id_updated_at_idx" ON "UploadFix"("owner_id", "updated_at");
ALTER TABLE "UploadFix" ADD CONSTRAINT "UploadFix_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
