-- AlterTable
ALTER TABLE "Milestone" ADD COLUMN "completedAt" TIMESTAMP(3),
ADD COLUMN "ownerId" TEXT,
ADD COLUMN "startDate" TIMESTAMP(3),
ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

-- AddForeignKey
ALTER TABLE "Milestone" ADD CONSTRAINT "Milestone_ownerId_organizationId_fkey" FOREIGN KEY ("ownerId", "organizationId") REFERENCES "Membership"("userId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;
