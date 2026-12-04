-- CreateEnum
CREATE TYPE "VirtualStagingStatus" AS ENUM ('PENDING', 'COMPLETED', 'BLOCKED', 'FAILED');

-- CreateEnum
CREATE TYPE "VirtualStagingRoom" AS ENUM ('LIVING_ROOM', 'BEDROOM', 'KITCHEN', 'DINING_ROOM', 'BATHROOM', 'HOME_OFFICE', 'OUTDOOR');

-- CreateEnum
CREATE TYPE "VirtualStagingStyle" AS ENUM ('MODERN', 'SCANDINAVIAN', 'TRADITIONAL', 'INDUSTRIAL', 'MINIMAL');

-- CreateTable
CREATE TABLE "VirtualStagedImage" (
    "id" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "sourceImageId" INTEGER,
    "sourceImageUrl" TEXT NOT NULL,
    "roomType" "VirtualStagingRoom" NOT NULL,
    "style" "VirtualStagingStyle" NOT NULL,
    "requestNotes" TEXT,
    "promptText" TEXT NOT NULL,
    "promptHash" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" "VirtualStagingStatus" NOT NULL DEFAULT 'PENDING',
    "blockReason" TEXT,
    "violations" JSONB,
    "disclosureLabel" TEXT NOT NULL DEFAULT 'Virtually staged',
    "disclosureRequired" BOOLEAN NOT NULL DEFAULT true,
    "outputUrl" TEXT,
    "outputMimeType" TEXT,
    "outputWidth" INTEGER,
    "outputHeight" INTEGER,
    "errorMessage" TEXT,
    "requestedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "VirtualStagedImage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VirtualStagedImage_rentalId_createdAt_idx" ON "VirtualStagedImage"("rentalId", "createdAt");

-- CreateIndex
CREATE INDEX "VirtualStagedImage_status_idx" ON "VirtualStagedImage"("status");

-- CreateIndex
CREATE INDEX "VirtualStagedImage_sourceImageId_idx" ON "VirtualStagedImage"("sourceImageId");

-- AddForeignKey
ALTER TABLE "VirtualStagedImage" ADD CONSTRAINT "VirtualStagedImage_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualStagedImage" ADD CONSTRAINT "VirtualStagedImage_sourceImageId_fkey" FOREIGN KEY ("sourceImageId") REFERENCES "RentalImage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VirtualStagedImage" ADD CONSTRAINT "VirtualStagedImage_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

