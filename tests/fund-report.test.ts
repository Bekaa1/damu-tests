import { describe, expect, it } from "vitest";
import {
  complete,
  individualDocument,
  teamDocument,
  percentile,
  positionInMatrix,
  profileFor,
  type FundPerson,
} from "../apps/api/src/fund-report";
import { HOLDING_PROFILES } from "../packages/core/holding";
import { projectDocument, publicationHtml } from "../apps/api/src/publication-document";
import { type FundSettings } from "../apps/api/src/fund-import";

const config: FundSettings = {
  team: {},
  targets: { C1: { level: 4, confirmed: false, reference: "internal-only" } },
};
const data = (n = 12): FundPerson[] =>
  Array.from({ length: n }, (_, i) => ({
    id: "member" + i,
    name: "Участник №" + i,
    position: i < 6 ? "Директор" : i % 2 ? "Директор" : "Заместитель директора",
    unit: "Отдел",
    block: i < 6 ? "ГО" : "РФ",
    profileRow: null,
    fields: {},
    writtenAt: null,
    oralAt: null,
    decision: { revision: 0, hidePersonality: false, inScope: true, state: "pending" },
    tests: ["logical", "verbal", "numerical", "situations", "personality", "motivation"].map((id, k) => ({
      id,
      versionId: id,
      keyId: id + "-1",
      departures: 1,
      awayMs: 5000,
      finished: "2026-12-01T20:07:24.000Z",
      score:
        k < 4
          ? { maximum: [24, 30, 18, 28][k], total: [i < 6 ? 12 : 19, 20, 10, 28][k] }
          : {
              scales: Object.fromEntries(
                Array.from({ length: k === 4 ? 5 : 12 }, (_, j) => [
                  k === 4 ? "ACENO"[j] : String(j),
                  {
                    mean: k === 4 ? 4.54 : j <= 1 ? 4.5 : 2,
                    name: { ru: "Шкала " + (j + 1) },
                  },
                ]),
              ),
            },
    })),
  }));
