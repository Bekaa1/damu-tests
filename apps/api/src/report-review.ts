import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { Prisma, ReportEdition } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { qualityEvidence, decisionRules } from "../../../packages/core/team-decision";
import type { ReportSnapshot } from "../../../packages/core/reporting";
import { orgId, type Context } from "./access";
import { db, json } from "./db";
import { digest, evidenceKey } from "./report-evidence";
import { listPeople } from "./people";
import { withParticipantWriteFence } from "./participant-write";
import { assertReportSubjectsAvailable } from "./report-subject";
import {
  buildPublication,
  projectDocument,
  textInput,
  publicationCss,
  publicationHtml,
  fileName,
} from "./publication-document";
import { renderPdf } from "./exports";
import { fundIds, saveFundEdition, requireCurrentFundEdition } from "./fund-workflow";

type Tx = Prisma.TransactionClient;
export const unavailable = () => new ForbiddenException("Нет доступа к этому отчёту");
const stale = () =>
  new ConflictException("Данные изменились. Обновите страницу и проверьте результаты ещё раз.");
export const subjectKey = (id: string | null) => (id ? "person:" + id : "team");
const keyOf = (s: string) => {
  if (s === "team") return null;
  if (!s.startsWith("person:") || !s.slice(7)) throw unavailable();
  return s.slice(7);
};

export async function logReport(
  tx: Tx,
  ctx: Context,
  action: string,
  campaignId: string,
  id: string,
  detail: object = {},
) {
  await tx.auditLog.create({
    data: {
      organizationId: orgId(ctx),
      actorId: ctx.user.id,
      action: "report." + action,
      entityId: id,
      detail: json({ campaignId, ...detail }),
    },
  });
}
export async function lockWorkflow(tx: Tx, ctx: Context, campaignId: string) {
  const organizationId = orgId(ctx);
  const rows = await tx.$queryRaw<{ campaignId: string }[]>`SELECT "campaignId" FROM report_workflows
    WHERE "campaignId" = ${campaignId} AND "organizationId" = ${organizationId} FOR UPDATE`;
  if (!rows.length) throw unavailable();
}

async function reviewer(ctx: Context, campaignId: string, client: Tx = db) {
  if (ctx.role !== "expert" || !ctx.member || ctx.user.platformAdmin || ctx.user.demoOnly)
    throw unavailable();
  const workflow = await client.reportWorkflow.findFirst({
    where: {
      campaignId,
      organizationId: orgId(ctx),
      reviewerId: ctx.member.id,
      campaign: { organization: { status: "active", purpose: { not: "pilot" } } },
      reviewer: { role: "expert", userId: ctx.user.id, status: "active" },
    },
  });
  if (!workflow) throw unavailable();
  return workflow;
}
async function roster(ctx: Context, campaignId: string, id: string | null, client: Tx = db) {
  await reviewer(ctx, campaignId, client);
  const people = (await listPeople(ctx, campaignId, id || undefined, client))
    .filter((p) => p.role === "employee" && p.teamDecision?.inScope)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (id && (people.length !== 1 || people[0].id !== id)) throw unavailable();
  return people;
}

const editionInfo = {
  id: true,
  version: true,
  status: true,
  subjectKey: true,
  createdAt: true,
  approvedAt: true,
  supersededAt: true,
} as const;

export async function reviewOverview(ctx: Context, campaignId: string) {
  const workflow = await reviewer(ctx, campaignId);
  const people = await roster(ctx, campaignId, null);
  const ids = new Set(people.map((p) => p.id));
  const where = { campaignId, organizationId: orgId(ctx) };
  const decisions = new Map(
    (await db.teamDecision.findMany({ where })).map((row) => [row.membershipId, row]),
  );
  const editions = await db.reportEdition.findMany({
    where,
    select: { ...editionInfo, participantIds: true },
    orderBy: { version: "desc" },
  });
  return {
    ...(workflow.fundSettings ? { fundRevision: workflow.fundRevision } : {}),
    people: people.map((p) => {
      const current = p.teamDecision!.state !== "pending" ? decisions.get(p.id) : undefined;
      return {
        id: p.id,
        name: p.user.name,
        unit: p.unit,
        completed: p.completed,
        total: p.total,
        evidenceKey: evidenceKey(p.results),
        evidence: qualityEvidence(p.results),
        decision: p.teamDecision,
        reason: current?.reason || "",
        decidedAt: current?.updatedAt || null,
      };
    }),
    editions: editions
      .filter((e) => e.participantIds.every((id) => ids.has(id)))
      .map(({ participantIds, ...meta }) => meta),
  };
}

