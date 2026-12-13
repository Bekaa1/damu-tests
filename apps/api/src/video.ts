import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  AccessToken,
  DirectFileOutput,
  EncodedFileOutput,
  EncodedFileType,
  EncodingOptions,
  EgressClient,
  EgressStatus,
  RoomServiceClient,
  TrackSource,
  TrackType,
  type EgressInfo,
} from "livekit-server-sdk";
import type { VideoSession } from "@prisma/client";
import { stat } from "node:fs/promises";
import { recordingPath, removeRecordingFiles } from "./video-mp4";
import { hasInterviewParts, interviewManifestSchema, readInterviewPart, stageInterviewPart } from "./interview-files";
import { z } from "zod";
import type { Context } from "./access";
import { db, audit, json } from "./db";
import { interviewQuestionSetForRound, ownInterview } from "./interviews";
import {
  interviewConsentText,
  interviewConsentVersion,
  interviewChunkBytes,
  interviewDurationIsEnough,
  interviewMaxBufferedBytes,
  interviewMaxChunks,
  interviewMaxSegments,
  interviewQuestionsChanged,
  interviewRemainingSeconds,
  interviewTitle,
  openVideoStates as openStates,
  originalInterviewQuestionsVersion,
} from "../../../packages/core/interview";
import {
  videoConsentText,
  videoConsentVersion,
  videoExpiry,
} from "../../../packages/core/video-policy";
import {
  needsVideoConsent,
  requiresCamera,
  videoCampaign,
} from "./video-scope";

const roomName = (id: string) => "assessment-" + id;

function media() {
  const {
    LIVEKIT_API_KEY: key,
    LIVEKIT_API_SECRET: secret,
    LIVEKIT_URL: url,
    LIVEKIT_PUBLIC_URL: publicUrl,
  } = process.env;
  if (!key || !secret || !url || !publicUrl)
    throw new ServiceUnavailableException("Видеосервис не настроен");
  return {
    key,
    secret,
    publicUrl,
    rooms: new RoomServiceClient(url, key, secret),
    recorder: new EgressClient(url, key, secret),
  };
}
function requireAdmin(ctx: Context) {
  if (
    ctx.role !== "admin" ||
    ctx.member?.role !== "admin" ||
    ctx.org?.id !== ctx.member.organizationId ||
    !videoCampaign(ctx.org.id)
  )
    throw new ForbiddenException(
      "Видеозаписи доступны руководителю организации",
    );
}
async function credential(s: VideoSession, identity: string, publish: boolean) {
  const { key, secret, publicUrl } = media();
  const token = new AccessToken(key, secret, { identity, ttl: "2m" });
  token.addGrant({
    roomJoin: true,
    room: roomName(s.id),
    canSubscribe: !publish,
    canPublish: publish,
    canPublishData: false,
    ...(publish ? {
      canPublishSources: s.interviewAssignmentId
        ? [TrackSource.CAMERA, TrackSource.MICROPHONE]
        : [TrackSource.CAMERA],
    } : {}),
  });
  return { id: s.id, url: publicUrl, token: await token.toJwt() };
}
export async function acceptVideo(ctx: Context, input: unknown) {
  const { locale } = z
    .object({
      accepted: z.literal(true),
      version: z.literal(videoConsentVersion),
      locale: z.enum(["ru", "kk"]),
    })
    .parse(input);
  const member = ctx.member;
  if (
    ctx.role !== "employee" ||
    !member ||
    !videoCampaign(member.organizationId)
  )
    throw new ForbiddenException();
  if (member.videoConsentVersion === videoConsentVersion)
    return { accepted: true };
  if (!(await needsVideoConsent(member))) throw new ForbiddenException();
  await db.$transaction(async (tx) => {
    const at = new Date();
    const update = await tx.membership.updateMany({
      where: {
        id: member.id,
        OR: [
          { videoConsentVersion: null },
          { videoConsentVersion: { not: videoConsentVersion } },
        ],
      },
      data: {
        videoConsentVersion,
        videoConsentAt: at,
        videoConsentLocale: locale,
      },
    });
    if (update.count)
      await tx.auditLog.create({
        data: {
          organizationId: member.organizationId,
          actorId: ctx.user.id,
          entityId: member.id,
          action: "video.consent",
          detail: json({
            at,
            version: videoConsentVersion,
            locale,
            text: videoConsentText[locale],
          }),
        },
      });
  });
  return { accepted: true };
}
async function activeAttempt(ctx: Context, attemptId: string) {
  if (
    ctx.role !== "employee" ||
    ctx.member?.videoConsentVersion !== videoConsentVersion ||
    !ctx.org
  )
    throw new ForbiddenException();
  const attempt = await db.testAttempt.findFirst({
    where: {
      id: attemptId,
      organizationId: ctx.org.id,
      assignment: { membershipId: ctx.member.id },
    },
    include: { assignment: { select: { campaignId: true } } },
  });
  if (!attempt || !requiresCamera(ctx.org.id, attempt.assignment.campaignId))
    throw new NotFoundException();
  if (
    attempt.status !== "in_progress" ||
    (attempt.expiresAt && attempt.expiresAt <= new Date())
  )
    throw new ConflictException("Попытка завершена");
  return attempt;
}
export async function openCamera(ctx: Context, attemptId: string) {
  const a = await activeAttempt(ctx, attemptId);
  media();
  const session = await db.videoSession.create({
    data: {
      attemptId,
      organizationId: a.organizationId,
      membershipId: ctx.member!.id,
      campaignId: a.assignment.campaignId,
    },
  });
  return openVideoRoom(session);
}

