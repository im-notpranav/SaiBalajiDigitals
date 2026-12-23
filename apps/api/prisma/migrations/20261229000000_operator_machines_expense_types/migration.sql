-- An operator may work several machines. User.machine_id stays in place but is no longer read.
CREATE TABLE "OperatorMachine" (
    "user_id" INTEGER NOT NULL,
    "machine_id" INTEGER NOT NULL,

    CONSTRAINT "OperatorMachine_pkey" PRIMARY KEY ("user_id", "machine_id")
);

CREATE INDEX "OperatorMachine_machine_id_idx" ON "OperatorMachine"("machine_id");

ALTER TABLE "OperatorMachine" ADD CONSTRAINT "OperatorMachine_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OperatorMachine" ADD CONSTRAINT "OperatorMachine_machine_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "Machine"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "OperatorMachine" ("user_id", "machine_id")
SELECT "id", "machine_id" FROM "User" WHERE "machine_id" IS NOT NULL;

-- The "Details for Expenses" list on a payment request. The older values stay for past requests.
ALTER TYPE "PaymentCategory" ADD VALUE 'GENERAL';
ALTER TYPE "PaymentCategory" ADD VALUE 'SCAFFOLDING';
ALTER TYPE "PaymentCategory" ADD VALUE 'TRANSPORTATION';
ALTER TYPE "PaymentCategory" ADD VALUE 'TRAVELING';
ALTER TYPE "PaymentCategory" ADD VALUE 'SALARY_ADVANCE';
ALTER TYPE "PaymentCategory" ADD VALUE 'SALARY_AMOUNT';
