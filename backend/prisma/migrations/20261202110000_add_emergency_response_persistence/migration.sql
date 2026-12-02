-- Emergency Response persistence layer.
--
-- This migration is intentionally IDEMPOTENT. This repository's migration chain
-- is not the schema source of truth (CI reconciles with `prisma db push`), so a
-- fresh database may already contain some of these objects via db push while a
-- migrated one does not. Every DDL statement is guarded so applying this file
-- twice — or after db push — is a no-op rather than a failure.
--
-- Generated from prisma/schema.prisma with `prisma migrate diff`; only the
-- emergency-response objects were retained. No data is modified.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmergencyAlertType') THEN
    CREATE TYPE "EmergencyAlertType" AS ENUM ('FIRE', 'MEDICAL', 'SECURITY', 'MAINTENANCE', 'WEATHER', 'OTHER');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmergencyAlertPriority') THEN
    CREATE TYPE "EmergencyAlertPriority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmergencyAlertStatus') THEN
    CREATE TYPE "EmergencyAlertStatus" AS ENUM ('ACTIVE', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmergencyIncidentStatus') THEN
    CREATE TYPE "EmergencyIncidentStatus" AS ENUM ('PENDING', 'SUBMITTED', 'ACKNOWLEDGED', 'CLOSED');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmergencyServiceType') THEN
    CREATE TYPE "EmergencyServiceType" AS ENUM ('CALL_911', 'FIRE', 'POLICE', 'MEDICAL', 'UTILITY', 'OTHER');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmergencyServicesReportStatus') THEN
    CREATE TYPE "EmergencyServicesReportStatus" AS ENUM ('PENDING', 'DISPATCHED', 'EN_ROUTE', 'ON_SCENE', 'RESOLVED', 'CANCELLED');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmergencyServicesUpdateType') THEN
    CREATE TYPE "EmergencyServicesUpdateType" AS ENUM ('DISPATCH', 'EN_ROUTE', 'ARRIVAL', 'STATUS_CHANGE', 'COMPLETION');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmergencyCommunicationType') THEN
    CREATE TYPE "EmergencyCommunicationType" AS ENUM ('CALL_INITIATED', 'CALL_CONNECTED', 'INFORMATION_PROVIDED', 'CALLBACK_RECEIVED', 'STATUS_UPDATE', 'CALL_ENDED');
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'EmergencyChatType') THEN
    CREATE TYPE "EmergencyChatType" AS ENUM ('TEXT', 'VOICE', 'IMAGE', 'LOCATION', 'QUICK_RESPONSE');
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS "EmergencyAlert" (
    "id" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "maintenanceRequestId" TEXT,
    "type" "EmergencyAlertType" NOT NULL DEFAULT 'OTHER',
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "priority" "EmergencyAlertPriority" NOT NULL DEFAULT 'MEDIUM',
    "status" "EmergencyAlertStatus" NOT NULL DEFAULT 'ACTIVE',
    "reportedById" TEXT NOT NULL,
    "assignedToId" TEXT,
    "estimatedResolution" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmergencyAlert_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EmergencyAlertUpdate" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "status" "EmergencyAlertStatus",
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmergencyAlertUpdate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EmergencyContact" (
    "id" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "department" TEXT,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "alternatePhone" TEXT,
    "availability" JSONB,
    "specialties" JSONB,
    "priority" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmergencyContact_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EmergencyProtocolStep" (
    "id" TEXT NOT NULL,
    "protocolId" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "completedById" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmergencyProtocolStep_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EmergencyIncidentReport" (
    "id" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "alertId" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "details" JSONB,
    "status" "EmergencyIncidentStatus" NOT NULL DEFAULT 'PENDING',
    "reportedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmergencyIncidentReport_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EmergencyServicesReport" (
    "id" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "alertId" TEXT,
    "serviceType" "EmergencyServiceType" NOT NULL,
    "status" "EmergencyServicesReportStatus" NOT NULL DEFAULT 'PENDING',
    "details" JSONB,
    "reportedById" TEXT NOT NULL,
    "referenceNumber" TEXT,
    "communicationStatus" JSONB,
    "reportedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmergencyServicesReport_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EmergencyServicesUpdate" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "type" "EmergencyServicesUpdateType" NOT NULL,
    "message" TEXT NOT NULL,
    "sourceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmergencyServicesUpdate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EmergencyServicesCommunication" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "type" "EmergencyCommunicationType" NOT NULL,
    "message" TEXT NOT NULL,
    "operatorId" TEXT,
    "duration" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmergencyServicesCommunication_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EmergencyChatMessage" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "type" "EmergencyChatType" NOT NULL DEFAULT 'TEXT',
    "attachments" JSONB,
    "readBy" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmergencyChatMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EmergencyVoiceNote" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "audioUrl" TEXT NOT NULL,
    "duration" INTEGER NOT NULL,
    "transcription" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmergencyVoiceNote_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "EmergencyNotificationConfig" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "alertTypes" JSONB,
    "priorities" JSONB,
    "properties" JSONB,
    "methods" JSONB,
    "schedule" JSONB,
    "escalation" JSONB,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmergencyNotificationConfig_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EmergencyAlert_maintenanceRequestId_key" ON "EmergencyAlert"("maintenanceRequestId");

CREATE INDEX IF NOT EXISTS "EmergencyAlert_rentalId_idx" ON "EmergencyAlert"("rentalId");

CREATE INDEX IF NOT EXISTS "EmergencyAlert_status_idx" ON "EmergencyAlert"("status");

CREATE INDEX IF NOT EXISTS "EmergencyAlert_priority_idx" ON "EmergencyAlert"("priority");

CREATE INDEX IF NOT EXISTS "EmergencyAlert_createdAt_idx" ON "EmergencyAlert"("createdAt");

CREATE INDEX IF NOT EXISTS "EmergencyAlertUpdate_alertId_idx" ON "EmergencyAlertUpdate"("alertId");

CREATE INDEX IF NOT EXISTS "EmergencyContact_rentalId_idx" ON "EmergencyContact"("rentalId");

CREATE INDEX IF NOT EXISTS "EmergencyContact_isActive_idx" ON "EmergencyContact"("isActive");

CREATE INDEX IF NOT EXISTS "EmergencyProtocolStep_protocolId_idx" ON "EmergencyProtocolStep"("protocolId");

CREATE UNIQUE INDEX IF NOT EXISTS "EmergencyProtocolStep_protocolId_order_key" ON "EmergencyProtocolStep"("protocolId", "order");

CREATE INDEX IF NOT EXISTS "EmergencyIncidentReport_rentalId_idx" ON "EmergencyIncidentReport"("rentalId");

CREATE INDEX IF NOT EXISTS "EmergencyIncidentReport_alertId_idx" ON "EmergencyIncidentReport"("alertId");

CREATE INDEX IF NOT EXISTS "EmergencyServicesReport_rentalId_idx" ON "EmergencyServicesReport"("rentalId");

CREATE INDEX IF NOT EXISTS "EmergencyServicesReport_alertId_idx" ON "EmergencyServicesReport"("alertId");

CREATE INDEX IF NOT EXISTS "EmergencyServicesUpdate_reportId_idx" ON "EmergencyServicesUpdate"("reportId");

CREATE INDEX IF NOT EXISTS "EmergencyServicesCommunication_reportId_idx" ON "EmergencyServicesCommunication"("reportId");

CREATE INDEX IF NOT EXISTS "EmergencyChatMessage_alertId_idx" ON "EmergencyChatMessage"("alertId");

CREATE INDEX IF NOT EXISTS "EmergencyChatMessage_createdAt_idx" ON "EmergencyChatMessage"("createdAt");

CREATE INDEX IF NOT EXISTS "EmergencyVoiceNote_alertId_idx" ON "EmergencyVoiceNote"("alertId");

CREATE UNIQUE INDEX IF NOT EXISTS "EmergencyNotificationConfig_userId_key" ON "EmergencyNotificationConfig"("userId");

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'Rental' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyAlert_rentalId_fkey' AND conrelid = '"EmergencyAlert"'::regclass) THEN
    ALTER TABLE "EmergencyAlert" ADD CONSTRAINT "EmergencyAlert_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'MaintenanceRequest' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyAlert_maintenanceRequestId_fkey' AND conrelid = '"EmergencyAlert"'::regclass) THEN
    ALTER TABLE "EmergencyAlert" ADD CONSTRAINT "EmergencyAlert_maintenanceRequestId_fkey" FOREIGN KEY ("maintenanceRequestId") REFERENCES "MaintenanceRequest"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'User' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyAlert_reportedById_fkey' AND conrelid = '"EmergencyAlert"'::regclass) THEN
    ALTER TABLE "EmergencyAlert" ADD CONSTRAINT "EmergencyAlert_reportedById_fkey" FOREIGN KEY ("reportedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'User' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyAlert_assignedToId_fkey' AND conrelid = '"EmergencyAlert"'::regclass) THEN
    ALTER TABLE "EmergencyAlert" ADD CONSTRAINT "EmergencyAlert_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'EmergencyAlert' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyAlertUpdate_alertId_fkey' AND conrelid = '"EmergencyAlertUpdate"'::regclass) THEN
    ALTER TABLE "EmergencyAlertUpdate" ADD CONSTRAINT "EmergencyAlertUpdate_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "EmergencyAlert"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'User' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyAlertUpdate_updatedById_fkey' AND conrelid = '"EmergencyAlertUpdate"'::regclass) THEN
    ALTER TABLE "EmergencyAlertUpdate" ADD CONSTRAINT "EmergencyAlertUpdate_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'Rental' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyContact_rentalId_fkey' AND conrelid = '"EmergencyContact"'::regclass) THEN
    ALTER TABLE "EmergencyContact" ADD CONSTRAINT "EmergencyContact_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'EmergencyProtocol' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyProtocolStep_protocolId_fkey' AND conrelid = '"EmergencyProtocolStep"'::regclass) THEN
    ALTER TABLE "EmergencyProtocolStep" ADD CONSTRAINT "EmergencyProtocolStep_protocolId_fkey" FOREIGN KEY ("protocolId") REFERENCES "EmergencyProtocol"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'User' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyProtocolStep_completedById_fkey' AND conrelid = '"EmergencyProtocolStep"'::regclass) THEN
    ALTER TABLE "EmergencyProtocolStep" ADD CONSTRAINT "EmergencyProtocolStep_completedById_fkey" FOREIGN KEY ("completedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'Rental' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyIncidentReport_rentalId_fkey' AND conrelid = '"EmergencyIncidentReport"'::regclass) THEN
    ALTER TABLE "EmergencyIncidentReport" ADD CONSTRAINT "EmergencyIncidentReport_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'EmergencyAlert' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyIncidentReport_alertId_fkey' AND conrelid = '"EmergencyIncidentReport"'::regclass) THEN
    ALTER TABLE "EmergencyIncidentReport" ADD CONSTRAINT "EmergencyIncidentReport_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "EmergencyAlert"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'User' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyIncidentReport_reportedById_fkey' AND conrelid = '"EmergencyIncidentReport"'::regclass) THEN
    ALTER TABLE "EmergencyIncidentReport" ADD CONSTRAINT "EmergencyIncidentReport_reportedById_fkey" FOREIGN KEY ("reportedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'Rental' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyServicesReport_rentalId_fkey' AND conrelid = '"EmergencyServicesReport"'::regclass) THEN
    ALTER TABLE "EmergencyServicesReport" ADD CONSTRAINT "EmergencyServicesReport_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'EmergencyAlert' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyServicesReport_alertId_fkey' AND conrelid = '"EmergencyServicesReport"'::regclass) THEN
    ALTER TABLE "EmergencyServicesReport" ADD CONSTRAINT "EmergencyServicesReport_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "EmergencyAlert"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'User' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyServicesReport_reportedById_fkey' AND conrelid = '"EmergencyServicesReport"'::regclass) THEN
    ALTER TABLE "EmergencyServicesReport" ADD CONSTRAINT "EmergencyServicesReport_reportedById_fkey" FOREIGN KEY ("reportedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'EmergencyServicesReport' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyServicesUpdate_reportId_fkey' AND conrelid = '"EmergencyServicesUpdate"'::regclass) THEN
    ALTER TABLE "EmergencyServicesUpdate" ADD CONSTRAINT "EmergencyServicesUpdate_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "EmergencyServicesReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'EmergencyServicesReport' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyServicesCommunication_reportId_fkey' AND conrelid = '"EmergencyServicesCommunication"'::regclass) THEN
    ALTER TABLE "EmergencyServicesCommunication" ADD CONSTRAINT "EmergencyServicesCommunication_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "EmergencyServicesReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'EmergencyAlert' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyChatMessage_alertId_fkey' AND conrelid = '"EmergencyChatMessage"'::regclass) THEN
    ALTER TABLE "EmergencyChatMessage" ADD CONSTRAINT "EmergencyChatMessage_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "EmergencyAlert"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'User' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyChatMessage_senderId_fkey' AND conrelid = '"EmergencyChatMessage"'::regclass) THEN
    ALTER TABLE "EmergencyChatMessage" ADD CONSTRAINT "EmergencyChatMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'EmergencyAlert' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyVoiceNote_alertId_fkey' AND conrelid = '"EmergencyVoiceNote"'::regclass) THEN
    ALTER TABLE "EmergencyVoiceNote" ADD CONSTRAINT "EmergencyVoiceNote_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "EmergencyAlert"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'User' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyVoiceNote_senderId_fkey' AND conrelid = '"EmergencyVoiceNote"'::regclass) THEN
    ALTER TABLE "EmergencyVoiceNote" ADD CONSTRAINT "EmergencyVoiceNote_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'User' AND relkind = 'r') AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'EmergencyNotificationConfig_userId_fkey' AND conrelid = '"EmergencyNotificationConfig"'::regclass) THEN
    ALTER TABLE "EmergencyNotificationConfig" ADD CONSTRAINT "EmergencyNotificationConfig_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END
$$;
