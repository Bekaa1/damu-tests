import type { ReportLanguage, ReportPerson, ReportSnapshot } from "./reporting";
import { percentageLevel, testScoreSummary } from "./test-levels";
import { HOLDING_COMPETENCIES, HOLDING_SJT_CASES, HOLDING_SINGLE_CASE_NOTE } from "./holding";

export const REPORT_POLICY_VERSION = "holding-2026-11-21.1";
export const PERSONALITY_CAVEAT_RU = "Балл по шкале опросника от 1 до 5. Это не сравнение с населением Казахстана. Нормативных данных по Казахстану нет";
export const SJT_CAVEAT_RU = "Максимальный балл 28 означает полное совпадение с экспертным ключом, а не оценку поведения на работе";
export const HOLDING_SINGLE_CASE_NOTE_RU = HOLDING_SINGLE_CASE_NOTE;
export const INTERNAL_PERCENTILE_CAVEAT_RU = "выборка не представительна для Казахстана";
export const HOLDING_PROFILE_UNAVAILABLE_RU = "профиль по модели Холдинга не рассчитан";
export type HoldingReportRow = {
  code: string;
  name: { ru: string; kk?: string };
  total: number;
  maximum: number;
  caseCount: number;
  showSeparate: boolean;
};
/** Consume the saved same-source score only. Old competency aggregates cannot
 * recover the Holding case profile and must never be substituted for it. */
export function holdingReportProfile(score: any): HoldingReportRow[] | null {
  const rows = score?.holdingProfile;
  if (!Array.isArray(rows) || rows.length !== 8) return null;
  const codes = HOLDING_COMPETENCIES.map((c) => c.id);
  const cases = codes.map((code) => HOLDING_SJT_CASES.filter((c) => c.competencyCode === code).length);
  if (new Set(rows.map((r: any) => r?.code)).size !== 8) return null;
  const ordered = codes.map((code) => rows.find((r: any) => r?.code === code));
  if (ordered.some((r: any, i) => !r || r.name?.ru !== HOLDING_COMPETENCIES[i].name.ru || (r.name?.kk && r.name.kk !== HOLDING_COMPETENCIES[i].name.kk) ||
    r.caseCount !== cases[i] || r.maximum !== cases[i] * 2 ||
    r.showSeparate !== ["C2", "C3", "C4", "C7"].includes(r.code) ||
    !Number.isInteger(r.total) || r.total < 0 || r.total > r.maximum)) return null;
  if (score.maximum !== 28 || ordered.reduce((n, r) => n + r.total, 0) !== score.total) return null;
  return ordered.map((r: HoldingReportRow) => ({ code: r.code, name: { ...r.name }, total: r.total, maximum: r.maximum, caseCount: r.caseCount, showSeparate: r.showSeparate }));
}
export function internalPercentile(score: any, snapshot: ReportSnapshot) {
  const p = score?.cohortPercentile, norm = snapshot.norm;
  if (!norm || p?.scope !== "frozen" || p.normId !== norm.id ||
    !Number.isInteger(p.n) || p.n < 30 || !Number.isFinite(p.value) || p.value < 0 || p.value > 100) return null;
  return {
    value: p.value as number,
    sampleN: p.n as number,
    country: norm.country || null,
    period: norm.period || (snapshot.campaign.startsAt && snapshot.campaign.endsAt
      ? { startsAt: snapshot.campaign.startsAt, endsAt: snapshot.campaign.endsAt } : null),
    method: norm.method || null,
    normId: norm.id,
  };
}
export const roundReport = (n: number) =>
  Math.round((n + Number.EPSILON) * 10) / 10;
export const reportText = (v: any, language: ReportLanguage) =>
  typeof v === "string" ? v : v?.[language] || v?.ru || "";
export const PERSONALITY_REPORT_NAMES: Record<
  string,
  { ru: string; kk: string; reverse?: boolean }