export async function openInterviewCamera(ctx: Context, id: string, input: unknown) {
  const { locale, browserDraft, questionsVersion } = z.object({
    accepted: z.literal(true),
    version: z.literal(interviewConsentVersion),
    locale: z.enum(["ru", "kk"]),
    browserDraft: z.uuid().optional(),
    questionsVersion: z.number().int().positive().default(originalInterviewQuestionsVersion),
  }).parse(input);
  const assignment = await ownInterview(ctx, id);
  if (assignment.campaign.status !== "active")
    throw new ConflictException("Кампания завершена");
  media();
  const session = await db.$transaction(async (tx) => {
    const [current] = await tx.$queryRaw<{
      completedAt: Date | null; consentVersion: string | null; round: number;
    }[]>`SELECT "completedAt", "consentVersion", "round" FROM interview_assignments WHERE id = ${id} FOR UPDATE`;
    if (!current || current.completedAt) throw new ConflictException("Интервью завершено");
    const draft = browserDraft
      ? await tx.videoSession.findFirst({
        where: { id: browserDraft, interviewAssignmentId: id, interviewRound: current.round, browserCapture: true },
      })
      : null;
    const recording = draft ?? await tx.videoSession.findFirst({
      where: { interviewAssignmentId: id },
      orderBy: { createdAt: "desc" },
      select: { interviewRound: true, interviewQuestionsVersion: true },
    });
    const questionSet = interviewQuestionSetForRound(current.round, recording);
    if (questionSet.version !== questionsVersion)
      throw new ConflictException(interviewQuestionsChanged[locale]);
    if (draft) {
      if (draft.state !== "recording" || !draft.expiresAt || draft.expiresAt <= new Date())
        throw new ConflictException("Запись уже закрыта");
      return draft;
    }
    if (await tx.videoSession.count({
      where: { interviewAssignmentId: id, state: { in: [...openStates, "processing", "conversion_failed"] } },
    }))
      throw new ConflictException("Есть подключение к интервью. Дождитесь его закрытия и попробуйте снова");
    if (current.consentVersion !== interviewConsentVersion) {
      const at = new Date();
      await tx.interviewAssignment.update({
        where: { id },
        data: { consentVersion: interviewConsentVersion, consentLocale: locale, consentedAt: at },
      });
      await tx.auditLog.create({
        data: {
          organizationId: assignment.organizationId, actorId: ctx.user.id, entityId: id,
          action: "interview.consent",
          detail: json({ at, version: interviewConsentVersion, locale, text: interviewConsentText[locale] }),
        },
      });
    }
    return tx.videoSession.create({
      data: {
        interviewAssignmentId: id,
        interviewRound: current.round,
        interviewQuestionsVersion: questionSet.version,
        organizationId: assignment.organizationId,
        membershipId: assignment.membershipId,
        campaignId: assignment.campaignId,
        ...(browserDraft && {
          id: browserDraft, browserCapture: true, state: "recording",
          recordingStartedAt: new Date(), expiresAt: videoExpiry(new Date()),
        }),
      },
    });
  });
  if (session.browserCapture) {
    await media().rooms.createRoom({ name: roomName(session.id), emptyTimeout: 120, departureTimeout: 30 })
      .catch(() => {});
    return credential(session, "camera", true);
  }
  return openVideoRoom(session);
}

