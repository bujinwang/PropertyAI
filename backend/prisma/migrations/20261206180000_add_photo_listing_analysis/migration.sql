-- CreateEnum
CREATE TYPE "PhotoFactStatus" AS ENUM ('PENDING', 'COMPLETED', 'BLOCKED', 'FAILED');

-- CreateEnum
CREATE TYPE "PhotoRoomType" AS ENUM ('LIVING_ROOM', 'BEDROOM', 'KITCHEN', 'DINING_ROOM', 'BATHROOM', 'HOME_OFFICE', 'OUTDOOR', 'OTHER');

-- CreateTable
CREATE TABLE "PhotoListingAnalysis" (
    "id" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "imageId" INTEGER NOT NULL,
    "imageUrl" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" "PhotoFactStatus" NOT NULL DEFAULT 'PENDING',
    "promptHash" TEXT NOT NULL,
    "roomType" "PhotoRoomType",
    "condition" TEXT,
    "lighting" TEXT,
    "observations" JSONB,
    "proposedAmenities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "proposedAppliances" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "warnings" JSONB,
    "blockReason" TEXT,
    "violations" JSONB,
    "disclosureLabel" TEXT NOT NULL DEFAULT 'AI-extracted from photo',
    "disclosureRequired" BOOLEAN NOT NULL DEFAULT true,
    "errorMessage" TEXT,
    "requestedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3),
    "appliedById" TEXT,
    "appliedAmenities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "appliedAppliances" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "PhotoListingAnalysis_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PhotoListingAnalysis_rentalId_createdAt_idx" ON "PhotoListingAnalysis"("rentalId", "createdAt");

-- CreateIndex
CREATE INDEX "PhotoListingAnalysis_imageId_idx" ON "PhotoListingAnalysis"("imageId");

-- CreateIndex
CREATE INDEX "PhotoListingAnalysis_status_idx" ON "PhotoListingAnalysis"("status");

-- CreateIndex
CREATE INDEX "PhotoListingAnalysis_appliedById_idx" ON "PhotoListingAnalysis"("appliedById");

-- AddForeignKey
ALTER TABLE "PhotoListingAnalysis" ADD CONSTRAINT "PhotoListingAnalysis_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoListingAnalysis" ADD CONSTRAINT "PhotoListingAnalysis_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "RentalImage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoListingAnalysis" ADD CONSTRAINT "PhotoListingAnalysis_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PhotoListingAnalysis" ADD CONSTRAINT "PhotoListingAnalysis_appliedById_fkey" FOREIGN KEY ("appliedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
