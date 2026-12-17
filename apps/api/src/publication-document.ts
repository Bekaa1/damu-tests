import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { z } from "zod";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FundDocument } from "../../../packages/core/fund-document";
import { fundCss } from "../../../packages/core/fund-css";
import type { ReportPerson, ReportSnapshot } from "../../../packages/core/reporting";
import {
  motivationProfile,
  personalityProfile,
  reportText,
  levelText,
} from "../../../packages/core/report-policy";
import { decisionRules, excludedFromTeam } from "../../../packages/core/team-decision";
import { teamTestReportData } from "../../../packages/core/team-reporting";
import { testScoreSummary } from "../../../packages/core/test-levels";
import {
  editorialFields,
  type EditionText,
  type ReportDocument,
  type ReportRights,
  type ReportSection,
} from "../../../packages/core/report-edition";

const field = z.string().trim().max(12000);
export const textInput = z
  .object({
    conclusion: field,
    recommendations: field,
    manager: field,
    risks: field,
  })
  .strict();
const documentSchema = z.object({
  format: z.enum(["fund-person", "fund-team"]).optional(),
  title: z.string(),
  subtitle: z.string(),
  sections: z.array(
    z.object({
      heading: z.string(),
      lines: z.array(z.string()),
      chapter: z.string().optional(),
      startPage: z.boolean().optional(),
      note: z.string().optional(),
      table: z.object({ columns: z.array(z.string()), rows: z.array(z.array(z.string())) }).optional(),
      bars: z
        .array(
          z.object({
            label: z.string(),
            value: z.number().nullable(),
            max: z.number().positive(),
            benchmark: z.number().nullable(),
            caption: z.string(),
            reference: z.string(),
          }),
        )
        .optional(),
      matrix: z
        .object({ cells: z.array(z.string()).length(9), active: z.number().int().min(0).max(8).optional() })
        .optional(),
    }),
  ),
  text: textInput,
});

// Never return a snapshot, a raw generated document or unrestricted metadata.
// Both web and PDF read this one allow-list. New internal fields stay private.
export function projectDocument(
  value: unknown,
  rights: Pick<ReportRights, "risks" | "manager">,
): ReportDocument {
  const { title, subtitle, sections, text, format } = documentSchema.parse(value);
  return {
    ...(format ? { format } : {}),
    title,
    subtitle,
    sections,
    text: {
      conclusion: text.conclusion,
      recommendations: text.recommendations,
      ...(rights.risks ? { risks: text.risks } : {}),
      ...(rights.manager ? { manager: text.manager } : {}),
    },
  };
}

const format = (n: number) => n.toLocaleString("ru-RU", { maximumFractionDigits: 1 });
function scoreText(s: NonNullable<ReturnType<typeof testScoreSummary>>) {
  return (
    format(s.total) +
    " из " +
    format(s.maximum) +
    " (" +
    format(s.percent) +
    "%) · уровень " +
    s.level +
    ", " +
    levelText(s.level, "ru")
  );
}
function addFactors(
  sections: ReportSection[],
  factors: { top: { name: string }[]; bottom: { name: string }[] },
) {
  if (factors.top.length === 3 && factors.bottom.length === 3)
    sections.push({
      heading: "Мотивационный профиль",
      lines: [
        "Ведущие факторы — " + factors.top.map((r) => r.name).join(", "),
        "Наименее важные факторы — " + factors.bottom.map((r) => r.name).join(", "),
      ],
    });
}
function individualSections(p: ReportPerson) {
  const sections: ReportSection[] = [];
  if (p.status !== "completed" || !p.teamDecision?.inScope)
    throw new BadRequestException("Сначала необходимо завершить все назначенные тесты");
  if (p.teamDecision.state === "excluded")
    sections.push({
      heading: "Учёт в командной статистике",
      lines: [
        "Результаты исключены из командной статистики по решению эксперта. " +
          decisionRules[p.teamDecision.rule || "expert"] +
          ".",
      ],
    });
  const lines = p.results.flatMap((r) => {
    if (["personality", "motivation"].includes(r.testId)) return [];
    const s = testScoreSummary(r.score);
    return s ? [reportText(r.name, "ru") + " — " + scoreText(s)] : [];
  });
  if (lines.length) sections.push({ heading: "Результаты тестов", lines });
  const personality = p.teamDecision.hidePersonality
    ? ["Профиль не интерпретируется, ответы однообразны."]
    : personalityProfile(p, "ru")
        .filter((s) => !s.facet && s.interpretable)
        .map((s) => reportText(s.name, "ru") + " — " + s.text);
  if (personality.length) sections.push({ heading: "Личностные характеристики", lines: personality });
  addFactors(sections, motivationProfile(p, "ru"));
  for (const result of p.results) {
    if (result.score?.reviewRequired && !(result.testId === "personality" && p.teamDecision.hidePersonality))
      sections.push({
        heading: reportText(result.name, "ru"),
        lines: ["Интерпретация ожидает проверки экспертом."],
      });
  }
  return sections;
}