async function openVideoRoom(session: VideoSession) {
  try {
    await media().rooms.createRoom({
      name: roomName(session.id),
      emptyTimeout: 60,
      departureTimeout: 5,
    });
    return await credential(session, "camera", true);
  } catch {
    await db.videoSession.update({
      where: { id: session.id },
      data: {
        state: "failed",
        endedAt: new Date(),
        expiresAt: videoExpiry(new Date()),
      },
    });
    throw new ServiceUnavailableException(
      "Не удалось подключиться к видеосерверу",
    );
  }
}
async function owned(ctx: Context, id: string) {
  const s = await db.videoSession.findFirst({
    where: { id, organizationId: ctx.org?.id, membershipId: ctx.member?.id },
  });
  if (ctx.role !== "employee" || !ctx.org || !ctx.member || !s)
    throw new NotFoundException();
  return s;
}

async function ownedInterviewDraft(ctx: Context, id: string) {
  const session = await owned(ctx, id);
  if (!session.browserCapture || !session.interviewAssignmentId || !session.expiresAt || session.expiresAt <= new Date())
    throw new NotFoundException("Запись интервью недоступна");
  const assignment = await ownInterview(ctx, session.interviewAssignmentId);
  return { session, assignment };
}

export async function interviewDraftStatus(ctx: Context, id: string, input: unknown) {
  const { live } = z.object({ live: z.boolean().default(false) }).parse(input);
  const { session, assignment } = await ownedInterviewDraft(ctx, id);
  if (session.state === "recording") {
    const now = new Date();
    await db.videoSession.updateMany({
      where: { id, state: "recording" },
      data: { interviewLiveAt: live && assignment.campaign.status === "active" ? now : null },
    });
  }
  return { state: session.state, verifiedMs: session.interviewVerifiedMs };
}

export async function uploadInterviewPart(ctx: Context, id: string, query: unknown, bytes: unknown) {
  const { segment, index } = z.object({
    segment: z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.number().int().min(0).max(interviewMaxSegments - 1)),
    index: z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.number().int().min(0).max(interviewMaxChunks - 1)),
  }).parse(query);
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > interviewChunkBytes)
    throw new BadRequestException("Недопустимый размер фрагмента записи");

  const { session, assignment } = await ownedInterviewDraft(ctx, id);
  if (assignment.campaign.status !== "active" || session.interviewRound !== assignment.round)
    throw new ConflictException("Интервью недоступно для записи");
  const workspace = recordingPath(id, ".work");
  const original = await readInterviewPart(workspace, segment, index);
  if (original) {
    if (!bytes.equals(original)) throw new ConflictException("Содержимое фрагмента изменилось");
    return { saved: true };
  }
  if (session.state !== "recording") throw new ConflictException("Приём фрагментов завершён");
  if (session.interviewBufferedBytes + bytes.length > interviewMaxBufferedBytes)
    throw new BadRequestException("Превышен объём записи интервью");
  // Write the whole fragment before acquiring a database connection. Only
  // the atomic rename and session check need to share the row lock.
  const staged = await stageInterviewPart(workspace, segment, index, bytes);
  try {
    return await db.$transaction(async tx => {
      const [current] = await tx.$queryRaw<{
        state: string; interviewBufferedBytes: number; interviewAssignmentId: string | null;
      }[]>`SELECT state, "interviewBufferedBytes", "interviewAssignmentId" FROM video_sessions WHERE id = ${id} FOR UPDATE`;
      if (!current?.interviewAssignmentId || current.state !== "recording")
        throw new ConflictException("Приём фрагментов завершён");
      const existing = await readInterviewPart(workspace, segment, index);
      if (existing) {
        if (!bytes.equals(existing)) throw new ConflictException("Содержимое фрагмента изменилось");
        return { saved: true };
      }
      if (current.interviewBufferedBytes + bytes.length > interviewMaxBufferedBytes)
        throw new BadRequestException("Превышен объём записи интервью");
      await tx.videoSession.update({ where: { id }, data: { interviewBufferedBytes: { increment: bytes.length } } });
      await staged.publish();
      return { saved: true };
    }, { maxWait: 10_000, timeout: 12_000 });
  } finally {
    await staged.discard().catch(() => {});
  }
}

