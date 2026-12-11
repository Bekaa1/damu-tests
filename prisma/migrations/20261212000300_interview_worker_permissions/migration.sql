DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'assessflow_recordings_worker') THEN
    GRANT SELECT ("browserCapture", "interviewAssignmentId", "interviewRound", "interviewManifest", "finishRequestedAt"),
          UPDATE ("interviewVerifiedMs", "interviewManifest", "finishRequestedAt", "endedAt")
      ON TABLE "video_sessions" TO assessflow_recordings_worker;
    GRANT SELECT ("id", "round", "completedAt"),
          UPDATE ("completedAt")
      ON TABLE "interview_assignments" TO assessflow_recordings_worker;
  END IF;
END
$$;
