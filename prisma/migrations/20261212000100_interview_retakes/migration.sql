ALTER TABLE "interview_assignments" ADD COLUMN "round" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "video_sessions" ADD COLUMN "interviewRound" INTEGER;
