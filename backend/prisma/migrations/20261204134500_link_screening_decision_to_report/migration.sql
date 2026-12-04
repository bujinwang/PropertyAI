-- AlterTable
ALTER TABLE "ScreeningDecisionRecord" ADD COLUMN     "screeningReportId" TEXT NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "ScreeningDecisionRecord_screeningReportId_key" ON "ScreeningDecisionRecord"("screeningReportId");

-- AddForeignKey
ALTER TABLE "ScreeningDecisionRecord" ADD CONSTRAINT "ScreeningDecisionRecord_screeningReportId_fkey" FOREIGN KEY ("screeningReportId") REFERENCES "ScreeningReport"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

