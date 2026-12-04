-- Phase 1: add FAIR_HOUSING/FCRA/ADA to ComplianceType; add AI disclosure models
ALTER TYPE "public"."ComplianceType" ADD VALUE 'FAIR_HOUSING';
ALTER TYPE "public"."ComplianceType" ADD VALUE 'FCRA';
ALTER TYPE "public"."ComplianceType" ADD VALUE 'ADA';

CREATE TYPE "public"."AIOutputType" AS ENUM ('TEXT_GENERATION', 'IMAGE_ANALYSIS', 'SENTIMENT_ANALYSIS', 'FEATURED_COMPARISON', 'FORECAST', 'OTHER');

CREATE TYPE "public"."AIProvider" AS ENUM ('OPENAI', 'ANTHROPIC', 'GOOGLE', 'HUGGINGFACE', 'OTHER');

CREATE TABLE "public"."AIDisclosure" (
    "id" text NOT NULL,
    "outputType" "AIOutputType" NOT NULL,
    "provider" "AIProvider" NOT NULL,
    "modelName" text NOT NULL,
    "modelVersion" text,
    "promptHash" text,
    "inputSummary" text,
    "outputId" text,
    "outputEntityType" text NOT NULL,
    "shownToUserId" text,
    "disclosureShown" boolean NOT NULL DEFAULT false,
    "disclosureShownAt" timestamp(3),
    "acknowledgmentRequired" boolean NOT NULL DEFAULT true,
    "acknowledgedAt" timestamp(3),
    "acknowledgedById" text,
    "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AIDisclosure_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public"."AIInteractionLog" (
    "id" text NOT NULL,
    "disclosureId" text,
    "userId" text,
    "toolName" text NOT NULL,
    "provider" text,
    "modelName" text,
    "inputTokens" integer,
    "outputTokens" integer,
    "latencyMs" integer,
    "wasFallback" boolean NOT NULL DEFAULT false,
    "disclosureShown" boolean NOT NULL DEFAULT false,
    "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AIInteractionLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "AIDisclosure_outputType_idx" ON "public"."AIDisclosure"("outputType");
CREATE INDEX "AIDisclosure_provider_idx" ON "public"."AIDisclosure"("provider");
CREATE INDEX "AIDisclosure_shownToUserId_idx" ON "public"."AIDisclosure"("shownToUserId");
CREATE INDEX "AIDisclosure_acknowledgedById_idx" ON "public"."AIDisclosure"("acknowledgedById");
CREATE INDEX "AIDisclosure_createdAt_idx" ON "public"."AIDisclosure"("createdAt");
CREATE INDEX "AIDisclosure_acknowledgmentRequired_idx" ON "public"."AIDisclosure"("acknowledgmentRequired");
CREATE INDEX "AIInteractionLog_disclosureId_idx" ON "public"."AIInteractionLog"("disclosureId");
CREATE INDEX "AIInteractionLog_userId_idx" on "public"."AIInteractionLog"("userId");
CREATE INDEX "AIInteractionLog_toolName_idx" ON "public"."AIInteractionLog"("toolName");
CREATE INDEX "AIInteractionLog_createdAt_idx" ON "public"."AIInteractionLog"("createdAt");

ALTER TABLE "public"."AIDisclosure" ADD CONSTRAINT "AIDisclosure_shownToUserId_fkey" FOREIGN KEY ("shownToUserId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public"."AIDisclosure" ADD CONSTRAINT "AIDisclosure_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public"."AIInteractionLog" ADD CONSTRAINT "AIInteractionLog_disclosureId_fkey" FOREIGN KEY ("disclosureId") REFERENCES "public"."AIDisclosure"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "public"."AIInteractionLog" ADD CONSTRAINT "AIInteractionLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
