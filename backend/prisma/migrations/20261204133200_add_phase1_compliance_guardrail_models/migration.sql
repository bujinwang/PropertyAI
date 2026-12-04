-- CreateEnum
CREATE TYPE "ScreeningDecision" AS ENUM ('RECOMMENDED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AdverseActionStage" AS ENUM ('PRE_ADVERSE', 'ADVERSE', 'RESCINDED');

-- CreateEnum
CREATE TYPE "FairHousingFlagStatus" AS ENUM ('OPEN', 'ACKNOWLEDGED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "ComplianceScanStatus" AS ENUM ('PENDING', 'RUNNING', 'PASSED', 'FAILED');

-- AlterTable
ALTER TABLE "AuditEntry" ADD COLUMN "actionType" TEXT,
ADD COLUMN "correlationId" TEXT,
ADD COLUMN "entitySubType" TEXT,
ADD COLUMN "reasonCode" TEXT;

-- AlterTable
ALTER TABLE "Consent" ADD COLUMN "documentId" TEXT,
ADD COLUMN "ipAddress" TEXT,
ADD COLUMN "userAgent" TEXT;

-- CreateTable
CREATE TABLE "ScreeningCriteria" (
    "id" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT false,
    "minCreditScore" DOUBLE PRECISION,
    "maxRentToIncome" DOUBLE PRECISION,
    "maxEvictions" INTEGER,
    "criminalPolicy" TEXT,
    "incomeVerifiedBy" TEXT,
    "petPolicy" TEXT,
    "occupancyStandard" TEXT,
    "writtenById" TEXT NOT NULL,
    "approvedById" TEXT,
    "effectiveFrom" TIMESTAMP(3),

    CONSTRAINT "ScreeningCriteria_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScreeningReport" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "criteriaId" TEXT,
    "consentId" TEXT,
    "provider" TEXT NOT NULL,
    "permissiblePurpose" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "scoreFactors" JSONB,
    "creditSummary" JSONB,
    "criminalRecords" JSONB,
    "evictionRecords" JSONB,
    "rawReportUrl" TEXT,

    CONSTRAINT "ScreeningReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ScreeningDecisionRecord" (
    "id" TEXT NOT NULL,
    "decision" "ScreeningDecision" NOT NULL,
    "criteriaId" TEXT,
    "rationale" TEXT,
    "aiAssisted" BOOLEAN,
    "modelVersion" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScreeningDecisionRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdverseActionNotice" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT,
    "rentalId" TEXT,
    "screeningReportId" TEXT,
    "stage" "AdverseActionStage" NOT NULL DEFAULT 'PRE_ADVERSE',
    "disputeDeadlineAt" TIMESTAMP(3),
    "craName" TEXT,
    "craAddress" TEXT,
    "craPhone" TEXT,
    "freeCopyRightsUrl" TEXT,
    "disputeRightsUrl" TEXT,
    "reportCopyUrl" TEXT,
    "summaryOfRightsUrl" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdverseActionNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FairHousingAudit" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT,
    "rentalId" TEXT NOT NULL,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "criteriaId" TEXT,
    "decisionId" TEXT,
    "metadata" JSONB,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FairHousingAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComplianceScan" (
    "id" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "scanType" TEXT NOT NULL,
    "status" "ComplianceScanStatus" NOT NULL DEFAULT 'PENDING',
    "issues" JSONB,
    "scannedById" TEXT,
    "expiresAt" TIMESTAMP(3),
    "supersededById" TEXT,

    CONSTRAINT "ComplianceScan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FairHousingFlag" (
    "id" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "flagType" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "description" TEXT,
    "evidenceJson" JSONB,
    "status" "FairHousingFlagStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "FairHousingFlag_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ScreeningCriteria_rentalId_idx" ON "ScreeningCriteria"("rentalId");

-- CreateIndex
CREATE INDEX "ScreeningCriteria_isActive_idx" ON "ScreeningCriteria"("isActive");

-- CreateIndex
CREATE UNIQUE INDEX "ScreeningCriteria_rentalId_version_key" ON "ScreeningCriteria"("rentalId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ScreeningReport_applicationId_key" ON "ScreeningReport"("applicationId");

-- CreateIndex
CREATE INDEX "ScreeningReport_criteriaId_idx" ON "ScreeningReport"("criteriaId");

-- CreateIndex
CREATE INDEX "ScreeningDecisionRecord_criteriaId_idx" ON "ScreeningDecisionRecord"("criteriaId");

-- CreateIndex
CREATE INDEX "AdverseActionNotice_applicationId_idx" ON "AdverseActionNotice"("applicationId");

-- CreateIndex
CREATE INDEX "AdverseActionNotice_stage_idx" ON "AdverseActionNotice"("stage");

-- CreateIndex
CREATE INDEX "FairHousingAudit_rentalId_occurredAt_idx" ON "FairHousingAudit"("rentalId", "occurredAt");

-- CreateIndex
CREATE INDEX "FairHousingAudit_action_idx" ON "FairHousingAudit"("action");

-- CreateIndex
CREATE INDEX "FairHousingAudit_applicationId_idx" ON "FairHousingAudit"("applicationId");

-- CreateIndex
CREATE INDEX "ComplianceScan_rentalId_idx" ON "ComplianceScan"("rentalId");

-- CreateIndex
CREATE INDEX "FairHousingFlag_rentalId_idx" ON "FairHousingFlag"("rentalId");

-- CreateIndex
CREATE INDEX "AuditEntry_correlationId_idx" ON "AuditEntry"("correlationId");

-- AddForeignKey
ALTER TABLE "Consent" ADD CONSTRAINT "Consent_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningCriteria" ADD CONSTRAINT "ScreeningCriteria_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningCriteria" ADD CONSTRAINT "ScreeningCriteria_writtenById_fkey" FOREIGN KEY ("writtenById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningCriteria" ADD CONSTRAINT "ScreeningCriteria_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningReport" ADD CONSTRAINT "ScreeningReport_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningReport" ADD CONSTRAINT "ScreeningReport_criteriaId_fkey" FOREIGN KEY ("criteriaId") REFERENCES "ScreeningCriteria"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningReport" ADD CONSTRAINT "ScreeningReport_consentId_fkey" FOREIGN KEY ("consentId") REFERENCES "Consent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningDecisionRecord" ADD CONSTRAINT "ScreeningDecisionRecord_criteriaId_fkey" FOREIGN KEY ("criteriaId") REFERENCES "ScreeningCriteria"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScreeningDecisionRecord" ADD CONSTRAINT "ScreeningDecisionRecord_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdverseActionNotice" ADD CONSTRAINT "AdverseActionNotice_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdverseActionNotice" ADD CONSTRAINT "AdverseActionNotice_screeningReportId_fkey" FOREIGN KEY ("screeningReportId") REFERENCES "ScreeningReport"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdverseActionNotice" ADD CONSTRAINT "AdverseActionNotice_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FairHousingAudit" ADD CONSTRAINT "FairHousingAudit_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FairHousingAudit" ADD CONSTRAINT "FairHousingAudit_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FairHousingAudit" ADD CONSTRAINT "FairHousingAudit_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FairHousingAudit" ADD CONSTRAINT "FairHousingAudit_criteriaId_fkey" FOREIGN KEY ("criteriaId") REFERENCES "ScreeningCriteria"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FairHousingAudit" ADD CONSTRAINT "FairHousingAudit_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "ScreeningDecisionRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplianceScan" ADD CONSTRAINT "ComplianceScan_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplianceScan" ADD CONSTRAINT "ComplianceScan_scannedById_fkey" FOREIGN KEY ("scannedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FairHousingFlag" ADD CONSTRAINT "FairHousingFlag_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FairHousingFlag" ADD CONSTRAINT "FairHousingFlag_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