const personal = (p: FundPerson[], i = 0) => individualDocument(p[i], p, config);
describe("Fund reports", () => {
  it("uses a midrank for ties, includes the participant and hides groups under five", () => {
    expect(percentile(4, [1, 4, 4, 5, 6])).toBe(40);
    expect(percentile(4, [1, 4, 4, 5])).toBeNull();
    expect(percentile(4, [1, 2, 3, 5, 6])).toBeNull();
    expect(percentile(4, [4, 4, 4, 4, 4, 4])).toBe(50);
  });
  it("compares only the same office, test version and key, keeping partially completed participants' valid tests", () => {
    const p = data();
    p[1].tests[0].score!.total = 11;
    p[5].tests[1].score = null;
    expect(complete(p[5])).toBe(false);
    const section = personal(p).sections.find((s) => s.chapter === "04")!;
    expect(section.table?.rows[2]).toEqual(["Абстрактно-логическое мышление", "2", "58", "6"]);
    expect(section.bars![2]).toMatchObject({ value: 12, max: 24, benchmark: 12 });
    expect(section.table?.rows[0][3]).toBe("5");
    p[1].tests[0].keyId = "old";
    p[3].tests[0].versionId = "old";
    expect(personal(p).sections.find((s) => s.chapter === "04")?.bars![2].benchmark).toBeNull();
    expect(personal(p, 6).sections.find((s) => s.chapter === "04")?.bars![2].benchmark).toBe(19);
  });
  it("does not classify the SJT, assign competencies, infer missing data or use self-selected motives", () => {
    const p = data(),
      doc = personal(p);
    expect(doc.sections.find((s) => s.chapter === "04")?.table?.rows).toHaveLength(3);
    const sjt = doc.sections.find((s) => s.heading === "Управленческие ситуации");
    expect(sjt?.lines.join(" ")).toContain("28 из 28");
    expect(sjt?.lines.join(" ")).not.toMatch(/уровень|процент|утвержд|C[1-8]/i);
    const summary = doc.sections.find((s) => s.chapter === "02")!;
    expect(summary.bars!.every((b) => b.value === null)).toBe(true);
    expect(summary.note).toMatch(/Предложение исполнителя/);
    const motives = doc.sections.find((s) => s.heading === "Мотивационный профиль")!.bars!;
    expect(motives).toHaveLength(12);
    expect(motives.slice(0, 3).map((m) => m.label.split(".")[0])).toEqual(["1", "1", "3"]);
    const html = publicationHtml(doc, 1, null);
    expect(html).toContain("width:90.8%");
    expect(html).not.toContain("internal-only");
    expect(html).toContain("02.12.2026");
    expect(html).toContain("Уходов со страницы - 6");
    p[0].tests[3].score!.maximum = 100;
    expect(personal(p).sections.find((s) => s.heading === "Управленческие ситуации")!.lines[0]).toContain(
      "Данных недостаточно",
    );
  });
  it("shows only valid 1–5 values and respects explicit per-survey suppression", () => {
    const p = data();
    p[0].tests[5].score!.scales!["0"].mean = 0;
    expect(personal(p).sections.find((s) => s.heading === "Мотивационный профиль")!.bars).toHaveLength(11);
    p[0].decision.hideMotivation = true;
    const a = personal(p);
    expect(a.sections.find((s) => s.heading === "Мотивационный профиль")!.bars).toBeUndefined();
    expect(a.sections.find((s) => s.heading === "Мотивационный профиль")!.lines.join(" ")).toContain(
      "ответы однообразны",
    );
    expect(a.sections.find((s) => s.heading.startsWith("Пять основных"))!.bars).toHaveLength(5);
    p[0].tests[4].score!.reviewRequired = true;
    expect(JSON.stringify(personal(p))).not.toContain("Шкала 1");
  });
  it("keeps private fields out of the JSON and PDF, escapes text, and shows only granted sections", () => {
    const p = data();
    p[0].fields = {
      risks: "RISK_ONLY",
      manager: "MANAGER_ONLY",
      conclusion: "<script>alert(0)</script>",
      recommendations: "Совет",
    };
    const doc = personal(p),
      restricted = projectDocument(doc, { manager: false, risks: false });
    for (const value of [JSON.stringify(restricted), publicationHtml(restricted, 1, new Date())]) {
      expect(value).not.toMatch(/RISK_ONLY|MANAGER_ONLY|Страница для руководителя|Риски/);
    }
    expect(publicationHtml(restricted, 1, null)).not.toContain("<script>");
    expect(publicationHtml(projectDocument(doc, { risks: true, manager: false }), 2, null)).toContain(
      "RISK_ONLY",
    );
    expect(publicationHtml(projectDocument(doc, { risks: false, manager: true }), 2, null)).toContain(
      "MANAGER_ONLY",
    );
  });
  it("never assigns a position without eight ratings, KPI data and explicit expert coordinates", () => {
    const p = data()[0];
    p.fields = { x: "1", y: "3", kpi: "Нет" };
    expect(positionInMatrix(p).index).toBeNull();
    for (let i = 1; i <= 8; i++) p.fields["C" + i] = "4";
    expect(positionInMatrix(p).index).toBeNull();
    p.fields.kpi = "2025–2026 гг.";
    expect(positionInMatrix(p).index).toBeNull();
    p.fields.kpi = "92%";
    expect(positionInMatrix(p).index).toBe(0);
    p.fields.C2 = "Не наблюдалось";
    expect(positionInMatrix(p).index).toBeNull();
  });
  it("uses only exact profiles or identical criticalities without guessing the row", () => {
    const p = data()[0];
    const row = HOLDING_PROFILES[0];
    Object.assign(p, { position: row.position, unit: row.unit, block: row.block });
    expect(profileFor(p)).toBeUndefined();
    p.profileRow = row.profileRow;
    expect(profileFor(p)).toBe(row);
    p.unit = "Другой отдел";
    expect(profileFor(p)).toBeUndefined();
    const pair = HOLDING_PROFILES[57];
    Object.assign(p, { position: pair.position, block: pair.block, unit: pair.unit, profileRow: null });
    expect(profileFor(p)).toEqual({ criticality: pair.criticality });
  });
  it("protects small groups and complementary comparisons; never splits the head office by role", () => {
    const a = data(16);
    for (const p of a) p.fields.C1 = "3";
    a[0].fields.C1 = "Не наблюдалось";
    const first = teamDocument(a, config);
    const pair = first.sections.find((s) => s.heading === "Головной офис и филиалы");
    expect(pair?.table?.rows[0][1]).toContain("5 чел.");
    expect(first.sections.find((s) => s.heading.startsWith("Директора"))?.table?.rows[0][1]).toContain(
      "5 чел.",
    );
    a[1].decision.state = "excluded";
    a[1].decision.rule = "series";
    a[6].position = "";
    const limited = teamDocument(a, config);
    expect(limited.sections.find((s) => s.heading === "Головной офис и филиалы")?.table).toBeUndefined();
    expect(limited.sections.find((s) => s.heading.startsWith("Директора"))?.table).toBeUndefined();
    expect(limited.sections.some((s) => /директор.+офис/i.test(s.heading))).toBe(false);
    expect(JSON.stringify(limited.sections.find((s) => s.chapter === "03"))).not.toContain("Участник №");
    expect(JSON.stringify(personal(a, 1))).toMatch(/исключил/);
    expect(JSON.stringify(limited)).toMatch(/Серии одинаковых/);
  });
});
