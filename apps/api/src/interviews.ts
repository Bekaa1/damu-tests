import { ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import type { InterviewAssignment, Prisma, VideoSession } from "@prisma/client";
import { z } from "zod";
import {
  interviewConsentVersion,
  interviewMinimumSeconds,
  interviewQuestionSet,
} from "../../../packages/core/interview";
import type { Context } from "./access";
import { db, json } from "./db";
import { videoCampaign } from "./video-scope";

const latestRecording = {
  orderBy: { createdAt: "desc" },
  take: 1,
  select: { id: true, state: true, finishRequestedAt: true, interviewRound: true, interviewQuestionsVersion: true },
} satisfies Prisma.VideoSessionFindManyArgs;

export function interviewQuestionSetForRound(
  round: number,
  recording?: Pick<VideoSession, "interviewRound" | "interviewQuestionsVersion"> | null,
) {
  return interviewQuestionSet((recording?.interviewRound ?? 1) === round ? recording?.interviewQuestionsVersion : undefined);
}

function interviewStatus(
  assignment: Pick<InterviewAssignment, "completedAt" | "round">,
  record?: Pick<VideoSession, "state" | "finishRequestedAt" | "interviewRound">,
) {
  if (assignment.completedAt) return "completed";
  if (!record || (record.interviewRound ?? 1) !== assignment.round) return "assigned";
  switch (record.state) {
    case "connecting":
    case "starting":
      return "connecting";
    case "recording":
      return "recording";
    case "processing":
      return "processing";
    case "closing":
      return record.finishRequestedAt ? "processing" : "interrupted";
    default:
      return "interrupted";
  }
}

export function requireInterviewAdmin(ctx: Context) {
  if (
    ctx.role !== "admin" ||
    ctx.member?.role !== "admin" ||
    ctx.member.organizationId !== ctx.org?.id ||
    !videoCampaign(ctx.member.organizationId)
  ) throw new ForbiddenException("Интервью доступно администратору кампании");
}

function employeeScope(ctx: Context) {
  if (
    ctx.role !== "employee" ||
    ctx.member?.role !== "employee" ||
    ctx.member.organizationId !== ctx.org?.id
  ) throw new ForbiddenException();
  return { organizationId: ctx.member.organizationId, membershipId: ctx.member.id };
}

export async function ownInterview(ctx: Context, id: string) {
  const scope = employeeScope(ctx);
  const campaignId = videoCampaign(scope.organizationId);
  if (!campaignId) throw new NotFoundException();
  const assignment = await db.interviewAssignment.findFirst({
    where: { ...scope, id, campaignId },
    include: { campaign: { select: { status: true } }, videoSessions: latestRecording },
  });
  if (!assignment) throw new NotFoundException("Интервью не назначено");
  return assignment;
}

export async function myInterview(ctx: Context, campaignId: string) {
  const scope = employeeScope(ctx);
  if (!campaignId || videoCampaign(scope.organizationId) !== campaignId) return null;
  const assignment = await db.interviewAssignment.findUnique({
    where: { campaignId_membershipId: { campaignId, membershipId: scope.membershipId } },
    include: { videoSessions: latestRecording },
  });
  return assignment ? {
    id: assignment.id,
    status: interviewStatus(assignment, assignment.videoSessions[0]),
  } : null;
}

export async function interviewDetails(ctx: Context, id: string) {
  const assignment = await ownInterview(ctx, id);
  const recording = assignment.videoSessions[0];
  const questionSet = interviewQuestionSetForRound(assignment.round, recording);
  return {
    id,
    status: interviewStatus(assignment, recording),
    active: assignment.campaign.status === "active",
    consentVersion: interviewConsentVersion,
    questionsVersion: questionSet.version,
    questions: questionSet.questions,
    instructions: questionSet.instructions,
    minimumSeconds: interviewMinimumSeconds,
  };
}

const cohort = (organizationId: string, campaignId: string) => ({
  organizationId,
  role: "employee",
  status: "active",
  assignments: { some: { campaignId, organizationId } },
});

export async function assignedInterviews(ctx: Context, campaignId: string, membershipId?: string) {
  requireInterviewAdmin(ctx);
  const organizationId = ctx.org!.id;
  if (videoCampaign(organizationId) !== campaignId) throw new NotFoundException();
  const rows = await db.membership.findMany({
    where: { ...cohort(organizationId, campaignId), id: membershipId },
    select: {
      id: true, unit: true, position: true, user: { select: { name: true } },
      interviews: {
        where: { campaignId },
        select: { id: true, completedAt: true, round: true, videoSessions: latestRecording },
      },
    },
    orderBy: [{ user: { name: "asc" } }, { id: "asc" }],
  });
  return rows.map(({ id, unit, position, user, interviews }) => ({
    id, unit, position, name: user.name,
    status: interviews[0] ? interviewStatus(interviews[0], interviews[0].videoSessions[0]) : "unassigned",
    round: interviews[0]?.round,
  }));
}

export async function grantInterviewRetake(ctx: Context, membershipId: string, input: unknown) {
  requireInterviewAdmin(ctx);
  const { campaignId, round } = z.object({
    campaignId: z.string().min(1),
    round: z.number().int().positive(),
  }).parse(input);
  const organizationId = ctx.org!.id;
  if (videoCampaign(organizationId) !== campaignId) throw new NotFoundException();

  return db.$transaction(async (tx) => {
    const where = {
      organizationId,
      campaignId,
      membershipId,
      membership: { role: "employee", status: "active" },
      campaign: { status: "active" },
    } satisfies Prisma.InterviewAssignmentWhereInput;
    const assignment = await tx.interviewAssignment.findFirst({ where });
    if (!assignment) throw new NotFoundException("Интервью не назначено в активной кампании");
    if (assignment.round === round + 1 && !assignment.completedAt) return { round: assignment.round };
    if (!assignment.completedAt || assignment.round !== round)
      throw new ConflictException("Повторное интервью можно назначить после завершения текущего");

    const nextRound = round + 1;
    const updated = await tx.interviewAssignment.updateMany({
      where: { ...where, id: assignment.id, completedAt: assignment.completedAt, round },
      data: { round: nextRound, completedAt: null },
    });
    if (!updated.count) throw new ConflictException("Статус интервью изменился. Обновите страницу.");
    await tx.auditLog.create({
      data: {
        organizationId, actorId: ctx.user.id, entityId: assignment.id, action: "interview.retake",
        detail: json({ membershipId, previousCompletedAt: assignment.completedAt, round: nextRound }),
      },
    });
    return { round: nextRound };
  });
}

export async function assignInterviews(ctx: Context, input: unknown) {
  requireInterviewAdmin(ctx);
  const { campaignId, membershipIds } = z.object({
    campaignId: z.string().min(1),
    membershipIds: z.array(z.string().min(1)).min(1).max(1000),
  }).parse(input);
  const organizationId = ctx.org!.id;
  if (videoCampaign(organizationId) !== campaignId) throw new NotFoundException();
  const ids = [...new Set(membershipIds)];
  return db.$transaction(async (tx) => {
    const available = await tx.membership.count({
      where: {
        ...cohort(organizationId, campaignId),
        id: { in: ids },
        assignments: { some: { organizationId, campaignId, campaign: { status: "active" } } },
      },
    });
    if (available !== ids.length)
      throw new NotFoundException("Выберите сотрудников активной кампании");
    const { count } = await tx.interviewAssignment.createMany({
      data: ids.map(membershipId => ({ organizationId, campaignId, membershipId })),
      skipDuplicates: true,
    });
    if (count) await tx.auditLog.create({
      data: { organizationId, actorId: ctx.user.id, entityId: campaignId, action: "interview.assign", detail: json({ membershipIds: ids, count }) },
    });
    return { count };
  });
}
