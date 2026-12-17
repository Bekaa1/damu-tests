import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { hashPassword } from "better-auth/crypto";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { orgId, type Context } from "./access";
import { db } from "./db";
import { lockWorkflow, logReport } from "./report-review";

type Tx = Prisma.TransactionClient;
const denied = () =>
  new ForbiddenException("Настройка доступна только владельцу платформы в действующей организации");

async function owner(ctx: Context, campaignId: string, tx: Tx = db) {
  if (
    ctx.role !== "superadmin" ||
    !ctx.user.platformAdmin ||
    ctx.user.demoOnly ||
    !(await tx.campaign.findFirst({
      where: {
        id: campaignId,
        organizationId: orgId(ctx),
        organization: { status: "active", purpose: { not: "pilot" } },
      },
      select: { id: true },
    }))
  )
    throw denied();
}
async function targets(ctx: Context, campaignId: string, tx: Tx = db) {
  return tx.membership.findMany({
    where: {
      organizationId: orgId(ctx),
      role: "expert",
      status: "active",
      user: { platformAdmin: false, demoOnly: false },
      expertAssignments: { some: { campaignId } },
    },
    select: { id: true, user: { select: { name: true, email: true } } },
  });
}
export async function configureWorkflow(ctx: Context, campaignId: string, input: unknown) {
  const { reviewerId } = z
    .object({ reviewerId: z.string().min(1) })
    .strict()
    .parse(input);
  const organizationId = orgId(ctx);
  await owner(ctx, campaignId);
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId} FOR UPDATE`;
    await owner(ctx, campaignId, tx);
    if (!(await targets(ctx, campaignId, tx)).some((t) => t.id === reviewerId))
      throw new BadRequestException("Выберите действующего эксперта с назначениями в этой кампании");
    if (await tx.reportWorkflow.findUnique({ where: { campaignId } }))
      throw new ConflictException("Эксперт уже закреплён за этой кампанией");
    await tx.reportWorkflow.create({ data: { organizationId, campaignId, reviewerId } });
    await logReport(tx, ctx, "workflow_configured", campaignId, reviewerId);
    return { reviewerId };
  });
}

async function available(campaignId: string, tx: Tx = db) {
  const where = { campaignId, status: "approved", supersededAt: null };
  const [individual, team] = await Promise.all([
    tx.reportEdition.count({ where: { ...where, subjectKey: { startsWith: "person:" } } }),
    tx.reportEdition.count({ where: { ...where, subjectKey: "team" } }),
  ]);
  return { individual: individual > 0, team: team > 0 };
}

export async function grantOverview(ctx: Context, campaignId: string) {
  await owner(ctx, campaignId);
  const organizationId = orgId(ctx);
  const [experts, workflow, recipients, publications] = await Promise.all([
    targets(ctx, campaignId),
    db.reportWorkflow.findFirst({ where: { campaignId, organizationId } }),
    db.reportGrant.findMany({
      where: { campaignId, organizationId },
      include: { member: { select: { user: { select: { name: true, email: true, id: true } } } } },
      orderBy: { updatedAt: "desc" },
    }),
    available(campaignId),
  ]);
  const actors = new Map(recipients.map((g) => [g.member.user.id, g.member.user.name]));
  const activities = actors.size
    ? await db.auditLog.findMany({
        where: {
          organizationId,
          actorId: { in: [...actors.keys()] },
          OR: [
            { action: "report.customer_login" },
            {
              action: { in: ["report.opened", "report.pdf"] },
              detail: { path: ["campaignId"], equals: campaignId },
            },
          ],
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      })
    : [];
  return {
    experts: experts.map((e) => ({ id: e.id, ...e.user })),
    reviewerId: workflow?.reviewerId || null,
    available: publications,
    recipients: recipients.map(({ member, ...g }) => ({
      membershipId: g.membershipId,
      name: member.user.name,
      email: member.user.email,
      writtenReference: g.writtenReference,
      revokedAt: g.revokedAt,
      individual: g.individual,
      team: g.team,
      risks: g.risks,
      manager: g.manager,
    })),
    events: activities.map((row) => ({
      actor: actors.get(row.actorId!),
      action: row.action,
      createdAt: row.createdAt,
      title: (row.detail as { title?: string } | null)?.title || "",
    })),
  };
}

const grantInput = z
  .object({
    name: z.string().trim().min(2).max(150),
    email: z
      .email()
      .max(254)
      .transform((s) => s.toLowerCase()),
    writtenReference: z.string().trim().min(4).max(400),
    individual: z.boolean(),
    team: z.boolean(),
    manager: z.boolean(),
    risks: z.boolean(),
  })
  .strict()
  .refine((d) => d.individual || d.team, "Выберите хотя бы один вид отчётов");

export async function setGrant(ctx: Context, campaignId: string, input: unknown) {
  await owner(ctx, campaignId);
  const { name, email, ...rights } = grantInput.parse(input);
  const organizationId = orgId(ctx);
  const password = "Af!" + randomBytes(20).toString("base64url");
  const hashed = await hashPassword(password);
  return db.$transaction(async (tx) => {
    await lockWorkflow(tx, ctx, campaignId);
    await owner(ctx, campaignId, tx);
    const a = await available(campaignId, tx);
    if ((rights.individual && !a.individual) || (rights.team && !a.team))
      throw new BadRequestException("Сначала эксперт должен утвердить отчёт каждого выбранного вида");
    const existing = await tx.user.findUnique({ where: { email }, include: { memberships: true } });
    let membershipId: string;
    if (existing) {
      const member = existing.memberships[0];
      if (
        existing.platformAdmin ||
        existing.demoOnly ||
        existing.memberships.length !== 1 ||
        member.role !== "customer" ||
        member.organizationId !== organizationId ||
        member.status !== "active" ||
        existing.name !== name
      )
        throw new ConflictException("Укажите отдельную почту заказчика или проверьте имя получателя");
      membershipId = member.id;
    } else {
      const user = await tx.user.create({ data: { name, email, mustChangePassword: false, locale: "ru" } });
      await tx.account.create({
        data: {
          userId: user.id,
          accountId: user.id,
          providerId: "credential",
          password: hashed,
        },
      });
      const member = await tx.membership.create({
        data: {
          organizationId,
          userId: user.id,
          role: "customer",
          category: "Заказчик",
          unit: "",
        },
      });
      membershipId = member.id;
    }
    await tx.reportGrant.upsert({
      where: { campaignId_membershipId: { campaignId, membershipId } },
      create: { ...rights, organizationId, campaignId, membershipId },
      update: { ...rights, revokedAt: null },
    });
    await logReport(tx, ctx, "access_granted", campaignId, membershipId, rights);
    return { membershipId, email, ...(existing ? {} : { password }) };
  });
}

export async function revokeGrant(ctx: Context, campaignId: string, membershipId: string) {
  await owner(ctx, campaignId);
  const organizationId = orgId(ctx);
  return db.$transaction(async (tx) => {
    await lockWorkflow(tx, ctx, campaignId);
    const grant = await tx.reportGrant.findFirst({
      where: { campaignId, membershipId, organizationId, revokedAt: null, member: { role: "customer" } },
      select: { member: { select: { userId: true } } },
    });
    if (!grant) throw denied();
    await tx.reportGrant.update({
      where: { campaignId_membershipId: { campaignId, membershipId } },
      data: { revokedAt: new Date() },
    });
    await tx.session.deleteMany({ where: { userId: grant.member.userId } });
    await logReport(tx, ctx, "access_revoked", campaignId, membershipId);
    return { revoked: true };
  });
}
