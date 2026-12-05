-- CreateEnum
CREATE TYPE "LeaseSigningStatus" AS ENUM ('DRAFT', 'SENT', 'COMPLETED', 'DECLINED', 'VOIDED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "LeaseSignatureRole" AS ENUM ('TENANT', 'LANDLORD');

-- CreateEnum
CREATE TYPE "LeaseSignatureStatus" AS ENUM ('INVITED', 'VIEWED', 'SIGNED', 'DECLINED');

-- CreateTable
CREATE TABLE "LeaseSigningEnvelope" (
    "id" TEXT NOT NULL,
    "leaseId" TEXT NOT NULL,
    "status" "LeaseSigningStatus" NOT NULL DEFAULT 'SENT',
    "content" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "contentVersion" TEXT NOT NULL DEFAULT '1.0.0',
    "createdById" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "voidedAt" TIMESTAMP(3),
    "voidReason" TEXT,
    "certificate" JSONB,
    "certificateHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeaseSigningEnvelope_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeaseSignature" (
    "id" TEXT NOT NULL,
    "envelopeId" TEXT NOT NULL,
    "role" "LeaseSignatureRole" NOT NULL,
    "status" "LeaseSignatureStatus" NOT NULL DEFAULT 'INVITED',
    "signerId" TEXT,
    "signerName" TEXT NOT NULL,
    "signerEmail" TEXT,
    "tokenHash" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "viewedAt" TIMESTAMP(3),
    "signedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "declineReason" TEXT,
    "typedName" TEXT,
    "consentAcceptedAt" TIMESTAMP(3),
    "consentVersion" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "contentHashAtSigning" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeaseSignature_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LeaseSigningEnvelope_leaseId_idx" ON "LeaseSigningEnvelope"("leaseId");

-- CreateIndex
CREATE INDEX "LeaseSigningEnvelope_status_idx" ON "LeaseSigningEnvelope"("status");

-- CreateIndex
CREATE UNIQUE INDEX "LeaseSignature_tokenHash_key" ON "LeaseSignature"("tokenHash");

-- CreateIndex
CREATE INDEX "LeaseSignature_envelopeId_idx" ON "LeaseSignature"("envelopeId");

-- CreateIndex
CREATE INDEX "LeaseSignature_status_idx" ON "LeaseSignature"("status");

-- CreateIndex
CREATE INDEX "LeaseSignature_signerId_idx" ON "LeaseSignature"("signerId");

-- AddForeignKey
ALTER TABLE "LeaseSigningEnvelope" ADD CONSTRAINT "LeaseSigningEnvelope_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "Lease"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaseSigningEnvelope" ADD CONSTRAINT "LeaseSigningEnvelope_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaseSignature" ADD CONSTRAINT "LeaseSignature_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "LeaseSigningEnvelope"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeaseSignature" ADD CONSTRAINT "LeaseSignature_signerId_fkey" FOREIGN KEY ("signerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

