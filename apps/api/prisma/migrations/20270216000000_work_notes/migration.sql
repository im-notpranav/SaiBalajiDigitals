-- CreateTable
CREATE TABLE "WorkNote" (
    "id" SERIAL NOT NULL,
    "ownerId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "colour" TEXT NOT NULL,
    "orderRef" TEXT NOT NULL,
    "trashed" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NoteAccess" (
    "noteId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "edit" BOOLEAN NOT NULL,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "reminder" TIMESTAMP(3),

    CONSTRAINT "NoteAccess_pkey" PRIMARY KEY ("noteId","userId")
);

-- CreateIndex
CREATE INDEX "WorkNote_ownerId_idx" ON "WorkNote"("ownerId");

-- CreateIndex
CREATE INDEX "NoteAccess_userId_reminder_idx" ON "NoteAccess"("userId", "reminder");

-- AddForeignKey
ALTER TABLE "WorkNote" ADD CONSTRAINT "WorkNote_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NoteAccess" ADD CONSTRAINT "NoteAccess_noteId_fkey" FOREIGN KEY ("noteId") REFERENCES "WorkNote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NoteAccess" ADD CONSTRAINT "NoteAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
