-- CreateEnum
CREATE TYPE "VisitorStatus" AS ENUM ('PENDING', 'APPROVED', 'DENIED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('IN_TRANSIT', 'DELIVERED', 'PICKED_UP', 'RETURNED', 'LOST');

-- CreateEnum
CREATE TYPE "ComplianceRegion" AS ENUM ('GDPR', 'CCPA', 'SOX', 'HIPAA', 'PCI_DSS', 'OTHER');

-- CreateEnum
CREATE TYPE "ComplianceType" AS ENUM ('GDPR', 'CCPA', 'SOX', 'HIPAA', 'PCI_DSS', 'GENERAL');

-- CreateEnum
CREATE TYPE "AuditSeverity" AS ENUM ('INFO', 'WARNING', 'ERROR', 'CRITICAL');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('GENERATED', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "IncidentSeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "IncidentStatus" AS ENUM ('OPEN', 'INVESTIGATING', 'RESOLVED', 'CLOSED', 'FALSE_POSITIVE');

-- CreateEnum
CREATE TYPE "DeviceType" AS ENUM ('SMART_LOCK', 'SMART_THERMOSTAT', 'SMART_LIGHT', 'SECURITY_CAMERA', 'MOTION_SENSOR', 'DOOR_SENSOR', 'WINDOW_SENSOR', 'SMOKE_DETECTOR', 'CARBON_MONOXIDE_DETECTOR', 'WATER_LEAK_SENSOR', 'HVAC_CONTROLLER', 'ENERGY_METER', 'ACCESS_CONTROL', 'ENVIRONMENTAL_SENSOR', 'OTHER');

-- CreateEnum
CREATE TYPE "ProtocolType" AS ENUM ('MQTT', 'ZIGBEE', 'ZWAVE', 'WIFI', 'BLUETOOTH_LE', 'THREAD', 'MATTER', 'OTHER');

-- CreateEnum
CREATE TYPE "SensorType" AS ENUM ('TEMPERATURE', 'HUMIDITY', 'MOTION', 'DOOR_WINDOW', 'SMOKE', 'CARBON_MONOXIDE', 'WATER_LEAK', 'ENERGY_CONSUMPTION', 'VOLTAGE', 'CURRENT', 'POWER', 'AIR_QUALITY', 'NOISE_LEVEL', 'LIGHT_LEVEL', 'OCCUPANCY', 'PRESSURE', 'VIBRATION', 'OTHER');

-- CreateEnum
CREATE TYPE "AlertSeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "AlertType" AS ENUM ('THRESHOLD_EXCEEDED', 'DEVICE_OFFLINE', 'BATTERY_LOW', 'MALFUNCTION', 'SECURITY_BREACH', 'MAINTENANCE_REQUIRED', 'PREDICTIVE_FAILURE', 'OTHER');

-- CreateEnum
CREATE TYPE "AlertGroupType" AS ENUM ('MAINTENANCE', 'CHURN', 'MARKET');

-- CreateEnum
CREATE TYPE "AlertPriority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "RequestType" AS ENUM ('MAINTENANCE_REQUEST', 'LEASE_APPLICATION', 'PAYMENT_APPROVAL', 'CONTRACT_RENEWAL', 'PROPERTY_CHANGES', 'VENDOR_PAYMENT', 'TENANT_SCREENING', 'OTHER');

-- CreateEnum
CREATE TYPE "StepType" AS ENUM ('APPROVAL', 'AUTO_APPROVE', 'NOTIFICATION', 'REVIEW', 'ESCALATION');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'ESCALATED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ApprovalActionType" AS ENUM ('APPROVE', 'REJECT', 'ESCALATE', 'DELEGATE', 'COMMENT');

-- CreateEnum
CREATE TYPE "InstanceStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED', 'PAUSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ExecutionStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "IntegrationType" AS ENUM ('WEBHOOK', 'API', 'EMAIL', 'SMS', 'DATABASE', 'FILE_SYSTEM', 'EXTERNAL_API', 'OTHER');

-- CreateEnum
CREATE TYPE "CampaignType" AS ENUM ('GOOGLE_ADS', 'FACEBOOK', 'INSTAGRAM', 'ZILLOW', 'APARTMENTS_COM', 'EMAIL', 'OTHER');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PromotionType" AS ENUM ('DISCOUNT', 'FREE_MONTH', 'REDUCED_DEPOSIT', 'REFERRAL', 'EARLY_BIRD', 'OTHER');

-- CreateEnum
CREATE TYPE "PromotionStatus" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE', 'EXPIRED');

-- CreateEnum
CREATE TYPE "DiscountType" AS ENUM ('PERCENTAGE', 'FIXED_AMOUNT');

-- CreateEnum
CREATE TYPE "SyndicationStatus" AS ENUM ('CONNECTED', 'DISCONNECTED', 'ERROR', 'SYNCING');

-- DropIndex
DROP INDEX "Message_isEarlyWarning_sentAt_idx";

-- DropIndex
DROP INDEX "Message_sentAt_sentiment_idx";

-- DropIndex
DROP INDEX "Message_sentimentScore_idx";

-- DropIndex
DROP INDEX "Message_sentiment_category_idx";

-- AlterTable
ALTER TABLE "AuditEntry" ADD COLUMN     "complianceType" "ComplianceType",
ADD COLUMN     "ipAddress" TEXT,
ADD COLUMN     "sessionId" TEXT,
ADD COLUMN     "severity" "AuditSeverity" NOT NULL DEFAULT 'INFO',
ADD COLUMN     "userAgent" TEXT;

-- AlterTable
ALTER TABLE "TenantRating" ADD COLUMN     "attachments" TEXT[],
ADD COLUMN     "categories" JSONB,
ADD COLUMN     "overallRating" DECIMAL(65,30),
ADD COLUMN     "tags" TEXT[];

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "accountDeletionRequested" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "accountDeletionRequestedAt" TIMESTAMP(3),
ADD COLUMN     "biometricCredentialId" TEXT,
ADD COLUMN     "biometricEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "biometricPublicKey" TEXT,
ADD COLUMN     "complianceRegion" "ComplianceRegion" DEFAULT 'GDPR',
ADD COLUMN     "dataRetentionPeriod" INTEGER DEFAULT 2555,
ADD COLUMN     "lastActivity" TIMESTAMP(3),
ADD COLUMN     "passwordHistory" JSONB,
ADD COLUMN     "passwordLastChanged" TIMESTAMP(3),
ADD COLUMN     "securitySettings" JSONB,
ADD COLUMN     "sessionTimeout" INTEGER DEFAULT 3600000,
ADD COLUMN     "ssoEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ssoProvider" TEXT,
ADD COLUMN     "ssoProviderId" TEXT;

-- CreateTable
CREATE TABLE "AlertGroup" (
    "id" TEXT NOT NULL,
    "groupType" "AlertGroupType" NOT NULL,
    "priority" "AlertPriority" NOT NULL,
    "propertyId" TEXT NOT NULL,
    "alertCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AlertGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserTemplate" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "templateName" TEXT NOT NULL,
    "layout" JSONB NOT NULL,
    "role" TEXT NOT NULL,
    "isShared" BOOLEAN NOT NULL DEFAULT false,
    "sharedWith" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Visitor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "phone" TEXT,
    "visitDate" TIMESTAMP(3) NOT NULL,
    "visitTime" TEXT,
    "purpose" TEXT NOT NULL,
    "status" "VisitorStatus" NOT NULL DEFAULT 'PENDING',
    "accessCode" TEXT,
    "qrCode" TEXT,
    "notes" TEXT,
    "photoUrl" TEXT,
    "requestedById" TEXT NOT NULL,
    "rentalId" TEXT NOT NULL,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "deniedAt" TIMESTAMP(3),
    "deniedReason" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Visitor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Delivery" (
    "id" TEXT NOT NULL,
    "trackingNumber" TEXT NOT NULL,
    "carrier" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "status" "DeliveryStatus" NOT NULL DEFAULT 'IN_TRANSIT',
    "deliveryDate" TIMESTAMP(3),
    "pickupCode" TEXT,
    "qrCode" TEXT,
    "location" TEXT,
    "recipientName" TEXT,
    "recipientPhone" TEXT,
    "notes" TEXT,
    "photoUrl" TEXT,
    "rentalId" TEXT NOT NULL,
    "notifiedAt" TIMESTAMP(3),
    "pickedUpAt" TIMESTAMP(3),
    "pickedUpById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Delivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VisitorAccessLog" (
    "id" TEXT NOT NULL,
    "visitorId" TEXT NOT NULL,
    "accessTime" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accessType" TEXT NOT NULL,
    "location" TEXT,
    "verifiedBy" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VisitorAccessLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryAccessLog" (
    "id" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "accessTime" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "accessType" TEXT NOT NULL,
    "location" TEXT,
    "verifiedBy" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryAccessLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecuritySettings" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "passwordMinLength" INTEGER NOT NULL DEFAULT 8,
    "passwordRequireUpper" BOOLEAN NOT NULL DEFAULT true,
    "passwordRequireLower" BOOLEAN NOT NULL DEFAULT true,
    "passwordRequireNumber" BOOLEAN NOT NULL DEFAULT true,
    "passwordRequireSpecial" BOOLEAN NOT NULL DEFAULT true,
    "sessionTimeout" INTEGER NOT NULL DEFAULT 3600000,
    "maxLoginAttempts" INTEGER NOT NULL DEFAULT 5,
    "lockoutDuration" INTEGER NOT NULL DEFAULT 900000,
    "requireMFA" BOOLEAN NOT NULL DEFAULT false,
    "allowBiometric" BOOLEAN NOT NULL DEFAULT true,
    "allowSSO" BOOLEAN NOT NULL DEFAULT true,
    "ipWhitelist" TEXT[],
    "geoBlocking" BOOLEAN NOT NULL DEFAULT false,
    "allowedCountries" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SecuritySettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BiometricAuth" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "deviceType" TEXT NOT NULL,
    "deviceModel" TEXT,
    "lastUsed" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isActive" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "BiometricAuth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SSOConfig" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerId" TEXT,
    "clientId" TEXT NOT NULL,
    "clientSecret" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "scopes" TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "metadataUrl" TEXT,
    "certificate" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SSOConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComplianceReport" (
    "id" TEXT NOT NULL,
    "type" "ComplianceType" NOT NULL,
    "reportData" JSONB NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "generatedById" TEXT NOT NULL,
    "validUntil" TIMESTAMP(3),
    "status" "ReportStatus" NOT NULL DEFAULT 'GENERATED',
    "fileUrl" TEXT,
    "checksum" TEXT,

    CONSTRAINT "ComplianceReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SecurityIncident" (
    "id" TEXT NOT NULL,
    "type" "IncidentType" NOT NULL,
    "severity" "IncidentSeverity" NOT NULL,
    "description" TEXT NOT NULL,
    "detectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "status" "IncidentStatus" NOT NULL DEFAULT 'OPEN',
    "userId" TEXT,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "details" JSONB,
    "resolution" TEXT,
    "resolvedById" TEXT,

    CONSTRAINT "SecurityIncident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DataRetentionPolicy" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "dataType" TEXT NOT NULL,
    "retentionPeriod" INTEGER NOT NULL,
    "autoDelete" BOOLEAN NOT NULL DEFAULT true,
    "complianceType" "ComplianceType",
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DataRetentionPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionToken" TEXT NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "deviceInfo" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lastActivity" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IoTDevice" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "DeviceType" NOT NULL,
    "protocol" "ProtocolType" NOT NULL,
    "deviceId" TEXT NOT NULL,
    "macAddress" TEXT,
    "ipAddress" TEXT,
    "firmwareVersion" TEXT,
    "lastSeen" TIMESTAMP(3),
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "batteryLevel" DOUBLE PRECISION,
    "signalStrength" INTEGER,
    "propertyId" TEXT NOT NULL,
    "unitId" TEXT,
    "groupId" TEXT,
    "capabilities" JSONB NOT NULL,
    "metadata" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IoTDevice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "propertyId" TEXT NOT NULL,

    CONSTRAINT "DeviceGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceEvent" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventData" JSONB NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "severity" "AlertSeverity" NOT NULL DEFAULT 'LOW',

    CONSTRAINT "DeviceEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IoTSensor" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "sensorType" "SensorType" NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "minValue" DOUBLE PRECISION,
    "maxValue" DOUBLE PRECISION,
    "precision" INTEGER NOT NULL DEFAULT 2,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "metadata" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IoTSensor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SensorReading" (
    "id" TEXT NOT NULL,
    "sensorId" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "quality" INTEGER NOT NULL DEFAULT 100,

    CONSTRAINT "SensorReading_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SensorAlert" (
    "id" TEXT NOT NULL,
    "sensorId" TEXT NOT NULL,
    "alertType" "AlertType" NOT NULL,
    "severity" "AlertSeverity" NOT NULL,
    "message" TEXT NOT NULL,
    "threshold" DOUBLE PRECISION,
    "value" DOUBLE PRECISION NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledged" BOOLEAN NOT NULL DEFAULT false,
    "acknowledgedBy" TEXT,
    "acknowledgedAt" TIMESTAMP(3),
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "SensorAlert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnalyticsRule" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "sensorType" "SensorType",
    "condition" JSONB NOT NULL,
    "threshold" DOUBLE PRECISION,
    "timeWindow" INTEGER,
    "severity" "AlertSeverity" NOT NULL DEFAULT 'MEDIUM',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "propertyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AnalyticsRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalWorkflow" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "requestType" "RequestType" NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "autoApprovalRules" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApprovalWorkflow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalStep" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "stepNumber" INTEGER NOT NULL,
    "stepType" "StepType" NOT NULL,
    "approverRole" TEXT,
    "approverUserId" TEXT,
    "conditions" JSONB,
    "timeoutHours" INTEGER NOT NULL DEFAULT 24,
    "escalationRole" TEXT,
    "isParallel" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ApprovalStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalInstance" (
    "id" TEXT NOT NULL,
    "workflowId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "requestType" "RequestType" NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "currentStep" INTEGER NOT NULL DEFAULT 1,
    "initiatedBy" TEXT NOT NULL,
    "initiatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "metadata" JSONB NOT NULL,

    CONSTRAINT "ApprovalInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalAction" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "stepNumber" INTEGER NOT NULL,
    "approverId" TEXT NOT NULL,
    "action" "ApprovalActionType" NOT NULL,
    "comments" TEXT,
    "approvedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,

    CONSTRAINT "ApprovalAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowDefinition" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT '1.0',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isTemplate" BOOLEAN NOT NULL DEFAULT false,
    "definition" JSONB NOT NULL,
    "metadata" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowStep" (
    "id" TEXT NOT NULL,
    "definitionId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "position" JSONB NOT NULL,
    "connections" JSONB NOT NULL,

    CONSTRAINT "WorkflowStep_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowInstance" (
    "id" TEXT NOT NULL,
    "definitionId" TEXT NOT NULL,
    "status" "InstanceStatus" NOT NULL DEFAULT 'RUNNING',
    "currentStep" TEXT,
    "variables" JSONB NOT NULL,
    "context" JSONB NOT NULL,
    "initiatedBy" TEXT NOT NULL,
    "initiatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "duration" INTEGER,

    CONSTRAINT "WorkflowInstance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowExecution" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "stepId" TEXT NOT NULL,
    "status" "ExecutionStatus" NOT NULL,
    "input" JSONB,
    "output" JSONB,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "WorkflowExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowEvent" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventData" JSONB NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowIntegration" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "IntegrationType" NOT NULL,
    "config" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowIntegration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketingCampaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "CampaignType" NOT NULL,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "budget" DOUBLE PRECISION NOT NULL,
    "spent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "leads" INTEGER NOT NULL DEFAULT 0,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "description" TEXT,
    "targetAudience" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketingCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Promotion" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "PromotionType" NOT NULL,
    "status" "PromotionStatus" NOT NULL DEFAULT 'DRAFT',
    "code" TEXT NOT NULL,
    "discountType" "DiscountType" NOT NULL,
    "discountValue" DOUBLE PRECISION NOT NULL,
    "description" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "usageLimit" INTEGER,
    "usageCount" INTEGER NOT NULL DEFAULT 0,
    "terms" TEXT,
    "applicableProperties" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Promotion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyndicationPlatform" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" "SyndicationStatus" NOT NULL DEFAULT 'DISCONNECTED',
    "lastSync" TIMESTAMP(3),
    "totalListings" INTEGER NOT NULL DEFAULT 0,
    "activeListings" INTEGER NOT NULL DEFAULT 0,
    "monthlyFee" DOUBLE PRECISION,
    "apiKey" TEXT,
    "apiSecret" TEXT,
    "config" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SyndicationPlatform_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SyncActivity" (
    "id" TEXT NOT NULL,
    "platformId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "details" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SyncActivity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebsiteTraffic" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "visitors" INTEGER NOT NULL DEFAULT 0,
    "pageViews" INTEGER NOT NULL DEFAULT 0,
    "bounceRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebsiteTraffic_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadSource" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "leads" INTEGER NOT NULL DEFAULT 0,
    "cost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "conversion" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadSource_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AlertGroup_propertyId_idx" ON "AlertGroup"("propertyId");

-- CreateIndex
CREATE UNIQUE INDEX "AlertGroup_groupType_priority_propertyId_key" ON "AlertGroup"("groupType", "priority", "propertyId");

-- CreateIndex
CREATE INDEX "UserTemplate_role_idx" ON "UserTemplate"("role");

-- CreateIndex
CREATE INDEX "UserTemplate_isShared_idx" ON "UserTemplate"("isShared");

-- CreateIndex
CREATE UNIQUE INDEX "UserTemplate_userId_templateName_key" ON "UserTemplate"("userId", "templateName");

-- CreateIndex
CREATE UNIQUE INDEX "Visitor_accessCode_key" ON "Visitor"("accessCode");

-- CreateIndex
CREATE INDEX "Visitor_rentalId_idx" ON "Visitor"("rentalId");

-- CreateIndex
CREATE INDEX "Visitor_requestedById_idx" ON "Visitor"("requestedById");

-- CreateIndex
CREATE INDEX "Visitor_status_idx" ON "Visitor"("status");

-- CreateIndex
CREATE INDEX "Visitor_visitDate_idx" ON "Visitor"("visitDate");

-- CreateIndex
CREATE INDEX "Visitor_accessCode_idx" ON "Visitor"("accessCode");

-- CreateIndex
CREATE UNIQUE INDEX "Delivery_trackingNumber_key" ON "Delivery"("trackingNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Delivery_pickupCode_key" ON "Delivery"("pickupCode");

-- CreateIndex
CREATE INDEX "Delivery_rentalId_idx" ON "Delivery"("rentalId");

-- CreateIndex
CREATE INDEX "Delivery_status_idx" ON "Delivery"("status");

-- CreateIndex
CREATE INDEX "Delivery_trackingNumber_idx" ON "Delivery"("trackingNumber");

-- CreateIndex
CREATE INDEX "Delivery_pickupCode_idx" ON "Delivery"("pickupCode");

-- CreateIndex
CREATE INDEX "VisitorAccessLog_visitorId_idx" ON "VisitorAccessLog"("visitorId");

-- CreateIndex
CREATE INDEX "VisitorAccessLog_accessTime_idx" ON "VisitorAccessLog"("accessTime");

-- CreateIndex
CREATE INDEX "DeliveryAccessLog_deliveryId_idx" ON "DeliveryAccessLog"("deliveryId");

-- CreateIndex
CREATE INDEX "DeliveryAccessLog_accessTime_idx" ON "DeliveryAccessLog"("accessTime");

-- CreateIndex
CREATE UNIQUE INDEX "SecuritySettings_userId_key" ON "SecuritySettings"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BiometricAuth_credentialId_key" ON "BiometricAuth"("credentialId");

-- CreateIndex
CREATE INDEX "BiometricAuth_userId_idx" ON "BiometricAuth"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BiometricAuth_userId_credentialId_key" ON "BiometricAuth"("userId", "credentialId");

-- CreateIndex
CREATE UNIQUE INDEX "SSOConfig_provider_providerId_key" ON "SSOConfig"("provider", "providerId");

-- CreateIndex
CREATE INDEX "ComplianceReport_type_idx" ON "ComplianceReport"("type");

-- CreateIndex
CREATE INDEX "ComplianceReport_generatedAt_idx" ON "ComplianceReport"("generatedAt");

-- CreateIndex
CREATE INDEX "ComplianceReport_status_idx" ON "ComplianceReport"("status");

-- CreateIndex
CREATE INDEX "SecurityIncident_type_idx" ON "SecurityIncident"("type");

-- CreateIndex
CREATE INDEX "SecurityIncident_severity_idx" ON "SecurityIncident"("severity");

-- CreateIndex
CREATE INDEX "SecurityIncident_status_idx" ON "SecurityIncident"("status");

-- CreateIndex
CREATE INDEX "SecurityIncident_detectedAt_idx" ON "SecurityIncident"("detectedAt");

-- CreateIndex
CREATE INDEX "DataRetentionPolicy_dataType_idx" ON "DataRetentionPolicy"("dataType");

-- CreateIndex
CREATE INDEX "DataRetentionPolicy_complianceType_idx" ON "DataRetentionPolicy"("complianceType");

-- CreateIndex
CREATE UNIQUE INDEX "Session_sessionToken_key" ON "Session"("sessionToken");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Session_sessionToken_idx" ON "Session"("sessionToken");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "IoTDevice_deviceId_key" ON "IoTDevice"("deviceId");

-- CreateIndex
CREATE INDEX "IoTDevice_propertyId_idx" ON "IoTDevice"("propertyId");

-- CreateIndex
CREATE INDEX "IoTDevice_unitId_idx" ON "IoTDevice"("unitId");

-- CreateIndex
CREATE INDEX "IoTDevice_deviceId_idx" ON "IoTDevice"("deviceId");

-- CreateIndex
CREATE INDEX "IoTDevice_isOnline_idx" ON "IoTDevice"("isOnline");

-- CreateIndex
CREATE INDEX "IoTDevice_type_idx" ON "IoTDevice"("type");

-- CreateIndex
CREATE INDEX "IoTDevice_protocol_idx" ON "IoTDevice"("protocol");

-- CreateIndex
CREATE INDEX "DeviceGroup_propertyId_idx" ON "DeviceGroup"("propertyId");

-- CreateIndex
CREATE INDEX "DeviceEvent_deviceId_idx" ON "DeviceEvent"("deviceId");

-- CreateIndex
CREATE INDEX "DeviceEvent_eventType_idx" ON "DeviceEvent"("eventType");

-- CreateIndex
CREATE INDEX "DeviceEvent_timestamp_idx" ON "DeviceEvent"("timestamp");

-- CreateIndex
CREATE INDEX "DeviceEvent_severity_idx" ON "DeviceEvent"("severity");

-- CreateIndex
CREATE INDEX "IoTSensor_deviceId_idx" ON "IoTSensor"("deviceId");

-- CreateIndex
CREATE INDEX "IoTSensor_sensorType_idx" ON "IoTSensor"("sensorType");

-- CreateIndex
CREATE INDEX "IoTSensor_isActive_idx" ON "IoTSensor"("isActive");

-- CreateIndex
CREATE INDEX "SensorReading_sensorId_idx" ON "SensorReading"("sensorId");

-- CreateIndex
CREATE INDEX "SensorReading_timestamp_idx" ON "SensorReading"("timestamp");

-- CreateIndex
CREATE INDEX "SensorAlert_sensorId_idx" ON "SensorAlert"("sensorId");

-- CreateIndex
CREATE INDEX "SensorAlert_alertType_idx" ON "SensorAlert"("alertType");

-- CreateIndex
CREATE INDEX "SensorAlert_severity_idx" ON "SensorAlert"("severity");

-- CreateIndex
CREATE INDEX "SensorAlert_timestamp_idx" ON "SensorAlert"("timestamp");

-- CreateIndex
CREATE INDEX "SensorAlert_acknowledged_idx" ON "SensorAlert"("acknowledged");

-- CreateIndex
CREATE INDEX "SensorAlert_resolved_idx" ON "SensorAlert"("resolved");

-- CreateIndex
CREATE INDEX "AnalyticsRule_propertyId_idx" ON "AnalyticsRule"("propertyId");

-- CreateIndex
CREATE INDEX "AnalyticsRule_sensorType_idx" ON "AnalyticsRule"("sensorType");

-- CreateIndex
CREATE INDEX "AnalyticsRule_isActive_idx" ON "AnalyticsRule"("isActive");

-- CreateIndex
CREATE INDEX "AnalyticsRule_severity_idx" ON "AnalyticsRule"("severity");

-- CreateIndex
CREATE INDEX "ApprovalWorkflow_requestType_idx" ON "ApprovalWorkflow"("requestType");

-- CreateIndex
CREATE INDEX "ApprovalWorkflow_isActive_idx" ON "ApprovalWorkflow"("isActive");

-- CreateIndex
CREATE INDEX "ApprovalStep_workflowId_idx" ON "ApprovalStep"("workflowId");

-- CreateIndex
CREATE INDEX "ApprovalStep_stepNumber_idx" ON "ApprovalStep"("stepNumber");

-- CreateIndex
CREATE INDEX "ApprovalInstance_workflowId_idx" ON "ApprovalInstance"("workflowId");

-- CreateIndex
CREATE INDEX "ApprovalInstance_requestId_idx" ON "ApprovalInstance"("requestId");

-- CreateIndex
CREATE INDEX "ApprovalInstance_status_idx" ON "ApprovalInstance"("status");

-- CreateIndex
CREATE INDEX "ApprovalInstance_initiatedBy_idx" ON "ApprovalInstance"("initiatedBy");

-- CreateIndex
CREATE INDEX "ApprovalAction_instanceId_idx" ON "ApprovalAction"("instanceId");

-- CreateIndex
CREATE INDEX "ApprovalAction_approverId_idx" ON "ApprovalAction"("approverId");

-- CreateIndex
CREATE INDEX "ApprovalAction_approvedAt_idx" ON "ApprovalAction"("approvedAt");

-- CreateIndex
CREATE INDEX "WorkflowDefinition_category_idx" ON "WorkflowDefinition"("category");

-- CreateIndex
CREATE INDEX "WorkflowDefinition_isActive_idx" ON "WorkflowDefinition"("isActive");

-- CreateIndex
CREATE INDEX "WorkflowDefinition_isTemplate_idx" ON "WorkflowDefinition"("isTemplate");

-- CreateIndex
CREATE INDEX "WorkflowDefinition_createdBy_idx" ON "WorkflowDefinition"("createdBy");

-- CreateIndex
CREATE INDEX "WorkflowStep_definitionId_idx" ON "WorkflowStep"("definitionId");

-- CreateIndex
CREATE INDEX "WorkflowStep_stepId_idx" ON "WorkflowStep"("stepId");

-- CreateIndex
CREATE INDEX "WorkflowInstance_definitionId_idx" ON "WorkflowInstance"("definitionId");

-- CreateIndex
CREATE INDEX "WorkflowInstance_status_idx" ON "WorkflowInstance"("status");

-- CreateIndex
CREATE INDEX "WorkflowInstance_initiatedBy_idx" ON "WorkflowInstance"("initiatedBy");

-- CreateIndex
CREATE INDEX "WorkflowInstance_initiatedAt_idx" ON "WorkflowInstance"("initiatedAt");

-- CreateIndex
CREATE INDEX "WorkflowExecution_instanceId_idx" ON "WorkflowExecution"("instanceId");

-- CreateIndex
CREATE INDEX "WorkflowExecution_stepId_idx" ON "WorkflowExecution"("stepId");

-- CreateIndex
CREATE INDEX "WorkflowExecution_status_idx" ON "WorkflowExecution"("status");

-- CreateIndex
CREATE INDEX "WorkflowEvent_instanceId_idx" ON "WorkflowEvent"("instanceId");

-- CreateIndex
CREATE INDEX "WorkflowEvent_eventType_idx" ON "WorkflowEvent"("eventType");

-- CreateIndex
CREATE INDEX "WorkflowEvent_timestamp_idx" ON "WorkflowEvent"("timestamp");

-- CreateIndex
CREATE INDEX "WorkflowIntegration_type_idx" ON "WorkflowIntegration"("type");

-- CreateIndex
CREATE INDEX "WorkflowIntegration_isActive_idx" ON "WorkflowIntegration"("isActive");

-- CreateIndex
CREATE INDEX "MarketingCampaign_status_idx" ON "MarketingCampaign"("status");

-- CreateIndex
CREATE INDEX "MarketingCampaign_type_idx" ON "MarketingCampaign"("type");

-- CreateIndex
CREATE INDEX "MarketingCampaign_startDate_idx" ON "MarketingCampaign"("startDate");

-- CreateIndex
CREATE INDEX "MarketingCampaign_endDate_idx" ON "MarketingCampaign"("endDate");

-- CreateIndex
CREATE UNIQUE INDEX "Promotion_code_key" ON "Promotion"("code");

-- CreateIndex
CREATE INDEX "Promotion_status_idx" ON "Promotion"("status");

-- CreateIndex
CREATE INDEX "Promotion_code_idx" ON "Promotion"("code");

-- CreateIndex
CREATE INDEX "Promotion_startDate_idx" ON "Promotion"("startDate");

-- CreateIndex
CREATE INDEX "Promotion_endDate_idx" ON "Promotion"("endDate");

-- CreateIndex
CREATE UNIQUE INDEX "SyndicationPlatform_name_key" ON "SyndicationPlatform"("name");

-- CreateIndex
CREATE INDEX "SyndicationPlatform_status_idx" ON "SyndicationPlatform"("status");

-- CreateIndex
CREATE INDEX "SyndicationPlatform_enabled_idx" ON "SyndicationPlatform"("enabled");

-- CreateIndex
CREATE INDEX "SyncActivity_platformId_idx" ON "SyncActivity"("platformId");

-- CreateIndex
CREATE INDEX "SyncActivity_timestamp_idx" ON "SyncActivity"("timestamp");

-- CreateIndex
CREATE INDEX "SyncActivity_status_idx" ON "SyncActivity"("status");

-- CreateIndex
CREATE UNIQUE INDEX "WebsiteTraffic_date_key" ON "WebsiteTraffic"("date");

-- CreateIndex
CREATE INDEX "WebsiteTraffic_date_idx" ON "WebsiteTraffic"("date");

-- CreateIndex
CREATE UNIQUE INDEX "LeadSource_source_key" ON "LeadSource"("source");

-- CreateIndex
CREATE INDEX "LeadSource_source_idx" ON "LeadSource"("source");

-- CreateIndex
CREATE INDEX "AuditEntry_timestamp_idx" ON "AuditEntry"("timestamp");

-- CreateIndex
CREATE INDEX "AuditEntry_complianceType_idx" ON "AuditEntry"("complianceType");

-- CreateIndex
CREATE INDEX "AuditEntry_severity_idx" ON "AuditEntry"("severity");

-- CreateIndex
CREATE INDEX "TenantRating_overallRating_idx" ON "TenantRating"("overallRating");

-- AddForeignKey
ALTER TABLE "AlertGroup" ADD CONSTRAINT "AlertGroup_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Rental"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserTemplate" ADD CONSTRAINT "UserTemplate_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Visitor" ADD CONSTRAINT "Visitor_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Visitor" ADD CONSTRAINT "Visitor_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Visitor" ADD CONSTRAINT "Visitor_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "Rental"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Delivery" ADD CONSTRAINT "Delivery_pickedUpById_fkey" FOREIGN KEY ("pickedUpById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VisitorAccessLog" ADD CONSTRAINT "VisitorAccessLog_visitorId_fkey" FOREIGN KEY ("visitorId") REFERENCES "Visitor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryAccessLog" ADD CONSTRAINT "DeliveryAccessLog_deliveryId_fkey" FOREIGN KEY ("deliveryId") REFERENCES "Delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecuritySettings" ADD CONSTRAINT "SecuritySettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BiometricAuth" ADD CONSTRAINT "BiometricAuth_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComplianceReport" ADD CONSTRAINT "ComplianceReport_generatedById_fkey" FOREIGN KEY ("generatedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityIncident" ADD CONSTRAINT "SecurityIncident_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecurityIncident" ADD CONSTRAINT "SecurityIncident_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IoTDevice" ADD CONSTRAINT "IoTDevice_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Rental"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IoTDevice" ADD CONSTRAINT "IoTDevice_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "DeviceGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceGroup" ADD CONSTRAINT "DeviceGroup_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Rental"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceEvent" ADD CONSTRAINT "DeviceEvent_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "IoTDevice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IoTSensor" ADD CONSTRAINT "IoTSensor_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "IoTDevice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SensorReading" ADD CONSTRAINT "SensorReading_sensorId_fkey" FOREIGN KEY ("sensorId") REFERENCES "IoTSensor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SensorAlert" ADD CONSTRAINT "SensorAlert_sensorId_fkey" FOREIGN KEY ("sensorId") REFERENCES "IoTSensor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnalyticsRule" ADD CONSTRAINT "AnalyticsRule_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Rental"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalStep" ADD CONSTRAINT "ApprovalStep_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "ApprovalWorkflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalInstance" ADD CONSTRAINT "ApprovalInstance_workflowId_fkey" FOREIGN KEY ("workflowId") REFERENCES "ApprovalWorkflow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalAction" ADD CONSTRAINT "ApprovalAction_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "ApprovalInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowStep" ADD CONSTRAINT "WorkflowStep_definitionId_fkey" FOREIGN KEY ("definitionId") REFERENCES "WorkflowDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowInstance" ADD CONSTRAINT "WorkflowInstance_definitionId_fkey" FOREIGN KEY ("definitionId") REFERENCES "WorkflowDefinition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowExecution" ADD CONSTRAINT "WorkflowExecution_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "WorkflowInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkflowEvent" ADD CONSTRAINT "WorkflowEvent_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "WorkflowInstance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SyncActivity" ADD CONSTRAINT "SyncActivity_platformId_fkey" FOREIGN KEY ("platformId") REFERENCES "SyndicationPlatform"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