> = {
  N1: {
    ru: "Спокойствие в неопределённости",
    kk: "Белгісіздіктегі сабырлылық",
    reverse: true,
  },
  N2: {
    ru: "Сдержанность при препятствиях",
    kk: "Кедергілер кезіндегі ұстамдылық",
    reverse: true,
  },
  N3: { ru: "Ровный настрой", kk: "Бірқалыпты көңіл күй" },
  N4: {
    ru: "Уверенность в новых контактах",
    kk: "Жаңа байланыстардағы сенімділік",
    reverse: true,
  },
  N5: { ru: "Самоконтроль", kk: "Өзін-өзі бақылау", reverse: true },
  N6: {
    ru: "Устойчивость под давлением",
    kk: "Қысым жағдайындағы төзімділік",
    reverse: true,
  },
  A2: { ru: "Прямота в отношениях", kk: "Қарым-қатынастағы туралық" },
  A5: {
    ru: "Сдержанность в самопрезентации",
    kk: "Өзін таныстырудағы ұстамдылық",
  },
  O6: {
    ru: "Готовность пересматривать правила",
    kk: "Ережелерді қайта қарауға дайындық",
  },
  O3: { ru: "Внимание к своим чувствам", kk: "Өз сезімдеріне назар аудару" },
};
export function reportScale(id: string, scale: any, testId: string) {
  if (testId !== "personality") return { ...scale };
  const alias = PERSONALITY_REPORT_NAMES[id];
  const value = alias?.reverse ? 6 - scale.mean : scale.mean;
  // N and N3 have already been inverted by the scoring engine. Never invert twice.
  return {
    ...scale,
    name: alias ? { ru: alias.ru, kk: alias.kk } : scale.name,
    mean: value,
    interpretable: scale.min >= 1 && value >= 1 && value <= 5,
  };
}
export function personalityBand(value: number, language: ReportLanguage) {
  const band = value <= 2 ? "low" : value >= 4 ? "high" : "middle";
  return {
    band,
    text:
      language === "ru"
        ? {
            low: "низкий",
            middle: "средний",
            high: "высокий",
          }[band]
        : {
            low: "төмен",
            middle: "орташа",
            high: "жоғары",
          }[band],
  };
}
export function personalityProfile(
  person: ReportPerson,
  language: ReportLanguage,
) {
  if (person.teamDecision?.hidePersonality) return [];
  const result = person.results.find(
    (r) => r.testId === "personality" && r.score && !r.score.reviewRequired,
  );
  return Object.entries(result?.score.scales || {}).map(([id, s]) => {
    const scale = reportScale(id, s, "personality");
    const norm = scale.reportNorm;
    const band = norm
      ? norm.sten === null
        ? "middle"
        : norm.sten <= 2
          ? "low"
          : norm.sten >= 9
            ? "high"
            : "middle"
      : null;
    const label =
      norm?.sten === null
        ? language === "ru"
          ? "нет сопоставимой нормы"
          : "салыстырмалы норма жоқ"
        : band
          ? personalityBand(
              band === "low" ? 1 : band === "high" ? 5 : 3,
              language,
            ).text
          : null;
    return {
      id,
      ...scale,
      ...personalityBand(scale.mean, language),
      ...(band ? { band, text: label } : {}),
      facet: id.length > 1,
    };
  });
}
export function averagePersonalitySummary(
  bands: (string | null)[],
  language: ReportLanguage,
  team = false,
) {
  if (bands.length !== 5 || bands.some((band) => band !== "middle"))
    return null;
  if (language === "kk")
    return team
      ? "Топ бойынша барлық бес шкаланың нәтижелері орташа диапазонда, айқын ерекшеліктер жоқ."
      : "Барлық бес шкала бойынша нәтижелер орташа диапазонда, айқын ерекшеліктер жоқ.";
  return team
    ? "По всем пяти шкалам результаты группы в среднем диапазоне, выраженных особенностей нет."
    : "По всем пяти шкалам результаты в среднем диапазоне, выраженных особенностей нет.";
}
export function invalidProfile(person: Pick<ReportPerson, "results">) {
  return person.results.some((r) => {
    const score = r.score;
    if (!score) return false;
    if (score.validity?.eligible === false || score.excluded) return true;
    if (score.invalidProfile || score.reviewRequired) return true;
    if (score.qualityReview) return false;
    return (
      ["personality", "motivation"].includes(r.testId) &&
      (score.qualityFlags || []).some((f: string) =>
        ["too_fast", "straightlining"].includes(f),
      )
    );
  });
}
export function testLevel(score: any) {
  if (
    score?.excluded ||
    score?.validity?.eligible === false ||
    score?.reviewRequired
  )
    return null;
  // Stored levels and absolute bands may belong to an older policy.
  const summary = testScoreSummary(score);
  return (
    summary?.level ??
    (typeof score?.percent === "number" ? percentageLevel(score.percent) : null)
  );
}
export function levelText(
  level: number | null,
  language: ReportLanguage,
  approvedTarget = false,
) {
  if (!level) return language === "ru" ? "нет оценки" : "баға жоқ";
  // A score band is not an approved job requirement. Use requirement wording only with approval.
  const ru = approvedTarget
    ? [
        "",
        "значительно ниже требуемого",
        "ниже требуемого",
        "соответствует",
        "выше требуемого",
        "значительно выше",
      ]
    : ["", "низкий", "ниже среднего", "средний", "выше среднего", "высокий"];
  const kk = approvedTarget
    ? [
        "",
        "талаптан едәуір төмен",
        "талаптан төмен",
        "талапқа сәйкес",
        "талаптан жоғары",
        "едәуір жоғары",
      ]
    : ["", "төмен", "орташадан төмен", "орташа", "орташадан жоғары", "жоғары"];
  return (language === "ru" ? ru : kk)[level];
}
export function motivationProfile(
  person: ReportPerson,
  language: ReportLanguage,
) {
  const result = person.results.find(
    (r) => r.testId === "motivation" && r.score && !r.score.reviewRequired && !person.teamDecision?.hideMotivation,
  );
  const profile = result?.score.motivation?.profile || {};
  const scales = Object.entries(result?.score.scales || {}).map(
    ([id, s]: [string, any]) => ({
      id,
      name: reportText(s.name, language),
      mean: s.mean,
      priority: profile[id]?.priority || 0,
      adjusted: profile[id]?.adjusted ?? s.mean,
    }),
  );
  const sorted = [...scales].sort(
    (a, b) =>
      b.adjusted - a.adjusted ||
      b.priority - a.priority ||
      a.id.localeCompare(b.id),
  );
  return {
    all: scales,
    top: sorted.slice(0, 3),
    bottom: [...sorted]
      .reverse()
      .filter((s) => !sorted.slice(0, 3).includes(s))
      .slice(0, 3),
  };
}
export function riskEvidence(person: ReportPerson, language: ReportLanguage) {
  if (invalidProfile(person))
    return { confirmed: [] as any[], interview: [] as any[] };
  const facets = personalityProfile(person, language).filter(
    (s) => s.facet && s.interpretable && s.band !== "middle",
  );
  const model = person.competencyProfile?.model;
  const ratings = person.competencyProfile?.consensus?.scores?.ratings || [];
  const cards = person.competencyProfile?.cards || [];
  const confirmed: any[] = [],
    interview: any[] = [];
  for (const facet of facets) {
    const links = (model?.content.competencies || []).filter((c: any) =>
      c.sources.some(
        (s: any) =>
          s.kind === "test" &&
          s.id === "personality" &&
          s.scales.includes(facet.id),
      ),
    );
    let matched = false;
    for (const c of links) {
      const rating = ratings.find((r: any) => r.competencyId === c.id);
      if (
        model.status !== "approved" ||
        !rating ||
        rating.value === null ||
        rating.value > 2
      )
        continue;
      const cardSources =
        cards.find((card: any) => card.id === c.id)?.sources || [];
      if (
        !cardSources.some(
          (s: any) =>
            s.kind === "test" &&
            rating.evidenceIds.includes(s.id) &&
            s.score?.scales?.[facet.id],
        )
      )
        continue;
      const sources = cardSources.filter(
        (s: any) =>
          s.kind === "exercise" &&
          rating.evidenceIds.includes(s.id) &&
          s.scores.some((v: any) => v.score >= 1 && v.score <= 2),
      );
      if (!sources.length) continue;
      confirmed.push({
        id: `risk-${c.id}-${facet.id}`,
        competencyId: c.id,
        competency: reportText(c.name, language),
        facet: facet.id,
        name: reportText(facet.name, language),
        band: facet.text,
        reason: rating.reason,
        observations: sources.map((s: any) => ({
          id: s.id,
          notes:
            s.scores
              .filter((v: any) => v.score >= 1 && v.score <= 2)
              .map((v: any) => v.example)
              .filter(Boolean)
              .join("\n") || s.notes,
        })),
      });
      matched = true;
    }
    if (!matched)
      interview.push({
        facet: facet.id,
        name: reportText(facet.name, language),
        band: facet.text,
        value: roundReport(facet.mean),
        question:
          language === "ru"
            ? `Какие рабочие ситуации помогут раскрыть самоописание по шкале «${reportText(facet.name, language)}»? Приведите пример своих действий.`
            : `«${reportText(facet.name, language)}» шкаласы бойынша өзіндік сипаттауды қандай жұмыс жағдайлары ашады? Өз әрекетіңізге мысал келтіріңіз.`,
      });
  }
  return { confirmed, interview };
}
export function roundReportInput<T>(value: T): T {
  if (typeof value === "number")
    return (Number.isFinite(value) ? roundReport(value) : null) as T;
  if (Array.isArray(value)) return value.map((v) => roundReportInput(v)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, roundReportInput(v)]),
    ) as T;
  return value;
}
const STOP_WORDS = [
  "гнев(?:а|у|ом|е|ный|ная|ное|ные)?",
  "тревожност[ьиью]+",
  "депресси[яиюей]+",
  "уязвимост[ьиью]+",
  "неискренност[ьиью]+",
  "импульсивност[ьиью]+",
  "эмоциональн[а-яё]*\\s+реагирован[а-яё]*",
  "конфликтн[а-яё]*",
  "неустойчив[а-яё]*",
  "слаб(?:ый|ая|ое|ые|ого|ому|ым|ых|ую|ой|ыми)",
  "не\\s+способ[а-яё]*",
  "не\\s+подход[а-яё]*",
  "ашушаң[а-яәіңғүұқөһ]*",
  "мазасыздық[а-яәіңғүұқөһ]*",
  "депрессия[а-яәіңғүұқөһ]*",
  "осалдық[а-яәіңғүұқөһ]*",
  "адал\\s+емес",
  "импульсивті[а-яәіңғүұқөһ]*",
  "тұрақсыз[а-яәіңғүұқөһ]*",
  "қақтығысшыл[а-яәіңғүұқөһ]*",
  "әлсіз[а-яәіңғүұқөһ]*",
  "жарамсыз[а-яәіңғүұқөһ]*",
];
export type ReportIssue = { code: string; path: string; message: string };
export function paragraphIssues(
  text: string,
  path = "paragraph",
): ReportIssue[] {
  // A provenance period contains dates, not six independent measurements.
  const measurements = text.replace(/\b\d{1,2}[./]\d{1,2}[./]\d{4}\b|\b\d{4}-\d{2}-\d{2}\b/gu, "");
  return (measurements.match(/(?<![\p{L}\d])[-−]?\d+(?:[.,]\d+)?/gu) || []).length > 2
    ? [
        {
          code: "too_many_numbers",
          path,
          message: "В абзаце допустимо не более двух чисел",
        },
      ]
    : [];
}
export function reportTextIssues(text: string, path = "text"): ReportIssue[] {
  const issues: ReportIssue[] = [];
  for (const pattern of STOP_WORDS) {
    const match = text.match(
      new RegExp(`(?<![\\p{L}])(?:${pattern})(?![\\p{L}])`, "iu"),
    );
    if (match)
      issues.push({
        code: "stop_word",
        path,
        message: `Формулировка требует правки: «${match[0]}»`,
      });
  }
  const withoutDates = text.replace(/\b\d{1,2}[./]\d{1,2}[./]\d{4}\b/g, "");
  if (/\d+[.,]\d{2,}/u.test(withoutDates))
    issues.push({
      code: "precision",
      path,
      message: "Допустим один знак после запятой",
    });
  return issues;
}
export function reportContentIssues(
  content: any,
  snapshot: ReportSnapshot,
  kind: "individual" | "team",
): ReportIssue[] {
  const issues: ReportIssue[] = [];
  const visit = (value: any, path: string) => {
    if (Array.isArray(value)) value.forEach((v, i) => visit(v, `${path}.${i}`));
    else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value))
        if (k !== "evidenceIds") visit(v, `${path}.${k}`);
    } else if (typeof value === "string") {
      issues.push(...reportTextIssues(value, path));
      issues.push(...paragraphIssues(value, path));
      if (kind === "team") {
        if (
          snapshot.people.some(
            (p) =>
              p.name &&
              value.toLocaleLowerCase().includes(p.name.toLocaleLowerCase()),
          )
        )
          issues.push({
            code: "personal_data",
            path,
            message: "В командном тексте обнаружено имя участника",
          });
        if (
          /\b(?:profile|participant)-\d+/iu.test(value) ||
          /участник[ау]?\s*(?:№|номер|#)?\s*\d+/iu.test(value)
        )
          issues.push({
            code: "individual_statement",
            path,
            message: "Командный отчёт не должен описывать отдельных участников",
          });
      }
    }
  };
  visit(content, "content");
  if (
    kind === "individual" &&
    content.risks?.length &&
    !snapshot.people.some((p) => riskEvidence(p, "ru").confirmed.length)
  )
    issues.push({
      code: "unconfirmed_risk",
      path: "content.risks",
      message:
        "Риски требуют подтверждения наблюдением и итоговой оценкой эксперта",
    });
  return issues;
}
export class ReportReviewRequired extends Error {
  constructor(public issues: ReportIssue[]) {
    super("Отчёт направлен эксперту на проверку формулировок");
    this.name = "ReportReviewRequired";
  }
}