export async function finishInterviewDraft(ctx: Context, id: string, input: unknown) {
  const { segments } = z.object({ segments: interviewManifestSchema }).parse(input);
  const { session, assignment } = await ownedInterviewDraft(ctx, id);
  if (session.state === "ready" || session.state === "processing") return { finishing: true };
  if (assignment.campaign.status !== "active" || session.interviewRound !== assignment.round)
    throw new ConflictException("Интервью недоступно для записи");
  return db.$transaction(async tx => {
    const [current] = await tx.$queryRaw<{ state: string; interviewAssignmentId: string | null }[]>`
      SELECT state, "interviewAssignmentId" FROM video_sessions WHERE id = ${id} FOR UPDATE
    `;
    if (current?.state === "processing" || current?.state === "ready") return { finishing: true };
    if (!current?.interviewAssignmentId || current.state !== "recording")
      throw new ConflictException("Приём фрагментов завершён");
    if (!(await hasInterviewParts(recordingPath(id, ".work"), segments)))
      throw new ConflictException("Запись ещё загружается. Дождитесь отправки всех фрагментов.");
    const end = new Date();
    await tx.videoSession.update({
      where: { id },
      data: {
        state: "processing", interviewLiveAt: null, interviewManifest: segments,
        finishRequestedAt: end, endedAt: end, expiresAt: videoExpiry(end),
      },
    });
    return { finishing: true };
  }).then(async result => {
    await closeRoom(session).catch(() => {});
    return result;
  });
}
async function participantTracks(s: VideoSession) {
  const p = await media()
    .rooms.getParticipant(roomName(s.id), "camera")
    .catch((error: { code?: string }) => {
      if (error.code === "not_found")
        throw new ConflictException("Камера отключена");
      throw new ServiceUnavailableException("Видеосервер временно недоступен");
    });
  return p.tracks;
}

function cameraTrack(tracks: Awaited<ReturnType<typeof participantTracks>>, connecting = false) {
  const track = tracks.find(
    (t) =>
      t.source === TrackSource.CAMERA &&
      t.type === TrackType.VIDEO &&
      (connecting || !t.muted) &&
      ["video/h264", "video/vp8"].includes(t.mimeType.toLowerCase()),
  );
  if (!track && !connecting) throw new ConflictException("Камера пока не передаёт видео");
  return track;
}

function microphoneTrack(tracks: Awaited<ReturnType<typeof participantTracks>>) {
  return tracks.find(t => t.source === TrackSource.MICROPHONE && t.type === TrackType.AUDIO && !t.muted);
}

function interviewRecordingStatus(session: VideoSession, state = session.state) {
  return {
    state,
    remainingSeconds: interviewRemainingSeconds(session.recordingStartedAt),
    finishRequested: !!session.finishRequestedAt,
  };
}

