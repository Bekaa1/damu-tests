-- Recordings created before this release used the original 9-question set.
ALTER TABLE "video_sessions" ADD COLUMN "interviewQuestionsVersion" INTEGER NOT NULL DEFAULT 1;
