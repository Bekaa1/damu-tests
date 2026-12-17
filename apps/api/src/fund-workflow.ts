import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma, type ReportEdition } from "@prisma/client";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { ReportDocument, EditionText, ImportSummary } from "../../../packages/core/report-edition";
import { HOLDING_COMPETENCIES, holdingProfile } from "../../../packages/core/holding";
import { usableAttempt } from "../../../packages/core/result-validity";
import { orgId, type Context } from "./access";
import { db, json } from "./db";
import { digest, decisionView } from "./report-evidence";
import { withParticipantWriteFence } from "./participant-write";
import { readFundWorkbook, reportCode, type FundSettings, type Values } from "./fund-import";
import {
  complete,
  individualDocument,
  profileFor,
  teamDocument,
  hasKpi,
  type FundPerson,
  type FundScore,
} from "./fund-report";
import { projectDocument } from "./publication-document";

type Tx = Prisma.TransactionClient;
type Scope = { organizationId: string; campaignId: string; reviewerId: string };
type Workbook = Awaited<ReturnType<typeof readFundWorkbook>>;
type State = { people: FundPerson[]; settings: FundSettings; revision: number };
type Draft = {
  subjectKey: string;
  participantIds: string[];
  document: ReportDocument;
  sourceHash: string;
  version: number;
};
type Latest = Pick<ReportEdition, "sourceHash" | "version" | "subjectKey" | "participantIds">;
const stale = () =>
  new ConflictException("Изменились исходные данные. Обновите страницу и проверьте состав отчётов ещё раз.");