async function updateFromEgress(s: VideoSession, info: EgressInfo) {
  const output = info.fileResults[0];
  const nativeMp4 = output?.filename?.split("/").pop() === s.id + ".mp4";
  const finishedState = nativeMp4 ? "ready" : s.interviewAssignmentId ? "failed" : "processing";
  const startedNs = output?.startedAt || info.startedAt;
  const started =
    s.interviewAssignmentId && !s.recordingStartedAt && startedNs > 0n && info.status === EgressStatus.EGRESS_ACTIVE
      ? new Date(Number(startedNs / 1_000_000n))
      : undefined;
  let state: string;
  let recoveredEnd: Date | undefined;
  switch (info.status) {
    case EgressStatus.EGRESS_ACTIVE:
      state = s.state === "closing" ? "closing" : "recording";
      break;
    case EgressStatus.EGRESS_STARTING:
      return s.state;
    case EgressStatus.EGRESS_ENDING:
      state = "closing";
      // Egress can publish ENDING after COMPLETE. Its final file is copied to
      // /out only after capture closes; unfinished media stays in its temp dir.
      if (s.state === "closing" && info.fileResults[0]?.size > 0n) {
        const file = await stat(recordingPath(s.id, nativeMp4 ? ".mp4" : ".webm")).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return null;
          },
        );
        if (
          file?.isFile() &&
          BigInt(file.size) === info.fileResults[0].size &&
          Date.now() - file.mtimeMs >= 60_000
        ) {
          state = finishedState;
          recoveredEnd = file.mtime;
        }
      }
      break;
    case EgressStatus.EGRESS_COMPLETE:
      state = output?.size > 0n ? finishedState : "failed";
      if (state === "ready") {
        const file = await stat(recordingPath(s.id, ".mp4")).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return null;
          },
        );
        if (!file?.isFile() || BigInt(file.size) !== output.size) return s.state;
      }
      break;
    default:
      state = "failed";
  }
  const ended = state === "processing" || state === "ready" || state === "failed";
  const end =
    recoveredEnd ??
    (info.endedAt > 0n ? new Date(Number(info.endedAt / 1000000n)) : new Date());
  if (ended) await closeRoom(s);
  if (s.state !== state || !s.egressId || started) {
    const where = { id: s.id, state: s.state };
    const data = {
      state,
      egressId: info.egressId,
      ...(started ? { recordingStartedAt: started } : {}),
      ...(ended ? { endedAt: end, expiresAt: videoExpiry(end) } : {}),
    };
    const interviewId = s.interviewAssignmentId;
    if (interviewId && s.finishRequestedAt && state === "ready" && interviewDurationIsEnough(output?.duration)) {
      await db.$transaction(async (tx) => {
        const result = await tx.videoSession.updateMany({ where, data });
        if (result.count) await tx.interviewAssignment.updateMany({
          where: { id: interviewId, completedAt: null, round: s.interviewRound ?? 1 },
          data: { completedAt: end },
        });
      });
    } else {
      await db.videoSession.updateMany({ where, data });
    }
  }
  return state;
}
async function findJob(s: VideoSession) {
  return (
    await media().recorder.listEgress(
      s.egressId ? { egressId: s.egressId } : { roomName: roomName(s.id) },
    )
  )[0];
}
export async function checkCamera(ctx: Context, id: string) {
  let s = await owned(ctx, id);
  if (s.browserCapture) throw new ConflictException("Обновите страницу интервью");
  const interviewId = s.interviewAssignmentId;
  if (!openStates.includes(s.state) || s.state === "closing") {
    if (interviewId) return interviewRecordingStatus(s);
    throw new ConflictException("Подключите камеру заново");
  }
  if (interviewId) {
    const assignment = await ownInterview(ctx, interviewId);
    if (assignment.completedAt || assignment.campaign.status !== "active")
      throw new ConflictException("Интервью завершено");
  } else {
    if (!s.attemptId) throw new ConflictException("Подключите камеру заново");
    await activeAttempt(ctx, s.attemptId);
  }
  const tracks = await participantTracks(s);
  const track = cameraTrack(tracks, s.state !== "recording");
  const mic = interviewId ? microphoneTrack(tracks) : undefined;
  if (!track || (interviewId && (track.muted || !mic))) {
    if (s.state === "recording") throw new ConflictException("Камера или микрофон отключены");
    return interviewId ? interviewRecordingStatus(s) : { state: s.state };
  }
  if (
    s.state === "connecting" &&
    (
      await db.videoSession.updateMany({
        where: { id, state: "connecting" },
        data: { state: "starting" },
      })
    ).count
  ) {
    const output = (process.env.VIDEO_EGRESS_DIR || "/out").replace(/\/$/, "") + "/" + id;
    const { recorder } = media();
    try {
      const info = mic
        ? await recorder.startTrackCompositeEgress(
            roomName(id),
            new EncodedFileOutput({ filepath: output + ".mp4", fileType: EncodedFileType.MP4, disableManifest: true }),
            {
              videoTrackId: track.sid,
              audioTrackId: mic.sid,
              encodingOptions: new EncodingOptions({
                width: 640, height: 360, framerate: 15, videoBitrate: 400, audioBitrate: 64,
              }),
            },
          )
        : await recorder.startTrackEgress(
            roomName(id),
            new DirectFileOutput({
              filepath: output + (track.mimeType.toLowerCase() === "video/h264" ? ".mp4" : ".webm"),
              disableManifest: true,
            }),
            track.sid,
          );
      await db.videoSession.updateMany({
        where: { id, state: { in: openStates } },
        data: { egressId: info.egressId },
      });
    } catch (error) {
      if (!interviewId) throw error;
      await db.videoSession.updateMany({ where: { id, state: "starting" }, data: { state: "closing" } });
      throw new ServiceUnavailableException("Не удалось начать запись интервью. Попробуйте снова");
    }
  }
  s = await db.videoSession.findUniqueOrThrow({ where: { id } });
  const info = await findJob(s);
  if (track.muted && info?.status === EgressStatus.EGRESS_ACTIVE)
    return { state: "starting" };
  const state = info ? await updateFromEgress(s, info) : s.state;
  return interviewId
    ? interviewRecordingStatus(await db.videoSession.findUniqueOrThrow({ where: { id } }), state)
    : { state };
}

