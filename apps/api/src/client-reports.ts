import { isDeepStrictEqual } from "node:util";
import type { Prisma, ReportEdition } from "@prisma/client";
import { ForbiddenException } from "@nestjs/common";
import { orgId, type Context } from "./access";
import { db } from "./db";
import { assertReportSubjectsAvailable, ignoreUnavailableReport } from "./report-subject";
import { editionSubjects, lockWorkflow, logReport, unavailable } from "./report-review";
import { fileName, projectDocument, publicationCss, publicationHtml } from "./publication-document";
import { renderPdf } from "./exports";
import { withParticipantWriteFence } from "./participant-write";

type Tx = Prisma.TransactionClient;
function customer(ctx: Context) {
  if (
    ctx.role !== "customer" ||
    ctx.member?.role !== "customer" ||
    ctx.member.userId !== ctx.user.id ||
    ctx.member.organizationId !== orgId(ctx) ||
    ctx.org?.purpose === "pilot" ||
    ctx.user.platformAdmin ||
    ctx.user.demoOnly
  )
    throw new ForbiddenException("Нужна отдельная учётная запись заказчика");
  return ctx.member.id;
}

function visible(ctx: Context, id?: string): Prisma.ReportEditionWhereInput {
  const member = {
    membershipId: customer(ctx),
    organizationId: orgId(ctx),
    revokedAt: null,
    member: { role: "customer", status: "active", userId: ctx.user.id },
  };
  return {
    id,
    organizationId: orgId(ctx),
    status: "approved",
    approvedAt: { not: null },
    supersededAt: null,
    OR: [
      { subjectKey: "team", workflow: { grants: { some: { ...member, team: true } } } },
      {
        subjectKey: { startsWith: "person:" },
        workflow: { grants: { some: { ...member, individual: true } } },
      },
    ],
  };
}

function entry(ctx: Context, row: ReportEdition, campaign: string) {
  const team = row.subjectKey === "team";
  const { title } = projectDocument(row.document, { manager: false, risks: false });
  return {
    id: row.id,
    title,
    version: row.version,
    approvedAt: row.approvedAt!,
    campaign,
    kind: team ? "team" : "individual",
    filename: fileName(ctx.org!.name, title, team, row.approvedAt!),
  };
}

export async function publicList(ctx: Context) {
  const rows = await db.reportEdition.findMany({
    where: visible(ctx),
    orderBy: { approvedAt: "desc" },
    include: { workflow: { select: { campaign: { select: { name: true } } } } },
  });
  const entries = [];
  for (const row of rows) {
    if (await ignoreUnavailableReport(() => assertReportSubjectsAvailable(editionSubjects(row))))
      entries.push(entry(ctx, row, row.workflow.campaign.name));
  }
  return entries;
}

async function readPublic(ctx: Context, id: string, tx: Tx = db) {
  const row = await tx.reportEdition.findFirst({
    where: visible(ctx, id),
    include: {
      workflow: {
        select: {
          campaign: { select: { name: true } },
          grants: {
            where: { membershipId: customer(ctx), revokedAt: null },
            select: { manager: true, risks: true },
          },
        },
      },
    },
  });
  const grant = row?.workflow.grants[0];
  if (!row || !grant) throw unavailable();
  await assertReportSubjectsAvailable(editionSubjects(row), tx);
  return {
    row,
    projection: {
      ...entry(ctx, row, row.workflow.campaign.name),
      document: projectDocument(row.document, grant),
    },
  };
}

export async function deliverPublication(ctx: Context, id: string, pdf: boolean) {
  const initial = await readPublic(ctx, id);
  const report = initial.projection;
  // Rendering may take seconds. Do not hold participant locks while Chromium
  // runs, and never send bytes after a revocation, replacement or erasure.
  const bytes = pdf
    ? await renderPdf(
        publicationHtml(report.document, report.version, report.approvedAt),
        report.title,
        "ru",
        publicationCss,
      )
    : undefined;
  return withParticipantWriteFence(orgId(ctx), initial.row.participantIds, async (tx) => {
    await lockWorkflow(tx, ctx, initial.row.campaignId);
    const current = await readPublic(ctx, id, tx);
    if (
      !isDeepStrictEqual(report, current.projection) ||
      !isDeepStrictEqual(initial.row.participantIds, current.row.participantIds)
    )
      throw unavailable();
    await logReport(tx, ctx, pdf ? "pdf" : "opened", initial.row.campaignId, id, {
      title: report.title,
      version: report.version,
      manager: Boolean(report.document.text.manager),
      risks: Boolean(report.document.text.risks),
    });
    return { report, bytes };
  });
}
