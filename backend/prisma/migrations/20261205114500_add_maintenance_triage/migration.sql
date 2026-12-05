-- CreateEnum
CREATE TYPE "TriageSeverity" AS ENUM ('EMERGENCY', 'URGENT', 'ROUTINE', 'LOW');

-- CreateTable
CREATE TABLE "MaintenanceTriage" (
    "id" TEXT NOT NULL,
    "maintenanceRequestId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "severity" "TriageSeverity" NOT NULL,
    "recommendedPriority" "Priority" NOT NULL,
    "category" TEXT NOT NULL,
    "responseTargetHours" INTEGER NOT NULL,
    "summary" TEXT NOT NULL,
    "signals" JSONB NOT NULL,
    "safetyFlags" JSONB NOT NULL,
    "vendorCandidates" JSONB NOT NULL,
    "recommendedVendorId" TEXT,
    "requestUpdatedAt" TIMESTAMP(3) NOT NULL,
    "aiAssisted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MaintenanceTriage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MaintenanceTriage_maintenanceRequestId_key" ON "MaintenanceTriage"("maintenanceRequestId");

-- CreateIndex
CREATE INDEX "MaintenanceTriage_severity_idx" ON "MaintenanceTriage"("severity");

-- CreateIndex
CREATE INDEX "MaintenanceTriage_recommendedVendorId_idx" ON "MaintenanceTriage"("recommendedVendorId");

-- AddForeignKey
ALTER TABLE "MaintenanceTriage" ADD CONSTRAINT "MaintenanceTriage_maintenanceRequestId_fkey" FOREIGN KEY ("maintenanceRequestId") REFERENCES "MaintenanceRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaintenanceTriage" ADD CONSTRAINT "MaintenanceTriage_recommendedVendorId_fkey" FOREIGN KEY ("recommendedVendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