export async function finishInterview(ctx: Context, id: string) {
  const s = await owned(ctx, id);
  if (s.browserCapture) throw new ConflictException("Дождитесь загрузки фрагментов интервью");
  if (!s.interviewAssignmentId) throw new NotFoundException();
  const assignment = await ownInterview(ctx, s.interviewAssignmentId);
  if (assignment.completedAt || s.finishRequestedAt) return { finishing: true };
  if (s.state !== "recording" || !s.recordingStartedAt)
    throw new ConflictException("Запись интервью ещё не началась");
  const info = await findJob(s);
  if (info?.status !== EgressStatus.EGRESS_ACTIVE)
    throw new ConflictException("Запись прервана. Начните интервью заново");
  const tracks = await participantTracks(s);
  cameraTrack(tracks);
  if (!microphoneTrack(tracks)) throw new ConflictException("Микрофон отключён");
  const now = new Date();
  if (interviewRemainingSeconds(s.recordingStartedAt, now) > 0)
    throw new ConflictException("Завершить можно после 30 минут записи");
  const updated = await db.videoSession.updateMany({
    where: { id, state: "recording", finishRequestedAt: null },
    data: { state: "closing", finishRequestedAt: now },
  });
  if (!updated.count) {
    const latest = await db.videoSession.findUnique({ where: { id } });
    if (!latest?.finishRequestedAt) throw new ConflictException("Запись уже остановлена");
    return { finishing: true };
  }
  // Maintenance also closes this room if the media server is momentarily unavailable.
  await closeRoom(s).catch(() => {});
  return { finishing: true };
}

export async function abandonInterview(ctx: Context, id: string) {
  const s = await owned(ctx, id);
  if (!s.interviewAssignmentId) throw new NotFoundException();
  if (s.browserCapture) {
    const result = await db.videoSession.updateMany({
      where: { id, state: { in: ["recording", "conversion_failed"] } },
      data: { state: "failed", interviewLiveAt: null, endedAt: new Date(), expiresAt: new Date() },
    });
    if (result.count) await closeRoom(s).catch(() => {});
    return { closed: true };
  }
  const updated = await db.videoSession.updateMany({
    where: { id, state: { in: ["connecting", "starting", "recording"] }, finishRequestedAt: null },
    data: { state: "closing" },
  });
  if (updated.count) await closeRoom(s).catch(() => {});
  return { closed: true };
}

