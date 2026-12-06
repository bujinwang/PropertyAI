-- AlterTable
ALTER TABLE "AdverseActionNotice" ADD COLUMN     "reasonCodes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "ScreeningDecisionRecord" ADD COLUMN     "evaluation" JSONB,
ADD COLUMN     "evaluationVersion" TEXT,
ADD COLUMN     "individualizedAssessment" TEXT,
ADD COLUMN     "reasonCodes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- CreateIndex
CREATE INDEX "ScreeningDecisionRecord_decision_idx" ON "ScreeningDecisionRecord"("decision");

-- CreateIndex
CREATE INDEX "ScreeningDecisionRecord_decidedAt_idx" ON "ScreeningDecisionRecord"("decidedAt");

