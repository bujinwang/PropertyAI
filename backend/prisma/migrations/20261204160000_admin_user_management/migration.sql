-- CreateEnum
CREATE TYPE "InvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "description" TEXT,
ADD COLUMN     "level" INTEGER NOT NULL DEFAULT 3;

-- CreateTable
CREATE TABLE "UserInvitation" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "roleId" TEXT,
    "invitedById" TEXT NOT NULL,
    "status" "InvitationStatus" NOT NULL DEFAULT 'PENDING',
    "message" TEXT,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UserInvitation_token_key" ON "UserInvitation"("token");

-- CreateIndex
CREATE INDEX "UserInvitation_email_idx" ON "UserInvitation"("email");

-- CreateIndex
CREATE INDEX "UserInvitation_status_idx" ON "UserInvitation"("status");

-- CreateIndex
CREATE INDEX "UserInvitation_invitedById_idx" ON "UserInvitation"("invitedById");

-- AddForeignKey
ALTER TABLE "UserInvitation" ADD CONSTRAINT "UserInvitation_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserInvitation" ADD CONSTRAINT "UserInvitation_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Align seeded permission names with the <resource>:<action> convention the
-- admin UI (permission matrix, role form) expects. The original seed used
-- <action>:<resource>, which made every permission render as its own resource.
UPDATE "Permission" SET "name" = CASE "name"
  WHEN 'create:user' THEN 'users:create'
  WHEN 'read:user' THEN 'users:read'
  WHEN 'update:user' THEN 'users:update'
  WHEN 'delete:user' THEN 'users:delete'
  WHEN 'create:property' THEN 'properties:create'
  WHEN 'read:property' THEN 'properties:read'
  WHEN 'update:property' THEN 'properties:update'
  WHEN 'delete:property' THEN 'properties:delete'
END
WHERE "name" IN (
  'create:user', 'read:user', 'update:user', 'delete:user',
  'create:property', 'read:property', 'update:property', 'delete:property'
);
