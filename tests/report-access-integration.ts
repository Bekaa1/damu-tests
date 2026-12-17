// Run against a local, seeded demo DB and API only: npx tsx tests/report-access-integration.ts
import "dotenv/config";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { hashPassword } from "better-auth/crypto";
import { db } from "../apps/api/src/db";
import { blankText } from "../packages/core/report-edition";

const origin = process.env.APP_URL!;
const api = process.env.API_INTERNAL_URL || "http://127.0.0.1:4000";
for (const url of [origin, api, process.env.DATABASE_URL!])
  assert(
    ["localhost", "127.0.0.1"].includes(new URL(url).hostname),
    "Use an isolated local database and API",
  );
assert.equal(process.env.DEMO_MODE, "true");
const run = randomBytes(6).toString("hex");
const password = randomBytes(18).toString("base64url");
const email = (who: string) => who + "." + run + "@example.invalid";
type Caller = (path: string, body?: object, status?: number, org?: string) => Promise<any>;

async function login(who: string, pass: string = password): Promise<Caller> {
  const result = await fetch(api + "/api/auth/sign-in/email", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email: email(who), password: pass }),
  });
  if (!result.ok)
    throw Error("Local login " + who + " returned " + result.status + ": " + (await result.text()));
  const cookie = result.headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
  return async (path, body, status = body ? 201 : 200, org) => {
    const response = await fetch(api + "/api" + path, {
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        ...(org ? { "x-organization-id": org } : {}),
      },
      method: body ? "POST" : "GET",
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status !== status) {
      const reason = response.status >= 400 ? (await response.text()).slice(0, 200) : "";
      throw Error(path + " returned " + response.status + " expected " + status + " " + reason);
    }
    if (response.headers.get("content-type")?.startsWith("application/pdf")) {
      assert.match(response.headers.get("content-disposition") || "", /attachment/);
      assert.match(response.headers.get("cache-control") || "", /no-store/);
      return Buffer.from(await response.arrayBuffer());
    }
    return response.json();
  };
}

const organizationId = "qa-" + run,
  campaignId = "campaign-" + run;
const access = "/report-access/" + campaignId,
  review = "/report-review/" + campaignId;
const dataPath = ".data/report-smoke";
async function fixture() {
  const hash = await hashPassword(password);
  await db.organization.create({
    data: { id: organizationId, name: "Даму", slug: organizationId, dataMode: "synthetic", matrixConfig: {} },
  });
  await db.campaign.create({
    data: {
      id: campaignId,
      organizationId,
      name: "Проверка отчётов",
      endsAt: new Date(Date.now() + 86400000),
    },
  });
  async function add(who: string, role: string, name: string, platformAdmin = false) {
    const user = await db.user.create({
      data: { name, email: email(who), emailVerified: true, mustChangePassword: false, platformAdmin },
    });
    await db.account.create({
      data: { userId: user.id, accountId: user.id, providerId: "credential", password: hash },
    });
    return db.membership.create({
      data: {
        organizationId,
        role,
        userId: user.id,
        position: "Директор департамента",
        unit: "Головной офис",
      },
    });
  }
  const owner = await add("owner", "admin", "Владелец платформы", true);
  const expert = await add("expert", "expert", "Тестовый эксперт");
  const other = await add("other", "expert", "Другой эксперт");
  await add("admin", "admin", "Администратор");
  const versions = await db.testVersion.findMany({
    where: {
      id: {
        in: ["verbal-v2", "numerical-v2", "logical-v2", "personality-v2", "motivation-v2", "situations-v2"],
      },
    },
  });
  assert.equal(versions.length, 6, "Run npm run db:seed first");
  const members: string[] = [];
  const maxima: Record<string, number> = { verbal: 30, numerical: 18, logical: 24, situations: 28 };
  for (let i = 0; i < 9; i++) {
    const m = await add("person" + i, "employee", i === 0 ? "Участник Первый" : "Участник " + (i + 1));
    members.push(m.id);
    for (const v of versions) {
      const a = await db.testAssignment.create({
        data: {
          organizationId,
          campaignId,
          membershipId: m.id,
          testVersionId: v.id,
          expertId: i === 8 ? other.id : expert.id,
        },
      });
      const insufficient = i === 7 && v.testId === "logical";
      const scoringKeyId = v.testId + "-key-v2";
      const attempt = await db.testAttempt.create({
        data: {
          organizationId,
          assignmentId: a.id,
          language: "ru",
          status: insufficient ? "retry_required" : "completed",
          scoringKeyId,
          submittedAt: new Date(),
        },
      });
      const maximum = maxima[v.testId];
      const scales = Object.fromEntries(
        (v.testId === "personality" ? ["A", "E", "O", "C", "N"] : ["M1", "M2", "M3", "M4", "M5", "M6"]).map(
          (s, j) => [s, { min: 1, max: 5, mean: 2 + j * 0.4, name: { ru: "Шкала " + s } }],
        ),
      );
      const result = {
        validity: { policy: "2026-11-19", eligible: !insufficient },
        excluded: insufficient,
        details: { raw: "NOT_PUBLIC_RAW_ANSWERS" },
        qualityFlags: i === 0 && v.testId === "personality" ? ["too_fast", "straightlining"] : [],
        responseQuality: { fastAnswers: 40, timedAnswers: 126, longestRun: 29 },
        ...(maximum ? { maximum, total: v.testId === "logical" ? 20 : maximum - 2 } : { scales }),
      };
      await db.testResult.create({ data: { organizationId, attemptId: attempt.id, scoringKeyId, result } });
    }
  }
  return { owner, expert, other, members };
}

