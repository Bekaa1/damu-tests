-- CreateTable
CREATE TABLE "report_workflows" (
    "campaignId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "reviewerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_workflows_pkey" PRIMARY KEY ("campaignId")
);

-- CreateTable
CREATE TABLE "team_decisions" (
    "campaignId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "evidenceKey" TEXT NOT NULL,
    "excluded" BOOLEAN NOT NULL,
    "rule" TEXT NOT NULL,
    "hidePersonality" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL,
    "decidedBy" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "team_decisions_pkey" PRIMARY KEY ("campaignId","membershipId")
);

-- CreateTable
CREATE TABLE "report_grants" (
    "campaignId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "membershipId" TEXT NOT NULL,
    "writtenReference" TEXT NOT NULL,
    "individual" BOOLEAN NOT NULL DEFAULT false,
    "team" BOOLEAN NOT NULL DEFAULT false,
    "risks" BOOLEAN NOT NULL DEFAULT false,
    "manager" BOOLEAN NOT NULL DEFAULT false,
    "revokedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "report_grants_pkey" PRIMARY KEY ("campaignId","membershipId")
);

-- CreateTable
CREATE TABLE "report_editions" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "subjectKey" TEXT NOT NULL,
    "participantIds" TEXT[],
    "sourceHash" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "document" JSONB NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "approvedBy" TEXT,
    "supersededAt" TIMESTAMP(3),

    CONSTRAINT "report_editions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "report_workflows_campaignId_organizationId_key" ON "report_workflows"("campaignId", "organizationId");

-- CreateIndex
CREATE INDEX "report_grants_organizationId_membershipId_idx" ON "report_grants"("organizationId", "membershipId");

-- CreateIndex
CREATE INDEX "report_editions_organizationId_campaignId_status_superseded_idx" ON "report_editions"("organizationId", "campaignId", "status", "supersededAt");

-- CreateIndex
CREATE UNIQUE INDEX "report_editions_campaignId_subjectKey_version_key" ON "report_editions"("campaignId", "subjectKey", "version");

-- AddForeignKey
ALTER TABLE "report_workflows" ADD CONSTRAINT "report_workflows_campaignId_organizationId_fkey" FOREIGN KEY ("campaignId", "organizationId") REFERENCES "campaigns"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_workflows" ADD CONSTRAINT "report_workflows_reviewerId_organizationId_fkey" FOREIGN KEY ("reviewerId", "organizationId") REFERENCES "memberships"("id", "organizationId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_decisions" ADD CONSTRAINT "team_decisions_campaignId_organizationId_fkey" FOREIGN KEY ("campaignId", "organizationId") REFERENCES "report_workflows"("campaignId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_decisions" ADD CONSTRAINT "team_decisions_membershipId_organizationId_fkey" FOREIGN KEY ("membershipId", "organizationId") REFERENCES "memberships"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_grants" ADD CONSTRAINT "report_grants_campaignId_organizationId_fkey" FOREIGN KEY ("campaignId", "organizationId") REFERENCES "report_workflows"("campaignId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_grants" ADD CONSTRAINT "report_grants_membershipId_organizationId_fkey" FOREIGN KEY ("membershipId", "organizationId") REFERENCES "memberships"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_editions" ADD CONSTRAINT "report_editions_campaignId_organizationId_fkey" FOREIGN KEY ("campaignId", "organizationId") REFERENCES "report_workflows"("campaignId", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Drafts never replace a publication. At most one release per subject is current.
CREATE UNIQUE INDEX "report_editions_current" ON "report_editions" ("campaignId","subjectKey")
  WHERE "status" = 'approved' AND "supersededAt" IS NULL;
ALTER TABLE "report_editions" ADD CONSTRAINT "valid_report_edition" CHECK (
  "version" > 0 AND "participantIds" IS NOT NULL AND cardinality("participantIds") > 0 AND
  (("status" = 'draft' AND "submittedAt" IS NULL AND "approvedAt" IS NULL AND "approvedBy" IS NULL AND "supersededAt" IS NULL) OR
   ("status" = 'review' AND "submittedAt" IS NOT NULL AND "approvedAt" IS NULL AND "approvedBy" IS NULL AND "supersededAt" IS NULL) OR
   ("status" = 'approved' AND "submittedAt" IS NOT NULL AND "approvedAt" IS NOT NULL AND "approvedBy" IS NOT NULL))
);
ALTER TABLE "team_decisions" ADD CONSTRAINT "reason_required" CHECK (length(btrim("reason")) > 0);
ALTER TABLE "report_grants" ADD CONSTRAINT "written_access_required" CHECK (
  length(btrim("writtenReference")) > 0 AND ("individual" OR "team")
);
