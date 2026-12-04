-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "screeningCriteriaId" TEXT;

-- CreateIndex
CREATE INDEX "Application_screeningCriteriaId_idx" ON "Application"("screeningCriteriaId");

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_screeningCriteriaId_fkey" FOREIGN KEY ("screeningCriteriaId") REFERENCES "ScreeningCriteria"("id") ON DELETE SET NULL ON UPDATE CASCADE;

