-- AlterTable
ALTER TABLE "RentPayment" ADD COLUMN     "appliedAmount" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- Existing successful payments were applied in full under the old rules.
UPDATE "RentPayment"
SET "appliedAmount" = "amount"
WHERE "status" = 'SUCCEEDED';