export async function requireRecording(
  ctx: Context,
  attemptId: string,
  id?: string,
) {
  if (!id) throw new ConflictException("Сначала подключите камеру");
  const s = await owned(ctx, id);
  if (
    s.attemptId !== attemptId ||
    (await checkCamera(ctx, id)).state !== "recording"
  )
    throw new ConflictException("Ожидаем начала видеозаписи");
}
async function closeRoom(s: VideoSession) {
  // Deleting the room stops publication, all viewers and native track egress.
  try {
    await media().rooms.deleteRoom(roomName(s.id));
  } catch (e) {
    if ((e as { code?: string }).code !== "not_found") throw e;
  }
}
export async function closeCamera(ctx: Context, id: string) {
  const s = await owned(ctx, id);
  if (s.interviewAssignmentId) throw new NotFoundException();
  if (openStates.includes(s.state)) {
    await db.videoSession.updateMany({
      where: { id, state: { in: openStates } },
      data: { state: "closing" },
    });
    await closeRoom(s);
  }
  return { closed: true };
}
export async function adminSessions(ctx: Context, campaignId: string) {
  requireAdmin(ctx);
  if (videoCampaign(ctx.org!.id) !== campaignId) return [];
  const rows = await db.videoSession.findMany({
    where: {
      organizationId: ctx.org!.id,
      campaignId,
      AND: [
        { OR: [{ attemptId: { not: null } }, { interviewAssignmentId: { not: null } }] },
        { OR: [
          { state: "recording", OR: [
            { browserCapture: false },
            { interviewLiveAt: { gt: new Date(Date.now() - 15_000) } },
          ] },
          {
            state: { in: ["processing", "ready", "conversion_failed"] },
            expiresAt: { gt: new Date() },
          },
        ] },
      ],
    },
    orderBy: { createdAt: "desc" },
    include: {
      interviewAssignment: {
        select: { completedAt: true, membership: { select: { user: { select: { name: true } } } } },
      },
      attempt: {
        select: {
          status: true,
          assignment: {
            select: {
              membership: { select: { user: { select: { name: true } } } },
              testVersion: { select: { test: { select: { name: true } } } },
            },
          },
        },
      },
    },
  });
  return rows
    .filter(
      (s) => s.state !== "recording" || (s.interviewAssignment
        ? !s.interviewAssignment.completedAt
        : s.attempt?.status === "in_progress"),
    )
    .map((s) => ({
      id: s.id,
      state: s.state,
      name: s.interviewAssignment?.membership.user.name ?? s.attempt!.assignment.membership.user.name,
      test: s.interviewAssignment ? interviewTitle : s.attempt!.assignment.testVersion.test.name,
      kind: s.interviewAssignment ? "interview" : "test",
      started: s.recordingStartedAt ?? s.createdAt,
      ended: s.endedAt,
      expires: s.expiresAt,
    }));
}
async function forAdmin(ctx: Context, id: string) {
  requireAdmin(ctx);
  const s = await db.videoSession.findFirst({
    where: {
      id,
      organizationId: ctx.org!.id,
      campaignId: videoCampaign(ctx.org!.id)!,
      OR: [{ attemptId: { not: null } }, { interviewAssignmentId: { not: null } }],
    },
    include: {
      attempt: { select: { status: true, expiresAt: true } },
      interviewAssignment: { select: { completedAt: true } },
    },
  });
  if (!s) throw new NotFoundException();
  return s;
}
export async function watch(ctx: Context, id: string) {
  const s = await forAdmin(ctx, id);
  if (
    s.state !== "recording" ||
    (s.interviewAssignment
      ? !!s.interviewAssignment.completedAt
      : s.attempt?.status !== "in_progress" ||
        (s.attempt.expiresAt && s.attempt.expiresAt <= new Date()))
  )
    throw new ConflictException("Эфир завершён");
  cameraTrack(await participantTracks(s));
  await audit(ctx.org!.id, ctx.user.id, "video.watch", id);
  return credential(s, "viewer-" + crypto.randomUUID(), false);
}
export async function retryVideoConversion(ctx: Context, id: string) {
  const s = await forAdmin(ctx, id);
  if (!s.expiresAt || s.expiresAt <= new Date()) throw new NotFoundException();
  await db.videoSession.updateMany({
    where: {
      id,
      state: "conversion_failed",
      OR: [{ attemptId: { not: null } }, { browserCapture: true }],
      expiresAt: { gt: new Date() },
    },
    data: { state: "processing" },
  });
  return { ok: true };
}
export async function recordingFile(
  ctx: Context,
  id: string,
  disposition: "download" | "play" = "download",
) {
  const s = await forAdmin(ctx, id);
  if (s.state !== "ready" || !s.expiresAt || s.expiresAt <= new Date())
    throw new NotFoundException();
  const path = recordingPath(id, ".mp4");
  if (!(await stat(path).catch(() => null))?.isFile())
    throw new NotFoundException("Запись недоступна");
  await audit(ctx.org!.id, ctx.user.id, "video." + disposition, id);
  return path;
}