async function runTests() {
  const { expert, members } = await fixture();
  const [operator, reviewer, other, admin] = await Promise.all(
    ["owner", "expert", "other", "admin"].map((s) => login(s)),
  );
  const init = { reviewerId: expert.id };
  await admin(access + "/configure", init, 403);
  await operator(access + "/configure", init);
  await operator(access + "/configure", init, 409);
  for (const caller of [operator, admin, other]) await caller(review, undefined, 403);
  const before = await reviewer(review);
  assert.equal(before.people.length, 8);
  const person = before.people.find((p: any) => p.id === members[0]);
  assert.equal(person.decision.state, "pending");
  assert.equal(person.evidence[0].longestRun, 29);
  assert(!JSON.stringify(before).includes("NOT_PUBLIC_RAW_ANSWERS"));
  const grant = {
    name: "Получатель отчёта",
    email: email("customer"),
    individual: true,
    team: false,
    risks: false,
    manager: false,
    writtenReference: "Письмо от 17 декабря",
  };
  await operator(access + "/grants", grant, 400);
  const draft = (membershipId: string | null, previousVersion = 0) => ({
    membershipId,
    previousVersion,
    text: {
      ...blankText,
      conclusion: "Заключение эксперта. Проверка версии " + (previousVersion + 1) + ".",
      recommendations: "Задайте срок следующей проверки.",
      risks: "RESTRICTED-RISK",
      manager: "RESTRICTED-MANAGER",
    },
  });
  const editions = review + "/editions";
  const start = await reviewer(editions, draft(null));
  assert.match(JSON.stringify(await reviewer(editions + "/" + start.id)), /В статистике — 7/);
  await reviewer(editions, draft(members[7]), 400);
  await reviewer(editions, draft(members[8]), 403);
  const decide = review + "/decisions/" + person.id;
  const choice = {
    excluded: true,
    rule: "series",
    reason: "Проверено экспертом",
    hidePersonality: true,
    evidenceKey: person.evidenceKey,
    revision: 0,
  };
  await reviewer(decide, { ...choice, reason: " " }, 400);
  await other(decide, choice, 403);
  await reviewer(decide, choice);
  await reviewer(decide, choice, 409);
  await reviewer(editions + "/" + start.id, { action: "submit" }, 409);
  const personAfter = (await reviewer(review)).people.find((p: any) => p.id === person.id);
  assert.equal(personAfter.decision.state, "excluded");
  assert.deepEqual(person.evidence, personAfter.evidence);
  const team = await reviewer(editions, draft(null, 1));
  const facts = JSON.stringify(await reviewer(editions + "/" + team.id));
  assert.match(facts, /В статистике — 6/);
  assert.match(facts, /серии одинаковых ответов/);
  assert(!facts.includes(person.name));
  const first = await reviewer(editions, draft(person.id));
  const firstPath = editions + "/" + first.id;
  await reviewer(firstPath, { action: "approve" }, 409);
  await reviewer(firstPath, { action: "submit" });
  for (const caller of [other, admin, operator]) await caller(firstPath, { action: "approve" }, 403);
  await reviewer(firstPath, { action: "approve" });
  await operator(access + "/grants", { ...grant, writtenReference: "" }, 400);
  await operator(access + "/grants", { ...grant, email: email("admin") }, 409);
  const created = await operator(access + "/grants", grant);
  await admin("/people/" + created.membershipId + "/reset-password", {}, 403);
  await admin("/people/" + expert.id + "/reset-password", {}, 403);
  const viewer = await login("customer", created.password);
  const client = "/client-reports",
    url = client + "/" + first.id;
  const session = await viewer("/me");
  assert.equal(session.role, "customer");
  assert(!session.organization.matrixConfig && !session.video && !session.member.consentAt);
  for (const path of [
    "/people",
    "/campaigns",
    "/generated-reports",
    "/platform/tests/verbal",
    "/video",
    "/interviews",
    "/tests",
    "/platform/ai",
    access,
    review,
  ])
    await viewer(path, undefined, 403);
  await viewer(editions, draft(person.id), 403);
  await viewer(client, undefined, 403, "demo-organization");
  const listed = await viewer(client);
  assert.equal(listed.length, 1);
  assert(!JSON.stringify(listed).includes("RESTRICTED"));
  const preview = await viewer(url);
  assert.equal(preview.version, 1);
  assert.match(JSON.stringify(preview), /Профиль не интерпретируется/);
  assert.match(JSON.stringify(preview), /Серии одинаковых ответов/);
  assert(
    !JSON.stringify(preview).match(
      /RESTRICTED|NOT_PUBLIC|qualityFlags|scoringKey|Проверено экспертом|Шкала А/,
    ),
  );
  const pdf = await viewer(url + "/pdf");
  assert.equal(pdf.toString("ascii", 0, 4), "%PDF");
  const update = await operator(access + "/grants", { ...grant, risks: true });
  assert(!update.password);
  const withRisk = await viewer(url);
  assert.equal(withRisk.document.text.risks, "RESTRICTED-RISK");
  assert(!("manager" in withRisk.document.text));
  await operator(access + "/grants", { ...grant, manager: true });
  const withManager = await viewer(url);
  assert.equal(withManager.document.text.manager, "RESTRICTED-MANAGER");
  assert(!("risks" in withManager.document.text));
  const managerPdf = await viewer(url + "/pdf");
  const second = await reviewer(editions, draft(person.id, 1));
  const secondUrl = client + "/" + second.id;
  await viewer(secondUrl, undefined, 403);
  await viewer(secondUrl + "/pdf", undefined, 403);
  assert.equal((await viewer(client))[0].id, first.id);
  await reviewer(editions + "/" + second.id, { action: "submit" });
  await viewer(secondUrl, undefined, 403);
  await reviewer(editions + "/" + second.id, { action: "approve" });
  assert.equal((await viewer(client))[0].id, second.id);
  await viewer(url, undefined, 403);
  await viewer(url + "/pdf", undefined, 403);
  await reviewer(editions + "/" + team.id, { action: "submit" });
  await reviewer(editions + "/" + team.id, { action: "approve" });
  await viewer(client + "/" + team.id, undefined, 403);
  await operator(access + "/grants", { ...grant, team: true, individual: false });
  assert.equal((await viewer(client))[0].id, team.id);
  await viewer(secondUrl, undefined, 403);
  const teamPdf = await viewer(client + "/" + team.id + "/pdf");
  for (const action of [
    "report.customer_login",
    "report.opened",
    "report.pdf",
    "report.team_decision",
    "report.edition_approved",
  ])
    assert(await db.auditLog.count({ where: { organizationId, action } }), action);
  await operator(access + "/grants/" + created.membershipId + "/revoke", {});
  await viewer(client, undefined, 401);
  const revoked = await login("customer", created.password);
  assert.equal((await revoked(client)).length, 0);
  await revoked(client + "/" + team.id + "/pdf", undefined, 403);
  await reviewer(decide, {
    ...choice,
    excluded: false,
    hidePersonality: false,
    revision: 1,
    reason: "Повторная проверка",
  });
  assert.equal(
    (await reviewer(review)).people.find((p: any) => p.id === person.id).decision.state,
    "included",
  );
  assert.equal(await db.reportEdition.count({ where: { organizationId, status: "approved" } }), 3);
  if (process.env.KEEP_REPORT_FIXTURE === "1") {
    await operator(access + "/grants", { ...grant, team: true });
    await mkdir(dataPath, { recursive: true });
    await writeFile(
      dataPath + "/fixture.json",
      JSON.stringify({
        expert: email("expert"),
        owner: email("owner"),
        admin: email("admin"),
        password,
        customer: grant.email,
        customerPassword: created.password,
        campaignId,
        organizationId,
        member: person.id,
      }),
    );
    for (const [name, bytes] of Object.entries({ basic: pdf, manager: managerPdf, team: teamPdf }))
      await writeFile(dataPath + "/" + name + ".pdf", bytes);
  }
  console.log(
    "PASS · decisions, assignment scope, immutable approval, role restrictions, web/PDF, audit, revocation",
  );
}
try {
  await runTests();
} finally {
  await db.$disconnect();
}