const deny = () => new ForbiddenException("Для этой операции нужен назначенный эксперт кампании.");
const ordinary = (s: Scope) => ({ campaignId: s.campaignId, organizationId: s.organizationId });
const peopleIds = (p: FundPerson[]) => p.map((x) => x.id).sort();
function scope(ctx: Context, campaignId: string): Scope {
  if (
    ctx.role !== "expert" ||
    ctx.member?.role !== "expert" ||
    ctx.member.status !== "active" ||
    ctx.member.userId !== ctx.user.id ||
    ctx.user.platformAdmin ||
    ctx.user.demoOnly ||
    ctx.member.organizationId !== orgId(ctx)
  )
    throw deny();
  return { campaignId, organizationId: orgId(ctx), reviewerId: ctx.member.id };
}
async function check(s: Scope, tx: Tx, init = false) {
  const row = await tx.reportWorkflow.findFirst({
    where: {
      ...s,
      campaign: { organization: { status: "active", purpose: { not: "pilot" } } },
      reviewer: { role: "expert", status: "active", user: { platformAdmin: false, demoOnly: false } },
    },
  });
  if (!row || init !== (row.fundSettings === null)) throw deny();
  return row;
}
async function lock(tx: Tx, s: Scope) {
  const rows = await tx.$queryRaw<
    { campaignId: string }[]
  >`SELECT "campaignId" FROM report_workflows WHERE "campaignId"=${s.campaignId} AND "organizationId"=${s.organizationId} AND "reviewerId"=${s.reviewerId} FOR UPDATE`;
  if (!rows.length) throw deny();
}
async function rosterIds(s: Scope, tx: Tx) {
  const tasks = await tx.testAssignment.findMany({
    where: {
      ...ordinary(s),
      membership: { role: "employee", status: "active", user: { platformAdmin: false } },
    },
    select: { membershipId: true, expertId: true, assessorIds: true },
  });
  const inScope = new Map<string, boolean>();
  for (const a of tasks)
    inScope.set(
      a.membershipId,
      inScope.get(a.membershipId) !== false &&
        (a.expertId === s.reviewerId || a.assessorIds.includes(s.reviewerId)),
    );
  const ids = [...inScope]
    .filter(([, ok]) => ok)
    .map(([id]) => id)
    .sort();
  if (ids.length < 5)
    throw new BadRequestException("Для отчётности по форме Фонда нужны минимум пять назначенных участников.");
  return ids;
}
export async function fundIds(ctx: Context, campaignId: string) {
  const s = scope(ctx, campaignId);
  await check(s, db);
  return rosterIds(s, db);
}
async function load(s: Scope, tx: Tx, ids: string[]): Promise<State> {
  const workflow = await check(s, tx);
  if (!isDeepStrictEqual(ids, await rosterIds(s, tx))) throw stale();
  const filter = { ...ordinary(s), membershipId: { in: ids } };
  const people = await tx.membership.findMany({
    where: { organizationId: s.organizationId, id: { in: ids }, role: "employee", status: "active" },
    select: {
      id: true,
      position: true,
      unit: true,
      block: true,
      profileRow: true,
      user: { select: { name: true } },
    },
    orderBy: { id: "asc" },
  });
  if (people.length !== ids.length) throw stale();
  const entries = new Map(
    (await tx.fundEntry.findMany({ where: filter })).map((row) => [row.membershipId, row]),
  );
  const decisions = new Map(
    (await tx.teamDecision.findMany({ where: filter })).map((row) => [row.membershipId, row]),
  );
  const oral = new Map(
    (
      await tx.interviewAssignment.findMany({
        where: filter,
        select: { membershipId: true, completedAt: true },
      })
    ).map((row) => [row.membershipId, row.completedAt]),
  );
  const assignments = await tx.testAssignment.findMany({
    where: filter,
    orderBy: { testVersionId: "asc" },
    select: {
      testVersionId: true,
      testVersion: { select: { testId: true } },
      membershipId: true,
      attempts: {
        orderBy: { attemptNumber: "desc" },
        take: 1,
        select: {
          status: true,
          submittedAt: true,
          departures: true,
          awayMs: true,
          results: {
            take: 1,
            orderBy: { createdAt: "desc" },
            select: { id: true, scoringKeyId: true, result: true },
          },
        },
      },
    },
  });
  return {
    settings: workflow.fundSettings as unknown as FundSettings,
    revision: workflow.fundRevision,
    people: people.map((p) => {
      const entry = entries.get(p.id);
      const tests = assignments
        .filter((a) => a.membershipId === p.id)
        .map((a) => {
          const attempt = a.attempts[0],
            r = attempt?.results[0];
          return {
            id: a.testVersion.testId,
            score: usableAttempt(attempt) ? (r.result as FundScore) : null,
            finished: attempt?.submittedAt?.toISOString() ?? null,
            departures: attempt?.departures || 0,
            awayMs: attempt?.awayMs || 0,
            resultId: r?.id,
            versionId: a.testVersionId,
            keyId: r?.scoringKeyId,
          };
        });
      if (new Set(tests.map((t) => t.id)).size !== tests.length)
        throw new BadRequestException("В кампании есть две версии одной методики. Проверьте назначения.");
      return {
        id: p.id,
        name: p.user.name,
        position: p.position,
        unit: p.unit,
        block: p.block || entry?.rosterBlock || null,
        profileRow: p.profileRow,
        oralAt: oral.get(p.id)?.toISOString() ?? null,
        writtenAt: entry?.writtenAt?.toISOString() ?? null,
        fields: (entry?.fields || {}) as Values,
        tests,
        decision: decisionView(
          tests.map((v) => ({
            testId: v.id,
            testVersionId: v.versionId,
            resultId: v.resultId,
            score: v.score,
          })),
          decisions.get(p.id),
          true,
        ),
      };
    }),
  };
}
function fingerprint(item: unknown): string {
  // PostgreSQL jsonb does not preserve object key order.
  return digest(
    JSON.stringify(item, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : v,
    ),
  );
}
function individual(state: State, p: FundPerson, prev?: Latest): Draft {
  const document = individualDocument(p, state.people, state.settings);
  const sourceHash = fingerprint({
    document,
    member: p.id,
    decision: p.decision,
    tests: p.tests,
    fields: p.fields,
    targets: state.settings.targets,
  });
  return {
    participantIds: [p.id],
    subjectKey: "person:" + p.id,
    version: (prev?.version || 0) + 1,
    sourceHash,
    document,
  };
}
function build(state: State, latest: Map<string, Latest>) {
  const individualDrafts = state.people.map((p) => individual(state, p, latest.get("person:" + p.id)));
  const document = teamDocument(state.people, state.settings);
  const team: Draft = {
    subjectKey: "team",
    document,
    participantIds: peopleIds(state.people),
    version: (latest.get("team")?.version || 0) + 1,
    sourceHash: fingerprint({
      document,
      settings: state.settings,
      inputs: individualDrafts.map((d) => d.sourceHash),
    }),
  };
  return [...individualDrafts, team];
}
async function history(s: Scope, tx: Tx) {
  const list = await tx.reportEdition.findMany({
    where: ordinary(s),
    select: { subjectKey: true, version: true, sourceHash: true, participantIds: true },
    orderBy: { version: "asc" },
  });
  return new Map(list.map((x) => [x.subjectKey, x]));
}
function changed(d: Draft, prev?: Latest) {
  return d.sourceHash !== prev?.sourceHash || !isDeepStrictEqual(d.participantIds, prev.participantIds);
}
async function event(
  tx: Tx,
  s: Scope,
  actorId: string | null,
  action: string,
  detail: object,
  entityId = s.campaignId,
) {
  await tx.auditLog.create({
    data: {
      organizationId: s.organizationId,
      actorId,
      action: "report." + action,
      entityId,
      detail: json({ campaignId: s.campaignId, ...detail }),
    },
  });
}
async function revision(tx: Tx, s: Scope, state: State) {
  const updated = await tx.reportWorkflow.updateMany({
    where: { ...s, fundRevision: state.revision },
    data: { fundRevision: { increment: 1 }, fundSettings: json(state.settings) },
  });
  if (updated.count !== 1) throw stale();
}
async function storeFields(tx: Tx, s: Scope, p: FundPerson) {
  const fields = json(p.fields);
  await tx.fundEntry.upsert({
    where: { campaignId_membershipId: { campaignId: s.campaignId, membershipId: p.id } },
    create: { ...ordinary(s), membershipId: p.id, fields },
    update: { fields },
  });
}
async function bulk(
  tx: Tx,
  s: Scope,
  state: State,
  actorId: string | null,
  w: Workbook | null,
  apply?: string,
) {
  const before = await history(s, tx);
  let edits = 0,
    changedRows: FundPerson[] = [];
  for (const p of state.people) {
    const patch = w?.rows.get(p.id) || {};
    const changes = Object.keys(patch).filter((key) => p.fields[key] !== patch[key]);
    if (changes.length) {
      edits += changes.length;
      p.fields = { ...p.fields, ...patch };
      changedRows.push(p);
    }
  }
  const teamChanges = Object.keys(w?.team || {}).filter((k) => state.settings.team[k] !== w!.team[k]).length;
  const targets = Object.keys(w?.targets || {}).filter(
    (k) => !isDeepStrictEqual(state.settings.targets[k], w!.targets[k]),
  ).length;
  state.settings = {
    team: { ...state.settings.team, ...w?.team },
    targets: { ...state.settings.targets, ...w?.targets },
  };
  const drafts = build(state, before).filter((d) => changed(d, before.get(d.subjectKey)));
  const summary: ImportSummary = {
    matched: w?.rows.size || 0,
    changed: changedRows.length,
    edits,
    teamChanges,
    targets,
    individual: drafts.filter((d) => d.subjectKey !== "team").length,
    team: drafts.some((d) => d.subjectKey === "team"),
    missingScores: state.people.filter((p) => HOLDING_COMPETENCIES.some((c) => !p.fields[c.id])).length,
    missingKpi: state.people.filter((p) => !hasKpi(p.fields.kpi)).length,
    missingProfiles: state.people.filter((p) => !p.profileRow).length,
    completed: state.people.filter(complete).length,
    fingerprint: fingerprint({
      s,
      revision: state.revision,
      versions: drafts.map((d) => [d.subjectKey, d.version, d.sourceHash]),
      entries: changedRows.map((p) => [p.id, p.fields]),
      team: state.settings,
    }),
  };
  if (apply === undefined) return summary;
  if (actorId !== null && summary.fingerprint !== apply) throw stale();
  if (!drafts.length && !edits && !teamChanges && !targets) return summary;
  for (const p of changedRows) await storeFields(tx, s, p);
  await revision(tx, s, state);
  const data = drafts.map((d) => ({
    ...ordinary(s),
    ...d,
    document: json(d.document),
    createdBy: actorId ? s.reviewerId : "system-report-lifecycle",
  }));
  // Keep the team version last, using exactly the same input snapshot.
  const personal = data.filter((d) => d.subjectKey !== "team");
  if (personal.length) await tx.reportEdition.createMany({ data: personal });
  const team = data.find((d) => d.subjectKey === "team");
  if (team) await tx.reportEdition.create({ data: team });
  await event(tx, s, actorId, w ? "fund_imported" : "fund_drafts_built", {
    ...summary,
    revision: state.revision + 1,
  });
  return summary;
}
const body = z
  .object({
    intent: z.enum(["preview", "apply"]),
    revision: z.number().int().min(0),
    file: z
      .string()
      .max(5_592_408)
      .regex(/^[a-zA-Z0-9+/]+=*$/)
      .optional(),
    fingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .strict();
export async function importFund(ctx: Context, campaignId: string, input: unknown) {
  const data = body.parse(input);
  if (data.intent === "apply" && !data.fingerprint)
    throw new BadRequestException("Сначала проверьте изменения.");
  const s = scope(ctx, campaignId),
    ids = await fundIds(ctx, campaignId);
  // Parse outside the write fence. Validate against the fresh roster again inside it.
  const identities = await db.membership.findMany({
    where: { organizationId: s.organizationId, id: { in: ids } },
    select: { id: true, user: { select: { name: true } } },
  });
  const prior = new Map(
    (await db.fundEntry.findMany({ where: { ...ordinary(s), membershipId: { in: ids } } })).map((x) => [
      x.membershipId,
      x.fields as Values,
    ]),
  );
  const people = identities.map((p) => ({ id: p.id, name: p.user.name, fields: prior.get(p.id) || {} }));
  const book = data.file ? await readFundWorkbook(Buffer.from(data.file, "base64"), people) : null;
  return withParticipantWriteFence(s.organizationId, ids, async (tx) => {
    await lock(tx, s);
    const state = await load(s, tx, ids);
    if (
      state.revision !== data.revision ||
      state.people.some((p) => people.find((x) => x.id === p.id)?.name !== p.name)
    )
      throw stale();
    return bulk(tx, s, state, ctx.user.id, book, data.intent === "apply" ? data.fingerprint : undefined);
  });
}
export async function saveFundEdition(
  ctx: Context,
  campaignId: string,
  member: string | null,
  text: EditionText,
  version: number,
) {
  const s = scope(ctx, campaignId),
    ids = await fundIds(ctx, campaignId);
  return withParticipantWriteFence(s.organizationId, ids, async (tx) => {
    await lock(tx, s);
    const state = await load(s, tx, ids);
    const p = member ? state.people.find((x) => x.id === member) : null;
    if (member && !p) throw deny();
    if (p) {
      p.fields = { ...p.fields, ...text };
      await storeFields(tx, s, p);
    } else state.settings.team = { ...state.settings.team, ...text };
    const prev = await history(s, tx);
    const key = member ? "person:" + member : "team";
    const rows = build(state, prev);
    if (!member && rows.some((d) => d.subjectKey !== "team" && changed(d, prev.get(d.subjectKey))))
      throw new ConflictException("Сначала обновите индивидуальные отчёты кнопкой «Проверить и обновить».");
    const d = rows.find((d) => d.subjectKey === key)!;
    if (d.version !== version + 1) throw stale();
    await revision(tx, s, state);
    const row = await tx.reportEdition.create({
      data: { ...ordinary(s), ...d, document: json(d.document), createdBy: s.reviewerId },
      select: {
        id: true,
        version: true,
        subjectKey: true,
        createdAt: true,
        status: true,
        approvedAt: true,
        supersededAt: true,
      },
    });
    await event(tx, s, ctx.user.id, "draft_created", { version: row.version }, row.id);
    return row;
  });
}
export async function requireCurrentFundEdition(ctx: Context, row: ReportEdition, tx: Tx, ids: string[]) {
  const s = scope(ctx, row.campaignId);
  const state = await load(s, tx, ids);
  const prev = await history(s, tx);
  const rows = build(state, prev);
  const draft = rows.find((d) => d.subjectKey === row.subjectKey);
  if (
    !draft ||
    changed(draft, row) ||
    !isDeepStrictEqual(draft.document, projectDocument(row.document, { manager: true, risks: true }))
  )
    throw stale();
  if (
    row.subjectKey === "team" &&
    rows.some((d) => d.subjectKey !== "team" && changed(d, prev.get(d.subjectKey)))
  )
    throw stale();
}

// Explicit operator bootstrap. Not exposed through any controller. No credentials, approvals,
// grants, assessment values or expert prose can be supplied by this path.
const setup = z
  .object({
    organizationId: z.string().min(1),
    campaignId: z.string().min(1),
    reviewerId: z.string().min(1),
    roster: z
      .array(
        z
          .object({
            code: z.string().regex(/^AF-[A-F0-9]{10}$/),
            profileRow: z.number().int().min(1).max(65).nullable(),
            block: z.enum(["ГО", "РФ"]).nullable(),
            writtenAt: z.string().datetime({ offset: true }).nullable(),
          })
          .strict(),
      )
      .min(5)
      .max(500),
  })
  .strict();
export async function initializeFundCampaign(payload: unknown, dryRun = true) {
  const { roster, ...s } = setup.parse(payload);
  await check(s, db, true);
  const ids = await rosterIds(s, db),
    byCode = new Map(roster.map((item) => [item.code, item]));
  const bound = roster.flatMap((x) => (x.profileRow ? [x.profileRow] : []));
  if (
    byCode.size !== roster.length ||
    ids.length !== roster.length ||
    new Set(ids.map(reportCode)).size !== ids.length ||
    ids.some((id) => !byCode.has(reportCode(id))) ||
    new Set(bound).size !== bound.length
  )
    throw stale();
  const stop = "fund-init-rollback";
  let summary: ImportSummary | undefined;
  try {
    return await withParticipantWriteFence(s.organizationId, ids, async (tx) => {
      await lock(tx, s);
      await check(s, tx, true);
      if (
        (await tx.reportGrant.count({ where: ordinary(s) })) ||
        (await tx.reportEdition.count({ where: ordinary(s) })) ||
        (await tx.fundEntry.count({ where: ordinary(s) }))
      )
        throw stale();
      await tx.reportWorkflow.update({
        where: { campaignId: s.campaignId },
        data: { fundSettings: { team: {}, targets: {} } },
      });
      const state = await load(s, tx, ids);
      for (const person of state.people) {
        const plan = byCode.get(reportCode(person.id))!;
        if (
          (person.profileRow && person.profileRow !== plan.profileRow) ||
          (person.block && plan.block && plan.block !== person.block)
        )
          throw stale();
        if (plan.profileRow !== null && plan.profileRow !== person.profileRow) {
          const profile = holdingProfile(plan.profileRow);
          if (!profile || profileFor({ ...person, profileRow: plan.profileRow }) !== profile)
            throw new BadRequestException("Сверьте критичность и должность по коду " + plan.code);
          const write = await tx.membership.updateMany({
            where: {
              id: person.id,
              organizationId: s.organizationId,
              role: "employee",
              status: "active",
              profileRow: null,
              position: person.position,
              unit: person.unit,
              block: profile.block,
              targetLevelModel: profile.targetLevelModel,
            },
            data: { profileRow: plan.profileRow },
          });
          if (write.count !== 1) throw stale();
          await event(
            tx,
            s,
            null,
            "profile_mapped",
            { profileRow: plan.profileRow, source: "holding-2026-11-21" },
            person.id,
          );
        }
      }
      await tx.fundEntry.createMany({
        data: state.people.map((p) => {
          const entry = byCode.get(reportCode(p.id))!;
          return {
            ...ordinary(s),
            membershipId: p.id,
            fields: {},
            writtenAt: entry.writtenAt ? new Date(entry.writtenAt) : null,
            rosterBlock: p.block ? null : entry.block,
          };
        }),
      });
      const loaded = await load(s, tx, ids);
      summary = await bulk(tx, s, loaded, null, null, "init");
      if (summary.individual !== ids.length || !summary.team) throw stale();
      await event(tx, s, null, "fund_initialized", {
        profiles: bound.length,
        respondents: loaded.people.filter((p) => p.writtenAt).length,
        reviewerId: s.reviewerId,
      });
      if (dryRun) throw new Error(stop);
      return summary;
    });
  } catch (e) {
    if (dryRun && e instanceof Error && e.message === stop && summary) return summary;
    throw e;
  }
}