function teamSections(snapshot: ReportSnapshot) {
  const data = teamTestReportData(snapshot, "ru");
  if (data.suppressed)
    throw new BadRequestException("Для командного отчёта нужны результаты минимум пяти участников");
  const { invited, completed, excluded, included } = data.passport;
  const rules = new Set(
    snapshot.people.flatMap((p) =>
      p.status === "completed" && excludedFromTeam(p)
        ? [decisionRules[p.teamDecision?.rule || "expert"]]
        : [],
    ),
  );
  const sections: ReportSection[] = [
    {
      heading: "Состав группы",
      lines: [
        "Назначено — " + invited + ". Завершили — " + completed + ". В статистике — " + included + ".",
        "Исключено по решению эксперта — " + excluded + ".",
        ...(rules.size
          ? ["Основания для исключения — " + [...rules].map((r) => r.toLowerCase()).join(", ") + "."]
          : []),
      ],
    },
  ];
  const scores = data.methods.flatMap((m) =>
    m.overall ? [m.name + " — " + scoreText(m.overall) + " · N = " + m.overall.n] : [],
  );
  if (scores.length) sections.push({ heading: "Медианные результаты тестов", lines: scores });
  const profiles = data.personality.flatMap((s) => (s.band ? [s.name + " — " + s.band.text] : []));
  if (profiles.length) sections.push({ heading: "Личностные характеристики", lines: profiles });
  for (const factors of data.motivation) if (factors.available) addFactors(sections, factors);
  return sections;
}

export function buildPublication(snapshot: ReportSnapshot, team: boolean, text: EditionText) {
  if (
    !snapshot.people.length ||
    (!team && snapshot.people.length !== 1) ||
    snapshot.people.some((p) => !p.teamDecision?.inScope)
  )
    throw new ForbiddenException("Состав отчёта недоступен");
  const person = snapshot.people[0];
  return documentSchema.parse({
    title: team ? "Командный отчёт" : person.name,
    subtitle: team ? snapshot.campaign.name : [person.position, person.unit].filter(Boolean).join(" · "),
    sections: team ? teamSections(snapshot) : individualSections(person),
    text,
  });
}

export function fileName(org: string, title: string, team: boolean, approvedAt: Date) {
  const date = approvedAt.toLocaleDateString("ru-RU", { timeZone: "Asia/Almaty" });
  const safe = (s: string) =>
    s
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);
  return (
    [safe(org), ...(team ? [] : [safe(title)]), team ? "командный отчёт" : "индивидуальный отчёт", date].join(
      " - ",
    ) + ".pdf"
  );
}

function escape(s: string) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
export function publicationHtml(doc: ReportDocument, version: number, approvedAt: Date | null) {
  if (doc.format)
    return renderToStaticMarkup(
      createElement(FundDocument, {
        document: doc,
        stamp:
          (approvedAt
            ? "Утверждён " + approvedAt.toLocaleDateString("ru-RU", { timeZone: "Asia/Almaty" })
            : "Черновик для эксперта") +
          " · Версия " +
          version,
      }),
    );
  const sections = doc.sections.map(
    (s) =>
      "<section><h2>" +
      escape(s.heading) +
      "</h2>" +
      s.lines.map((line) => "<p>" + escape(line) + "</p>").join("") +
      "</section>",
  );
  for (const key of Object.keys(editorialFields) as (keyof EditionText)[]) {
    const value = doc.text[key];
    if (value)
      sections.push(
        '<section class="' +
          (key === "manager" ? "manager" : "") +
          '"><h2>' +
          editorialFields[key] +
          "</h2><p>" +
          escape(value) +
          "</p></section>",
      );
  }
  return (
    "<header>AssessFlow · " +
    (approvedAt
      ? "Утверждён " + approvedAt.toLocaleDateString("ru-RU", { timeZone: "Asia/Almaty" })
      : "Черновик для эксперта") +
    " · Версия " +
    version +
    "</header><h1>" +
    escape(doc.title) +
    "</h1><p>" +
    escape(doc.subtitle) +
    "</p>" +
    sections.join("")
  );
}
export const publicationCss = `
body{font:11pt/1.52 "Segoe UI",Arial,sans-serif;color:#1a3142;overflow-wrap:anywhere}
header{color:#25665b;font-weight:600;border-bottom:2pt solid #3b887e;padding-bottom:10pt}
h1{font-size:22pt;margin:16pt 0 0}h2{font-size:14pt;margin:17pt 0 6pt;color:#25665b}
h1,h2{break-after:avoid}p{white-space:pre-wrap;margin:3pt 0;orphans:3;widows:3}
.manager{break-before:page}
body:has(.fund-doc){margin:0}
${fundCss}`;
