import { describe, expect, it } from "vitest";
import type { TeamDecision } from "@prisma/client";
import { decisionView, evidenceKey } from "../apps/api/src/report-evidence";
import { excludedFromTeam, qualityEvidence, type TeamDecisionView } from "../packages/core/team-decision";
import type { ReportPerson, ReportSnapshot } from "../packages/core/reporting";
import { teamReportData } from "../packages/core/team-reporting";
import { privateAnalytics } from "../packages/core/analytics-privacy";
import { buildFrozenPayload } from "../packages/core/frozen-norms";
import {
  buildPublication,
  fileName,
  projectDocument,
  publicationHtml,
} from "../apps/api/src/publication-document";
import { blankText } from "../packages/core/report-edition";

const pending: TeamDecisionView = { state: "pending", revision: 0, inScope: true, hidePersonality: false };
const excluded: TeamDecisionView = { ...pending, state: "excluded", rule: "series", revision: 1 };
const sample = (i: number, decision?: TeamDecisionView): ReportPerson => ({
  id: "p" + i,
  name: "Имя " + i,
  unit: "Головной офис",
  position: "Директор",
  category: "Руководитель",
  total: 2,
  completed: 2,
  status: "completed",
  teamDecision: decision,
  observations: [],
  expert: null,
  results: [
    {
      testId: "logical",
      resultId: "r" + i,
      name: { ru: "Логика" },
      testVersionId: "v1",
      version: "1",
      scoringKeyId: "k",
      score: { total: 20, maximum: 24, details: { raw: "private_answers" } },
    },
    {
      testId: "personality",
      resultId: "p" + i,
      name: { ru: "Личность" },
      testVersionId: "v2",
      version: "1",
      scoringKeyId: "k2",
      score: {
        qualityFlags: ["straightlining", "too_fast"],
        responseQuality: { fastAnswers: 10, timedAnswers: 126, longestRun: 19 },
        scales: { A: { name: { ru: "Открытость" }, min: 1, max: 5, mean: 3.2 } },
      },
    },
  ],
});
const snapshot = (people: ReportPerson[]): ReportSnapshot => ({
  people,
  organization: { name: "Организация", matrixConfig: {} },
  campaign: { id: "c", name: "Кампания" },
});
const people = () => Array.from({ length: 7 }, (_, i) => sample(i, pending));

describe("Expert decisions in a configured campaign", () => {
  it("retains the prior eligibility rule only for historical or unconfigured snapshots", () => {
    expect(excludedFromTeam(sample(1))).toBe(true);
    const p = sample(1, pending);
    const original = structuredClone(p);
    expect(excludedFromTeam(p)).toBe(false);
    expect(qualityEvidence(p.results)[0]).toMatchObject({ fast: 10, longestRun: 19 });
    expect(p).toEqual(original);
    p.results[1].score.validity = { eligible: false };
    expect(excludedFromTeam(p)).toBe(true);
  });
  it("resets a changed result to pending, preserving concurrency information and ignoring row order", () => {
    const results = sample(1).results;
    const row = {
      evidenceKey: evidenceKey(results),
      excluded: true,
      rule: "series",
      revision: 2,
      hidePersonality: true,
    } as TeamDecision;
    expect(decisionView([...results].reverse(), row, true)).toMatchObject({ state: "excluded", revision: 2 });
    results[0].resultId = "a-retake";
    expect(decisionView(results, row, true)).toMatchObject({
      state: "pending",
      revision: 2,
      hidePersonality: false,
    });
  });
  it("suppresses an unreviewed instrument without excluding the person or their other tests", () => {
    const subjects = people();
    subjects[0].results[1].score.reviewRequired = true;
    subjects[1].teamDecision = { ...pending, hidePersonality: true };
    const data = teamReportData(snapshot(subjects), "ru");
    expect(data.passport.included).toBe(7);
    expect(data.methods.find((m) => m.testId === "logical")?.overall).toMatchObject({ n: 7 });
    expect(data.methods.find((m) => m.testId === "personality")?.overall).toMatchObject({ n: 5 });
    expect(JSON.stringify(buildPublication(snapshot([subjects[1]]), false, blankText))).not.toContain(
      "Открытость",
    );
  });
  it("uses one decision in team and individual editions and never discloses an under-five cohort", () => {
    const subjects = people();
    subjects[0].teamDecision = excluded;
    const data = teamReportData(snapshot(subjects), "ru");
    expect(data.passport).toMatchObject({ completed: 7, included: 6, excluded: 1 });
    expect(JSON.stringify(buildPublication(snapshot(subjects), true, blankText))).toContain(
      "серии одинаковых ответов",
    );
    expect(JSON.stringify(buildPublication(snapshot([subjects[0]]), false, blankText))).toContain(
      "Серии одинаковых ответов",
    );
    expect(() => buildPublication(snapshot(subjects.slice(0, 5)), true, blankText)).toThrow(/пяти/);
    const result = privateAnalytics(
      subjects.map((p) => ({ ...p, role: "employee" })),
      "unit",
    );
    expect(result.methods.every((m) => m.n === 6)).toBe(true);
    expect(result.methods.length).toBe(2);
  });
  it("uses explicit decisions for a new sample and does not change existing frozen tables", () => {
    const rows = people().flatMap((p, i) =>
      p.results.map((r) => ({
        ...r,
        membershipId: p.id,
        resultId: r.resultId!,
        scoringKeyId: r.scoringKeyId!,
        language: "ru",
        teamDecision: i === 0 ? excluded : p.teamDecision,
      })),
    );
    const frozen = buildFrozenPayload(rows);
    expect(frozen.metrics.map((m) => m.n)).toEqual([6, 6]);
    expect(buildFrozenPayload(rows.map((r) => ({ ...r, teamDecision: undefined }))).metrics).toHaveLength(0);
    expect(
      buildFrozenPayload(rows.map((r) => ({ ...r, teamDecision: pending }))).metrics.map((m) => m.n),
    ).toEqual([7, 7]);
    expect(frozen.metrics.map((m) => m.n)).toEqual([6, 6]);
  });
});

describe("Approved web and PDF projections", () => {
  const doc = buildPublication(snapshot([sample(0, pending)]), false, {
    conclusion: "Текст <script>alert(1)</script>",
    recommendations: "<b>текст</b>",
    risks: "risk_private",
    manager: "manager_private",
  });
  for (const risks of [true, false])
    for (const manager of [true, false]) {
      it("redacts on the server with risks=" + risks + ", manager=" + manager, () => {
        const projection = projectDocument(
          { ...doc, sourceKey: "key_private", observations: ["observation_private"] },
          { risks, manager },
        );
        const html = publicationHtml(projection, 1, new Date("2026-12-17T20:00:00Z"));
        for (const value of [JSON.stringify(projection), html]) {
          expect(value.includes("risk_private")).toBe(risks);
          expect(value.includes("manager_private")).toBe(manager);
          expect(value).not.toMatch(
            /key_private|observation_private|private_answers|too_fast|straightlining/,
          );
        }
        expect(html).not.toMatch(/<script>|<b>текст/);
        expect(html).toContain("20 из 24 (83,3%) · уровень 4");
      });
    }
  it("uses the Kazakhstan calendar date and strips separators from filenames", () => {
    expect(fileName("Даму", "Участник / Первый", false, new Date("2026-12-17T20:00:00Z"))).toBe(
      "Даму - Участник Первый - индивидуальный отчёт - 18.12.2026.pdf",
    );
  });
});