export async function reconcileVideos() {
  const now = new Date();
  // Erase local bytes even if video has subsequently been disabled for the campaign.
  const remove = await db.videoSession.findMany({
    where: {
      state: { notIn: openStates.concat("deleted") },
      OR: [{ expiresAt: { lte: now } }, { attemptId: null, interviewAssignmentId: null }],
    },
  });
  for (const s of remove) {
    try {
      await db.$transaction(async (tx) => {
        const removed = await tx.videoSession.updateMany({
          where: {
            id: s.id,
            state: { notIn: openStates.concat("deleted") },
            OR: [{ expiresAt: { lte: now } }, { attemptId: null, interviewAssignmentId: null }],
          },
          data: { state: "deleted" },
        });
        if (removed.count) await removeRecordingFiles(s.id);
      });
    } catch (error) {
      // A file still open on Windows can be retried on the next tick.
      console.error("Video retention", s.id, (error as Error).message);
    }
  }
  const sessions = await db.videoSession.findMany({
    where: { state: { in: openStates } },
    include: {
      attempt: { select: { status: true, expiresAt: true } },
      interviewAssignment: { select: {
        completedAt: true,
        campaign: { select: { status: true } },
        membership: { select: { status: true } },
      } },
    },
  });
  for (let i = 0; i < sessions.length; i += 8)
    await Promise.all(
      sessions.slice(i, i + 8).map(async (s) => {
        try {
          const stale = now.getTime() - s.createdAt.getTime() > 120000;
          const active = s.interviewAssignment
            ? !s.interviewAssignment.completedAt &&
              s.interviewAssignment.campaign.status === "active" &&
              s.interviewAssignment.membership.status === "active"
            : s.attempt?.status === "in_progress" && (!s.attempt.expiresAt || s.attempt.expiresAt > now);
          if (s.browserCapture) {
            if (!active || (s.expiresAt && s.expiresAt <= now)) {
              await closeRoom(s);
              await db.videoSession.updateMany({
                where: { id: s.id, state: s.state },
                data: { state: "failed", endedAt: now, expiresAt: s.expiresAt ?? videoExpiry(now) },
              });
            }
            return;
          }
          if (s.state === "closing" || !active || (stale && ["starting", "connecting"].includes(s.state)))
            await closeRoom(s);
          if (s.state === "connecting" && !stale && active) return;
          const info = await findJob(s);
          if (info) await updateFromEgress(s, info);
          else if (stale) {
            // LiveKit may have discarded the job history while the API was offline.
            // Close a possibly surviving publisher before handling an unverified file.
            await closeRoom(s);
            const file = await stat(recordingPath(s.id, ".webm")).catch(
              (e: NodeJS.ErrnoException) => {
                if (e.code === "ENOENT") return null;
                throw e;
              },
            );
            const end = file?.mtime ?? s.createdAt;
            await db.videoSession.updateMany({
              where: { id: s.id, state: s.state },
              data: {
                state: "failed",
                endedAt: end,
                expiresAt: videoExpiry(end),
              },
            });
          }
        } catch (e) {
          console.error(
            "Video session synchronization",
            s.id,
            (e as Error).message,
          );
        }
      }),
    );
}
export function startVideoMaintenance() {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await reconcileVideos();
    } catch (e) {
      console.error("Video maintenance", (e as Error).message);
    } finally {
      busy = false;
    }
  };
  void tick();
  return setInterval(() => void tick(), 15000);
}
