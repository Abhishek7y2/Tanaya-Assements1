-- AlterTable
ALTER TABLE "Team" ADD COLUMN "leadUserId" TEXT,
ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_leadUserId_organizationId_fkey" FOREIGN KEY ("leadUserId", "organizationId") REFERENCES "Membership"("userId", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;
