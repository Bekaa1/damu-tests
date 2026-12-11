CREATE TABLE "interview_assignments" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "membershipId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consentVersion" TEXT,
  "consentLocale" TEXT,
  "consentedAt" TIMESTAMP(3),
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "interview_assignments_campaignId_organizationId_fkey"
    FOREIGN KEY ("campaignId", "organizationId") REFERENCES "campaigns" ("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "interview_assignments_membershipId_organizationId_fkey"
    FOREIGN KEY ("membershipId", "organizationId") REFERENCES "memberships" ("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "interview_assignments_campaignId_membershipId_key" ON "interview_assignments" ("campaignId", "membershipId");
CREATE INDEX "interview_assignments_organizationId_membershipId_idx" ON "interview_assignments" ("organizationId", "membershipId");

ALTER TABLE "video_sessions"
  ADD COLUMN "interviewAssignmentId" TEXT,
  ADD COLUMN "recordingStartedAt" TIMESTAMP(3),
  ADD COLUMN "finishRequestedAt" TIMESTAMP(3),
  ADD CONSTRAINT "video_sessions_interviewAssignmentId_fkey"
    FOREIGN KEY ("interviewAssignmentId") REFERENCES "interview_assignments" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "video_sessions_distinct_subjects_check"
    CHECK ("attemptId" IS NULL OR "interviewAssignmentId" IS NULL);

CREATE INDEX "video_sessions_interviewAssignmentId_createdAt_idx" ON "video_sessions" ("interviewAssignmentId", "createdAt");
CREATE UNIQUE INDEX "video_sessions_active_interview_key" ON "video_sessions" ("interviewAssignmentId")
  WHERE "interviewAssignmentId" IS NOT NULL AND "state" IN ('connecting', 'starting', 'recording', 'closing');