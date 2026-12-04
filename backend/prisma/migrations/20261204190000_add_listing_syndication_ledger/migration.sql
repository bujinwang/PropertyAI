-- CreateEnum
CREATE TYPE "PublicationStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "ListingEventType" AS ENUM ('VIEW', 'INQUIRY', 'SAVED', 'SHARE');

-- CreateTable
CREATE TABLE "ListingPublication" (
    "id" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "platformId" TEXT NOT NULL,
    "status" "PublicationStatus" NOT NULL DEFAULT 'PENDING',
    "externalId" TEXT,
    "externalUrl" TEXT,
    "publishedAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ListingPublication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ListingPerformanceEvent" (
    "id" TEXT NOT NULL,
    "publicationId" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "platformId" TEXT NOT NULL,
    "type" "ListingEventType" NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "externalEventId" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ListingPerformanceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ListingPublication_rentalId_idx" ON "ListingPublication"("rentalId");

-- CreateIndex
CREATE INDEX "ListingPublication_platformId_idx" ON "ListingPublication"("platformId");

-- CreateIndex
CREATE INDEX "ListingPublication_status_idx" ON "ListingPublication"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ListingPublication_rentalId_platformId_key" ON "ListingPublication"("rentalId", "platformId");

-- CreateIndex
CREATE INDEX "ListingPerformanceEvent_rentalId_occurredAt_idx" ON "ListingPerformanceEvent"("rentalId", "occurredAt");

-- CreateIndex
CREATE INDEX "ListingPerformanceEvent_platformId_occurredAt_idx" ON "ListingPerformanceEvent"("platformId", "occurredAt");

-- CreateIndex
CREATE UNIQUE INDEX "ListingPerformanceEvent_platformId_externalEventId_key" ON "ListingPerformanceEvent"("platformId", "externalEventId");

-- AddForeignKey
ALTER TABLE "ListingPublication" ADD CONSTRAINT "ListingPublication_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingPublication" ADD CONSTRAINT "ListingPublication_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "SyndicationPlatform"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingPublication" ADD CONSTRAINT "ListingPublication_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingPerformanceEvent" ADD CONSTRAINT "ListingPerformanceEvent_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "ListingPublication"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ListingPerformanceEvent" ADD CONSTRAINT "ListingPerformanceEvent_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE CASCADE ON UPDATE CASCADE;