const decisionInput = z
  .object({
    excluded: z.boolean(),
    hidePersonality: z.boolean(),
    hideMotivation: z.boolean().optional(),
    rule: z.enum(
      Object.keys(decisionRules) as [keyof typeof decisionRules, ...(keyof typeof decisionRules)[]],
    ),
    reason: z.string().trim().min(3).max(2000),
    revision: z.number().int().nonnegative(),
    evidenceKey: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
export async function saveDecision(ctx: Context, campaignId: string, id: string, input: unknown) {
  const data = decisionInput.parse(input);
  await reviewer(ctx, campaignId);
  return withParticipantWriteFence(orgId(ctx), [id], async (tx) => {
    await lockWorkflow(tx, ctx, campaignId);
    const [person] = await roster(ctx, campaignId, id, tx);
    if (person.status !== "completed") throw new BadRequestException("Сначала нужно завершить все тесты");
    if (person.teamDecision?.revision !== data.revision || evidenceKey(person.results) !== data.evidenceKey)
      throw stale();
    const changes = { ...data, revision: data.revision + 1, decidedBy: ctx.member!.id };
    await tx.teamDecision.upsert({
      where: { campaignId_membershipId: { campaignId, membershipId: id } },
      create: { organizationId: orgId(ctx), campaignId, membershipId: id, ...changes },
      update: changes,
    });
    await logReport(tx, ctx, "team_decision", campaignId, id, changes);
    return { revision: changes.revision };
  });
}

// Releases contain names, approved editorial text and aggregate outcomes only.
// The internal input hash detects retakes or changes while a draft is being reviewed.
async function source(ctx: Context, campaignId: string, member: string | null, tx: Tx) {
  const people = await roster(ctx, campaignId, member, tx);
  const campaign = await tx.campaign.findFirstOrThrow({
    where: { id: campaignId, organizationId: orgId(ctx) },
    select: { id: true, name: true },
  });
  const snapshot: ReportSnapshot = {
    organization: { name: ctx.org!.name, matrixConfig: null },
    campaign,
    people: people.map((p) => ({
      id: p.id,
      name: p.user.name,
      unit: p.unit,
      position: p.position,
      category: p.category,
      total: p.total,
      completed: p.completed,
      status: p.status,
      teamDecision: p.teamDecision,
      results: p.results.sort((a, b) => a.testVersionId.localeCompare(b.testVersionId)),
      observations: [],
      expert: null,
    })),
  };
  return { snapshot, sourceHash: digest(snapshot), ids: people.map((p) => p.id) };
}

export function editionSubjects(
  row: Pick<ReportEdition, "organizationId" | "campaignId" | "subjectKey" | "participantIds">,
) {
  const member = keyOf(row.subjectKey);
  return {
    organizationId: row.organizationId,
    campaignId: row.campaignId,
    kind: member ? "individual" : "team",
    membershipId: member,
    participantIds: row.participantIds,
    snapshot: { campaign: { id: row.campaignId }, people: row.participantIds.map((id) => ({ id })) },
  };
}

const editionInput = z
  .object({
    membershipId: z.string().trim().min(1).nullable(),
    text: textInput,
    previousVersion: z.number().int().nonnegative(),
  })
  .strict();
export async function newEdition(ctx: Context, campaignId: string, input: unknown) {
  const data = editionInput.parse(input);
  const organizationId = orgId(ctx),
    member = data.membershipId;
  const flow = await reviewer(ctx, campaignId);
  if (flow.fundSettings) return saveFundEdition(ctx, campaignId, member, data.text, data.previousVersion);
  const initial = await roster(ctx, campaignId, member);
  const ids = initial.map((p) => p.id);
  if (
    !member &&
    initial.filter((p) => p.status === "completed" && p.teamDecision!.state !== "excluded").length < 5
  )
    throw new BadRequestException("Для командного отчёта нужны минимум пять завершивших участников");
  return withParticipantWriteFence(organizationId, ids, async (tx) => {
    await lockWorkflow(tx, ctx, campaignId);
    if ((await reviewer(ctx, campaignId, tx)).fundSettings) throw stale();
    const { snapshot, sourceHash, ids: lockedIds } = await source(ctx, campaignId, member, tx);
    if (digest(ids) !== digest(lockedIds)) throw stale();
    const scope = { campaignId, organizationId, subjectKey: subjectKey(member) };
    await assertReportSubjectsAvailable(editionSubjects({ ...scope, participantIds: ids }), tx);
    const latest = await tx.reportEdition.findFirst({
      where: scope,
      orderBy: { version: "desc" },
      select: { version: true },
    });
    if ((latest?.version ?? 0) !== data.previousVersion) throw stale();
    const document = buildPublication(snapshot, !member, data.text);
    const row = await tx.reportEdition.create({
      data: {
        ...scope,
        participantIds: ids,
        sourceHash,
        document: json(document),
        version: data.previousVersion + 1,
        createdBy: ctx.member!.id,
      },
      select: editionInfo,
    });
    await logReport(tx, ctx, "draft_created", campaignId, row.id, { version: row.version });
    return row;
  });
}

async function findEdition(ctx: Context, campaignId: string, id: string, tx: Tx = db) {
  await reviewer(ctx, campaignId, tx);
  const row = await tx.reportEdition.findFirst({ where: { id, organizationId: orgId(ctx), campaignId } });
  if (!row) throw new NotFoundException("Версия отчёта не найдена");
  await assertReportSubjectsAvailable(editionSubjects(row), tx);
  return row;
}
export async function reviewerPreview(ctx: Context, campaignId: string, id: string) {
  const row = await findEdition(ctx, campaignId, id);
  const current = new Set((await roster(ctx, campaignId, keyOf(row.subjectKey))).map((p) => p.id));
  if (!row.participantIds.every((p) => current.has(p))) throw unavailable();
  return projectDocument(row.document, { manager: true, risks: true });
}

export async function reviewerPdf(ctx: Context, campaignId: string, id: string) {
  const original = await findEdition(ctx, campaignId, id);
  const doc = await reviewerPreview(ctx, campaignId, id);
  const label = (original.approvedAt ? "" : "Черновик · ") + doc.title;
  const bytes = await renderPdf(
    publicationHtml(doc, original.version, original.approvedAt),
    label,
    "ru",
    publicationCss,
  );
  return withParticipantWriteFence(orgId(ctx), original.participantIds, async (tx) => {
    await lockWorkflow(tx, ctx, campaignId);
    const row = await findEdition(ctx, campaignId, id, tx);
    const ids = new Set((await roster(ctx, campaignId, keyOf(row.subjectKey), tx)).map((p) => p.id));
    if (!isDeepStrictEqual(original, row) || !row.participantIds.every((id) => ids.has(id))) throw stale();
    const filename =
      (row.approvedAt ? "" : "Черновик - ") +
      fileName(ctx.org!.name, doc.title, row.subjectKey === "team", row.approvedAt ?? row.createdAt);
    await logReport(tx, ctx, "review_downloaded", campaignId, id, {
      version: row.version,
      status: row.status,
    });
    return { filename, bytes };
  });
}

export async function advanceEdition(ctx: Context, campaignId: string, id: string, input: unknown) {
  const { action } = z
    .object({ action: z.enum(["submit", "approve"]) })
    .strict()
    .parse(input);
  const discovered = await findEdition(ctx, campaignId, id);
  const fund = !!(await reviewer(ctx, campaignId)).fundSettings;
  const lockedIds = fund ? await fundIds(ctx, campaignId) : discovered.participantIds;
  return withParticipantWriteFence(orgId(ctx), lockedIds, async (tx) => {
    await lockWorkflow(tx, ctx, campaignId);
    const row = await findEdition(ctx, campaignId, id, tx);
    const approve = action === "approve";
    if (
      row.status !== (approve ? "review" : "draft") ||
      row.supersededAt ||
      (await tx.reportEdition.count({
        where: { campaignId, subjectKey: row.subjectKey, version: { gt: row.version } },
      }))
    )
      throw stale();
    if (!!(await reviewer(ctx, campaignId, tx)).fundSettings !== fund) throw stale();
    if (fund) {
      await requireCurrentFundEdition(ctx, row, tx, lockedIds);
    } else {
      const member = keyOf(row.subjectKey);
      const { sourceHash, ids, snapshot } = await source(ctx, campaignId, member, tx);
      if (sourceHash !== row.sourceHash || digest(ids) !== digest(row.participantIds))
        throw new ConflictException(
          "Изменились результаты, состав группы или решение эксперта. Создайте новую версию.",
        );
      const document = projectDocument(row.document, { manager: true, risks: true });
      if (!isDeepStrictEqual(buildPublication(snapshot, !member, textInput.parse(document.text)), document))
        throw stale();
    }
    const now = new Date();
    if (approve)
      await tx.reportEdition.updateMany({
        where: { campaignId, subjectKey: row.subjectKey, status: "approved", supersededAt: null },
        data: { supersededAt: now },
      });
    const next = await tx.reportEdition.update({
      where: { id },
      select: editionInfo,
      data: approve
        ? { status: "approved", approvedAt: now, approvedBy: ctx.member!.id }
        : { status: "review", submittedAt: now },
    });
    await logReport(tx, ctx, approve ? "edition_approved" : "submitted", campaignId, id, {
      version: row.version,
    });
    return next;
  });
}
