ALTER TABLE "video_sessions"
  ADD COLUMN "browserCapture" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "interviewLiveAt" TIMESTAMP(3),
  ADD COLUMN "interviewManifest" JSONB,
  ADD COLUMN "interviewBufferedBytes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "interviewVerifiedMs" INTEGER;
