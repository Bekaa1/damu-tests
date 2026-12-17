-- AlterTable
ALTER TABLE "report_workflows" ADD COLUMN     "fundRevision" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "fundSettings" JSONB;

-- CreateTable
CREATE TABLE "fund_entries" (
    "campaignId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "rosterBlock" TEXT,
    "writtenAt" TIMESTAMP(3),
    "fields" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fund_entries_pkey" PRIMARY KEY ("campaignId","membershipId")
);

-- AddForeignKey
ALTER TABLE "fund_entries" ADD CONSTRAINT "fund_entries_campaignId_organizationId_fkey" FOREIGN KEY ("campaignId", "organizationId") REFERENCES "report_workflows"("campaignId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_entries" ADD CONSTRAINT "fund_entries_membershipId_organizationId_fkey" FOREIGN KEY ("membershipId", "organizationId") REFERENCES "memberships"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
