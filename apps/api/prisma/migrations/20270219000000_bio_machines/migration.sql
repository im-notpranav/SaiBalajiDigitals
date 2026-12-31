-- Punches straight from the BioMax machines (owner, 2026-12-31).

-- CreateTable
CREATE TABLE "BioMachine" (
    "id" SERIAL NOT NULL,
    "cloud_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "branch_id" INTEGER,
    "last_seen" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BioMachine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BioPerson" (
    "id" SERIAL NOT NULL,
    "number" TEXT NOT NULL,
    "name" TEXT,
    "designation" TEXT,
    "user_id" INTEGER,

    CONSTRAINT "BioPerson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BioPunch" (
    "id" SERIAL NOT NULL,
    "machine_id" INTEGER NOT NULL,
    "number" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "day" DATE NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL,
    "io_mode" TEXT,
    "verify_mode" TEXT,

    CONSTRAINT "BioPunch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BioMachine_cloud_id_key" ON "BioMachine"("cloud_id");

-- CreateIndex
CREATE INDEX "BioMachine_branch_id_idx" ON "BioMachine"("branch_id");

-- CreateIndex
CREATE UNIQUE INDEX "BioPerson_number_key" ON "BioPerson"("number");

-- CreateIndex
CREATE INDEX "BioPerson_user_id_idx" ON "BioPerson"("user_id");

-- CreateIndex
CREATE INDEX "BioPunch_day_idx" ON "BioPunch"("day");

-- CreateIndex
CREATE UNIQUE INDEX "BioPunch_machine_id_number_at_key" ON "BioPunch"("machine_id", "number", "at");

-- AddForeignKey
ALTER TABLE "BioMachine" ADD CONSTRAINT "BioMachine_branch_id_fkey" FOREIGN KEY ("branch_id") REFERENCES "Branch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BioPerson" ADD CONSTRAINT "BioPerson_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BioPunch" ADD CONSTRAINT "BioPunch_machine_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "BioMachine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Who a number belongs to decides whose attendance it is, so a change is kept in the audit log.
CREATE TRIGGER trg_bio_person_audit AFTER UPDATE OR DELETE ON "BioPerson" FOR EACH ROW EXECUTE FUNCTION fn_audit_row();
