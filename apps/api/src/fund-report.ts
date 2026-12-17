import {
  HOLDING_COMPETENCIES as competencies,
  holdingProfile,
  HOLDING_PROFILES,
  type HoldingProfile,
} from "../../../packages/core/holding";
import type { FundBar, ReportSection, ReportDocument } from "../../../packages/core/report-edition";
import { decisionRules, type TeamDecisionView } from "../../../packages/core/team-decision";
import { editorial, type Values, type FundSettings } from "./fund-import";

export type FundScore = {
  total?: number;
  maximum?: number;
  reviewRequired?: boolean;
  excluded?: boolean;
  validity?: { eligible?: boolean };
  qualityFlags?: string[];
  scales?: Record<string, { mean: number; name?: { ru: string } }>;
  responseQuality?: { fastAnswers?: number; longestRun?: number; runThreshold?: number };
};
export type FundTest = {
  id: string;
  score: FundScore | null;
  finished: string | null;
  departures: number;
  awayMs: number;
  resultId?: string;
  versionId: string;
  keyId?: string;
};
export type FundPerson = {
  id: string;
  name: string;
  position: string;
  unit: string;
  block: string | null;
  profileRow: number | null;
  fields: Values;
  tests: FundTest[];
  decision: TeamDecisionView;
  writtenAt: string | null;
  oralAt: string | null;
};
const tests: Record<string, string> = {
  verbal: "Вербальный анализ",
  numerical: "Анализ числовой информации",
  logical: "Абстрактно-логическое мышление",
  situations: "Управленческие ситуации",
  personality: "Личностные характеристики",
  motivation: "Мотивационный профиль",
};
const limits: Record<string, number> = { verbal: 30, numerical: 18, logical: 24, situations: 28 };
const MIN = 5;
const DASH = "—";
const none = (reason: string) => "Данных недостаточно. " + reason;
const pending = none("Эксперт ещё не внёс заключение.");
const clean = (value: string) =>
  value
    .toLocaleLowerCase("ru")
    .replace(/ё/g, "е")
    .replace(/[^\p{Letter}\d]/gu, "");
const role = (value: string) => {
  const r = clean(value);
  return ["главныйбухгалтер", "заместительдиректора", "директор"].find((k) => r.startsWith(k)) || r;
};
const office = (p: FundPerson) =>
  p.block === "ГО" ? "Головной офис" : p.block === "РФ" ? "Региональные филиалы" : "Подразделение не указано";
const part = (p: FundPerson) => (p.block === "ГО" ? "ГО" : p.block === "РФ" ? "РФ" : DASH);
const group = (p: FundPerson, a: FundPerson[]) =>
  a.filter((q) => part(p) !== DASH && q.block === p.block && q.decision.state !== "excluded");
const date = (stamp: string) => new Date(stamp).toLocaleDateString("ru-RU", { timeZone: "Asia/Almaty" });
const num = (v: number, d = 2) =>
  v.toLocaleString("ru-RU", { minimumFractionDigits: d, maximumFractionDigits: d });
const rate = (v: number, max: number) => num((100 * v) / max, 1) + "%";
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
function middle(a: number[]) {
  const b = [...a].sort((x, y) => x - y);
  if (!b.length) return null;
  return (b[Math.floor((b.length - 1) / 2)] + b[Math.floor(b.length / 2)]) / 2;
}
export function percentile(score: number, group: number[]) {
  if (group.length < MIN || !group.includes(score)) return null;
  return Math.round(
    (100 * (group.filter((x) => x < score).length + 0.5 * group.filter((x) => x === score).length)) /
      group.length,
  );
}
function table(columns: string[], rows: string[][]) {
  return { columns, rows };
}
function get(p: FundPerson, id: string) {
  const s = p.tests.find((t) => t.id === id)?.score;
  return !s || s.excluded || s.validity?.eligible === false ? null : s;
}
function points(p: FundPerson, id: string) {
  const score = get(p, id);
  // Do not mix the old 0–100 situational algorithm with the two matches per case.
  return score &&
    score.maximum === limits[id] &&
    finite(score.total) &&
    score.total >= 0 &&
    score.total <= limits[id]
    ? score.total
    : null;
}
export function complete(p: FundPerson) {
  return Object.keys(tests).every((id) => get(p, id));
}
export function validRating(value?: string) {
  return value && /^[1-5]$/.test(value) ? Number(value) : null;
}
function targetsOf(s: FundSettings, code: string) {
  const target = s.targets[code];
  return target ? String(target.level) + (target.confirmed ? "" : "*") : DASH;
}
function targetNote(s: FundSettings) {
  const levels = Object.values(s.targets);
  return [
    levels.some((x) => !x.confirmed) ? "* Предложение исполнителя. Фонд ещё не подтвердил этот уровень." : "",
    levels.length < 8 ? "Прочерк в графе цели означает, что целевой уровень не задан." : "",
    levels.some((x) => x.confirmed) ? "Цели без звёздочки подтверждены Фондом." : "",
  ]
    .filter(Boolean)
    .join(" ");
}
export function profileFor(p: FundPerson): HoldingProfile | Pick<HoldingProfile, "criticality"> | undefined {
  const compatible = (q: HoldingProfile) =>
    p.block === q.block && clean(q.unit) === clean(p.unit) && role(q.position) === role(p.position);
  if (p.profileRow != null) {
    const h = holdingProfile(p.profileRow);
    return h && compatible(h) ? h : undefined;
  }
  const matches = HOLDING_PROFILES.filter(compatible);
  // Equal criticalities are useful for duplicate roles. Never guess a profile number.
  if (
    matches.length > 1 &&
    matches.every((q) => competencies.every((c) => q.criticality[c.id] === matches[0].criticality[c.id]))
  )
    return { criticality: matches[0].criticality };
}
export function hasKpi(value?: string) {
  const s = (value || "").toLocaleLowerCase("ru").trim();
  return (
    !/(?:нет (?:данных|кпд)|нет сведений|недостаточно|не (?:предоставлен|подтвержд|рассчитан|известен))/.test(
      s,
    ) && /\d/.test(s.replace(/\b202[56]\b/g, ""))
  );
}
export function positionInMatrix(p: FundPerson) {
  const f = p.fields,
    missing: string[] = [];
  if (!hasKpi(f.kpi)) missing.push("нет данных о КПД за 2025–2026 годы");
  if (competencies.some((c) => !validRating(f[c.id]))) missing.push("нет полного набора оценок компетенций");
  if (!/^[123]$/.test(f.x || "") || !/^[123]$/.test(f.y || ""))
    missing.push("эксперт не задал обе координаты");
  const reason = [...missing, ...(f.matrixReason ? [f.matrixReason] : [])]
    .map((v) => v.charAt(0).toUpperCase() + v.slice(1))
    .join(". ");
  return missing.length
    ? { index: null, reason, description: "Не размещён. " + reason }
    : {
        index: (3 - Number(f.y)) * 3 + Number(f.x) - 1,
        reason,
        description: "Результативность " + f.x + " из 3 · потенциал " + f.y + " из 3",
      };
}
const qualityLine = (p: FundPerson) => {
  const t = p.tests;
  const departures = t.reduce((s, v) => s + v.departures, 0);
  const seconds = Math.round(t.reduce((s, v) => s + v.awayMs, 0) / 1000);
  const flags = t.flatMap((v) => v.score?.qualityFlags || []);
  const fast =
    flags.includes("too_fast") ||
    flags.includes("fast_answers") ||
    t.some((v) => (v.score?.responseQuality?.fastAnswers ?? 0) > 0);
  const same =
    flags.includes("straightlining") ||
    t.some(
      (v) => (v.score?.responseQuality?.longestRun ?? 0) >= (v.score?.responseQuality?.runThreshold ?? 10),
    );
  return [
    "Уходов со страницы - " +
      departures +
      ". Время вне страницы - " +
      Math.floor(seconds / 60) +
      " мин " +
      (seconds % 60) +
      " с.",
    t.some((v) => v.score)
      ? "Ответы быстрее двух секунд - " +
        (fast ? "есть" : "нет") +
        ". Длинные серии одинаковых ответов - " +
        (same ? "есть" : "нет") +
        ". Отметки требуют проверки в контексте прохождения."
      : "Данных о темпе и сериях ответов пока нет.",
    p.decision.state === "excluded"
      ? "Эксперт исключил результаты из командной статистики. Основание - " +
        decisionRules[p.decision.rule || "expert"].toLowerCase() +
        "."
      : "",
  ]
    .filter(Boolean)
    .join(" ");
};
function context(p: FundPerson): ReportSection[] {
  const f = p.fields;
  const rows = Object.entries(tests).map(([id, name]) => {
    const test = p.tests.find((t) => t.id === id);
    return [
      name,
      get(p, id) ? "Зачтено" : test?.finished ? "Нет зачётного результата" : "Нет данных о завершении",
      test?.finished ? date(test.finished) : DASH,
    ];
  });
  const status = (value?: string, stamp?: string) =>
    value === "Да"
      ? ["Участие подтверждено", stamp || DASH]
      : [value === "Нет" ? "Не участвовал" : "Нет сведений", DASH];
  rows.push(["Деловые игры", ...status(f.games, f.gameDate)]);
  if (p.oralAt) rows.push(["Видеоинтервью", "Завершено", date(p.oralAt)]);
  if (p.writtenAt) rows.push(["Письменные ответы", "Получены", date(p.writtenAt)]);
  if (f.otherInterview) rows.push(["Беседа с экспертом", ...status(f.otherInterview, f.otherDate)]);
  return [
    {
      chapter: "01",
      heading: "Контекст оценки",
      lines: [
        "Цель оценки - определить управленческий потенциал и направления развития руководителя.",
        "Должность и подразделение · " + [p.position, p.unit, office(p)].filter(Boolean).join(" · "),
        f.context || "",
      ].filter(Boolean),
      table: table(["Метод", "Участие", "Дата"], rows),
    },
    {
      heading: "Ограничения",
      lines: [qualityLine(p), f.limitations || none("Дополнительные ограничения эксперт пока не указал.")],
    },
  ];
}
function summary(p: FundPerson, s: FundSettings): ReportSection[] {
  const f = p.fields,
    placement = positionInMatrix(p);
  const bars = competencies.map((c) => ({
    label: c.id + " · " + c.name.ru,
    value: validRating(f[c.id]),
    max: 5,
    benchmark: s.targets[c.id]?.level ?? null,
    caption: f[c.id] || DASH,
    reference: targetsOf(s, c.id),
  }));
  const lines = bars.some((b) => b.value != null) ? [] : [none("Оценок эксперта по компетенциям пока нет.")];
  const strengths = [1, 2, 3].map((n) => [f["strength" + n] || DASH, f["development" + n] || DASH]);
  const data = bars.some((b) => b.value != null || b.benchmark != null || b.caption !== DASH);
  return [
    {
      chapter: "02",
      heading: "Резюме",
      startPage: data || strengths.flat().some((x) => x !== DASH),
      lines,
      ...(data ? { bars, note: targetNote(s) } : {}),
    },
    {
      heading: "Приоритеты",
      lines: strengths.flat().every((x) => x === DASH)
        ? [none("Сильные стороны и зоны развития определяет эксперт.")]
        : [],
      ...(strengths.flat().some((x) => x !== DASH)
        ? { table: table(["Сильные стороны", "Зоны развития"], strengths) }
        : {}),
    },
    {
      heading: "Матрица потенциала 9-box",
      lines: [
        placement.description,
        ...(f.kpi ? ["КПД за 2025–2026 годы · " + f.kpi] : []),
        ...(placement.index != null && placement.reason ? [placement.reason] : []),
      ],
      ...(placement.index != null
        ? {
            matrix: {
              cells: Array.from({ length: 9 }, (_, i) => (placement.index === i ? "●" : "")),
              active: placement.index,
            },
          }
        : {}),
    },
  ];
}
function competencySections(p: FundPerson, s: FundSettings): ReportSection[] {
  const f = p.fields,
    h = profileFor(p);
  const withDetails = competencies.some((c) => f[c.id + "example"] || f[c.id + "source"]);
  const lines = [
    "Шкала экспертной оценки - от 1 до 5. Критичность показывает значимость компетенции для должности по шкале от 1 до 3.",
    !h
      ? none("Точный должностной профиль не подтверждён. Критичность не подставлена.")
      : "profileRow" in h
        ? "Должностной профиль № " + h.profileRow + "."
        : "У совпадающих должностных профилей одинаковая критичность. Номер профиля уточняется.",
    withDetails ? "" : none("Эксперт пока не указал примеры поведения и их источники."),
  ].filter(Boolean);
  const sections: ReportSection[] = [
    {
      chapter: "03",
      heading: "Профиль компетенций",
      lines,
      startPage: true,
      table: table(
        ["Компетенция", "Факт", "Цель", "Критичность"],
        competencies.map((c) => [
          c.id + " · " + c.name.ru,
          f[c.id] || DASH,
          targetsOf(s, c.id),
          String(h?.criticality[c.id] ?? DASH),
        ]),
      ),
      note: targetNote(s),
    },
  ];
  if (withDetails)
    for (const c of competencies) {
      sections.push({
        heading: c.id + " · " + c.name.ru,
        lines: [
          f[c.id + "example"] || none("Нет примера поведения."),
          "Источник - " + (f[c.id + "source"] || "не указан") + ".",
        ],
      });
    }
  return sections;
}
const peerNote =
  "Сравнение с участниками проекта, прошедшими этот тест. Число человек показано для каждого теста. Ноябрь–декабрь 2026 года, Казахстан. Это не национальная норма. Норм по Казахстану нет.";
function testsSection(p: FundPerson, all: FundPerson[]): ReportSection[] {
  const potentialPeers = group(p, all);
  const bars: FundBar[] = [];
  const rows: string[][] = [];
  for (const id of ["verbal", "numerical", "logical"]) {
    const n = points(p, id),
      max = limits[id];
    const raw = potentialPeers
      .filter((q) => sameForm(p, q, id))
      .map((q) => points(q, id))
      .filter(finite);
    const canShow = raw.length >= MIN && p.decision.state !== "excluded" && n != null;
    const med = canShow ? middle(raw) : null,
      rank = n != null && canShow ? percentile(n, raw) : null;
    bars.push({
      label: tests[id],
      max,
      value: n,
      benchmark: med,
      caption: n === null ? DASH : n + " из " + max + " · " + rate(n, max),
      reference: med == null ? DASH : num(med, 1),
    });
    rows.push([
      tests[id],
      n == null ? DASH : String(1 + [40, 55, 70, 85].filter((c) => n * 100 >= max * c).length),
      rank == null ? DASH : String(rank),
      canShow ? String(raw.length) : DASH,
    ]);
  }
  const situational = points(p, "situations");
  const missing = bars.filter((v) => v.value == null).map((v) => v.label);
  return [
    {
      chapter: "04",
      heading: "Результаты тестов",
      startPage: bars.some((b) => b.value != null),
      lines: [
        "Группа сравнения · " + office(p),
        ...(missing.length
          ? [none("Нет зачётного результата по методикам «" + missing.join("», «") + "».")]
          : []),
      ],
      ...(bars.some((b) => b.value != null)
        ? { bars, table: table(["Методика", "Уровень", "Перцентиль", "Человек"], rows) }
        : {}),
      note:
        peerNote +
        " Участник входит в свою группу. При равных баллах учитывается половина совпадений. Сравнение скрыто, если в группе меньше пяти человек, нет результата или участник исключён из статистики.",
    },
    {
      heading: "Как читать результаты",
      lines: [
        "40, 55, 70 и 85% - условные границы платформы, не нормативные. На каждой границе уровень повышается на один. Уровень 1 соответствует результату ниже 40%, уровень 5 - от 85%.",
        "Медиана делит результаты группы пополам. Перцентиль учитывает долю участников с меньшим баллом и половину доли с тем же баллом.",
      ],
    },
    {
      heading: tests.situations,
      lines: [
        situational == null
          ? none("Нет зачётного результата по ситуационному тесту.")
          : "Совпадений с предварительным ключом - " +
            situational +
            " из 28. Результат приведён для справки и не входит в оценку компетенций.",
      ],
    },
  ];
}
function sameForm(p: FundPerson, q: FundPerson, id: string) {
  const t = p.tests.find((v) => v.id === id),
    u = q.tests.find((v) => v.id === id);
  return !!t && !!u && t.versionId === u.versionId && t.keyId === u.keyId;
}
function hidden(p: FundPerson, id: string) {
  return id === "motivation" ? !!p.decision.hideMotivation : !!p.decision.hidePersonality;
}
function scales(p: FundPerson, id: string) {
  const score = get(p, id);
  if (!score || score.reviewRequired || hidden(p, id)) return [];
  return Object.entries(score.scales || {}).flatMap(([code, scale]) => {
    if (!scale?.name?.ru || !finite(scale.mean) || scale.mean < 1 || scale.mean > 5) return [];
    return [{ code, label: scale.name.ru, value: scale.mean }];
  });
}
function surveySections(p: FundPerson, all: FundPerson[]): ReportSection[] {
  const sections: ReportSection[] = [];
  for (const id of ["personality", "motivation"]) {
    const isPersonal = id === "personality",
      source = scales(p, id),
      score = get(p, id);
    const intro: ReportSection = isPersonal
      ? {
          heading: "Личность и мотивация",
          chapter: "05",
          startPage: source.length > 0,
          lines: ["Самооценка участника. Шкалы опросников не входят в балл компетенций."],
        }
      : {
          heading: "Мотивационный профиль",
          startPage: source.length > 0,
          lines: ["Показаны баллы опросника от 1 до 5. Равные баллы занимают одно место."],
        };
    sections.push(intro);
    if (!source.length) {
      intro.lines.push(
        tests[id] +
          ". " +
          (hidden(p, id)
            ? "Профиль не интерпретируется, ответы однообразны."
            : none(
                score?.reviewRequired
                  ? "Интерпретация ждёт проверки эксперта."
                  : "Нет зачётных баллов по шкалам.",
              )),
      );
      continue;
    }
    const peers = group(p, all)
      .filter((q) => sameForm(p, q, id))
      .map((q) => scales(q, id));
    const ranked = [...source].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label, "ru"));
    const sorted = isPersonal ? [...source].sort((a, b) => a.code.localeCompare(b.code, "en")) : ranked;
    function bar(v: (typeof source)[number]): FundBar {
      const cohort = peers.map((r) => r.find((x) => x.code === v.code)?.value).filter(finite);
      const med = cohort.length >= MIN && p.decision.state !== "excluded" ? middle(cohort) : null;
      return {
        label: (isPersonal ? "" : 1 + ranked.findIndex((r) => r.value === v.value) + ". ") + v.label,
        value: v.value,
        max: 5,
        benchmark: med,
        caption: num(v.value),
        reference: med == null ? DASH : num(med),
      };
    }
    const main = isPersonal ? sorted.filter((v) => v.code.length === 1) : sorted;
    const note = "Медиана своей группы · " + office(p) + ". Прочерк означает, что сравнение недоступно.";
    if (isPersonal) {
      sections.push({ heading: "Пять основных шкал личности", lines: [], bars: main.map(bar), note });
      sections.push({ heading: "Личностные особенности в работе", lines: [p.fields.personal || pending] });
      for (const [i, domain] of main.entries()) {
        const details = sorted.filter((s) => s.code !== domain.code && s.code.startsWith(domain.code));
        if (details.length)
          sections.push({
            heading: domain.label + " · грани",
            startPage: i === 2,
            lines: [],
            bars: details.map(bar),
          });
      }
    } else {
      intro.bars = main.map(bar);
      intro.note = note;
      sections.push({ heading: "Мотивы в работе руководителя", lines: [p.fields.motivation || pending] });
    }
    if (source.length !== (isPersonal ? 35 : 12)) intro.lines.push(none("Часть шкал не рассчитана."));
  }
  return sections;
}
export function individualDocument(p: FundPerson, all: FundPerson[], settings: FundSettings): ReportDocument {
  const f = p.fields;
  const narrative = (keys: string[], captions: string[]) =>
    keys.some((k) => f[k]) ? keys.map((k, i) => captions[i] + " · " + (f[k] || "нет данных")) : [pending];
  const sections: ReportSection[] = [
    ...context(p),
    ...summary(p, settings),
    ...competencySections(p, settings),
    ...testsSection(p, all),
    ...surveySections(p, all),
    {
      chapter: "06",
      heading: "Управленческий стиль",
      startPage: scales(p, "motivation").length >= 10,
      lines: narrative(["style", "assets", "barriers"], ["Рабочий стиль", "Где помогает", "Где мешает"]),
    },
    {
      chapter: "07",
      heading: "Заключение",
      lines: narrative(["potential", "readiness"], ["Потенциал", "Готовность к большей ответственности"]),
      ...(competencies.some((c) => f[c.id + "fit"])
        ? {
            table: table(
              ["Компетенция", "Соответствие требуемому уровню"],
              competencies.map((c) => [c.id + " · " + c.name.ru, f[c.id + "fit"] || "Нет данных"]),
            ),
          }
        : { note: none("Эксперт ещё не указал соответствие требуемым уровням.") }),
    },
  ];
  const plans: ReportSection[] = [];
  for (let i = 1; i <= 3; i++) {
    const v = (s: string) => f["plan" + i + s];
    const pairs = [
      ["goal", "Цель"],
      ["action", "Действие"],
      ["format", "Формат"],
      ["due", "Срок"],
      ["success", "Критерий прогресса"],
      ["support", "Поддержка"],
    ];
    if (v("code") || pairs.some(([k]) => v(k)))
      plans.push({
        heading: "Цель " + i + " · " + (v("code") || "компетенция не указана"),
        lines: [],
        table: table(
          ["Параметр", "План"],
          pairs.map(([k, t]) => [t, v(k) || "Нет данных"]),
        ),
      });
  }
  sections.push(
    {
      chapter: "08",
      heading: "План развития",
      startPage: plans.length > 0,
      lines: plans.length ? [] : [none("Эксперт пока не указал цели и действия по развитию.")],
    },
    ...plans,
  );
  return {
    format: "fund-person",
    title: p.name,
    subtitle: [p.position, p.unit, part(p)].filter(Boolean).join(" · "),
    sections,
    text: editorial(f),
  };
}

const mean = (ns: number[]) => ns.reduce((a, b) => a + b, 0) / ns.length;
const coverage = (
  items: FundPerson[],
  yes: (p: FundPerson) => boolean,
  known: (p: FundPerson) => boolean = () => true,
) => {
  const n = items.filter(yes).length,
    records = items.filter(known).length;
  if (records === 0) return "Нет данных";
  if (records < MIN && records < items.length) return DASH;
  return String(n) + (records === items.length ? "" : " из " + records + " с данными");
};
function pair(a: number[], b: number[]) {
  // Publish paired comparisons only when both sides are large enough.
  return a.length >= MIN && b.length >= MIN ? [a, b] : null;
}
function displayMean(a: number[]) {
  return num(mean(a)) + " · " + a.length + " чел.";
}
function matches(p: FundPerson, code: string) {
  return validRating(p.fields[code]);
}
function testValues(group: FundPerson[], id: string) {
  const results = group.filter((p) => points(p, id) != null);
  if (results.some((q) => !sameForm(results[0], q, id))) return [];
  return results.map((v) => points(v, id) as number);
}
function spread(a: number[]) {
  return num(middle(a)!, 1) + " · " + Math.min(...a) + "–" + Math.max(...a) + " · " + a.length + " чел.";
}
function matrixSections(people: FundPerson[]): ReportSection[] {
  const rows = people
    .map((p) => ({ name: p.name, ...positionInMatrix(p) }))
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  const absent = rows.filter((r) => r.index === null);
  const placed = rows.filter((r) => r.index !== null);
  const parts = Array.from({ length: 9 }, (_, i) => placed.filter((p) => p.index === i));
  const mayBreakDown =
    parts.every((x) => x.length === 0 || x.length >= MIN) && (absent.length === 0 || absent.length >= MIN);
  const showNames = absent.length >= MIN && (placed.length === 0 || placed.length >= MIN);
  const lines = [
    "Координаты определяет эксперт по данным о КПД за 2025–2026 годы и оценкам всех восьми компетенций.",
  ];
  if (!placed.length) lines.push(none("Участников с полным набором данных для размещения пока нет."));
  else if (!mayBreakDown) lines.push("Разбивка скрыта для защиты малых групп.");
  else lines.push("В ячейках показано число участников.");
  const sections: ReportSection[] = [
    {
      chapter: "04",
      heading: "Матрица потенциала 9-box",
      lines,
      startPage: placed.length > 0,
      ...(placed.length && mayBreakDown ? { matrix: { cells: parts.map((x) => String(x.length)) } } : {}),
    },
  ];
  if (absent.length) {
    const same = absent.every((x) => x.reason === absent[0].reason);
    const pairs = Array.from({ length: Math.ceil(absent.length / 2) }, (_, i) => [
      absent[2 * i].name,
      absent[2 * i + 1]?.name || "",
    ]);
    sections.push({
      heading: "Не размещены",
      lines: showNames
        ? ["Всего " + absent.length + " человек.", ...(same ? [absent[0].reason + "."] : [])]
        : ["Список скрыт для защиты малых групп."],
      ...(showNames
        ? {
            table: same
              ? table(["Участник", "Участник"], pairs)
              : table(
                  ["Участник", "Основание"],
                  absent.map((x) => [x.name, x.reason]),
                ),
          }
        : {}),
    });
  }
  return sections;
}
export function teamDocument(people: FundPerson[], s: FundSettings): ReportDocument {
  const t = s.team,
    kept = people.filter((p) => p.decision.state !== "excluded");
  const excluded = people.filter((p) => p.decision.state === "excluded");
  const offices = [people.filter((p) => p.block === "ГО"), people.filter((p) => p.block === "РФ")];
  const [go, rf] = offices.map((a) => a.filter((p) => p.decision.state !== "excluded"));
  const directors = rf.filter((p) => role(p.position) === "директор");
  const deputies = rf.filter((p) => role(p.position) === "заместительдиректора");
  const coverGroups = offices.every((a) => a.length >= MIN) ? offices : [];
  const coverageRows = coverGroups.map((a) => [
    part(a[0]),
    String(a.length),
    coverage(a, complete),
    coverage(
      a,
      (p) => p.fields.games === "Да",
      (p) => !!p.fields.games,
    ),
    coverage(a, (p) => !!p.oralAt),
    coverage(a, (p) => !!p.writtenAt),
    coverage(
      a,
      (p) => p.fields.otherInterview === "Да",
      (p) => !!p.fields.otherInterview,
    ),
  ]);
  const counted = kept.filter(complete).length;
  const commentary = [
    "В списке " +
      people.length +
      " человек. Все шесть тестов завершили " +
      people.filter(complete).length +
      ". Полный комплект зачтённых тестов в статистике - " +
      counted +
      ".",
    "ГО - головной офис. РФ - региональные филиалы. Внутри ГО разбивка по должностям не приводится. Прочерк скрывает малую группу или сравнение, для которого не хватает данных.",
    "По каждому тесту учтены только зачтённые результаты этой методики. Отметки о качестве прохождения не исключают участника автоматически.",
    excluded.length
      ? "По решению эксперта исключено из статистики - " + excluded.length + "."
      : "Эксперт никого не исключил из статистики.",
    ...Object.entries(decisionRules).flatMap(([k, v]) => {
      const n = excluded.filter((p) => p.decision.rule === k).length;
      return n ? [v + " - " + n + "."] : [];
    }),
    t.limitations || "",
  ].filter(Boolean);
  const sections: ReportSection[] = [
    {
      chapter: "01",
      heading: "Охват оценки",
      lines: commentary,
      ...(coverageRows.length
        ? {
            table: table(["Блок", "Всего", "6 тестов", "Игры", "Видео", "Письменно", "Беседа"], coverageRows),
            note: "Видео, письменные ответы и беседы учитываются раздельно. Один человек может участвовать в нескольких форматах.",
          }
        : { note: "Разбивка доступна для двух групп по пять и более человек." }),
    },
  ];
  const bars: FundBar[] = [],
    byBlock: string[][] = [],
    byRole: string[][] = [];
  const scores = (people: FundPerson[], id: string) => people.map((p) => matches(p, id)).filter(finite);
  for (const c of competencies) {
    const label = c.id + " · " + c.name.ru;
    const officeScores = scores(go, c.id),
      branchScores = scores(rf, c.id),
      both = pair(officeScores, branchScores);
    const full = scores(kept, c.id);
    const overall = full.length >= MIN ? mean(full) : null;
    bars.push({
      label,
      value: overall,
      max: 5,
      benchmark: s.targets[c.id]?.level ?? null,
      caption: overall == null ? DASH : displayMean(full),
      reference: targetsOf(s, c.id),
    });
    byBlock.push([label, ...(both ? both.map(displayMean) : [DASH, DASH])]);
    const d = scores(directors, c.id),
      z = scores(deputies, c.id);
    // If a few people have unknown roles, the branch total would reveal their mean by subtraction.
    const other = branchScores.length - d.length - z.length;
    const split = other > 0 && other < MIN ? null : pair(d, z);
    byRole.push([label, ...(split ? split.map(displayMean) : [DASH, DASH])]);
  }
  sections.push({
    chapter: "02",
    heading: "Компетенции",
    lines: bars.some((b) => b.value != null)
      ? [
          "Показаны средний балл, число оценённых участников и целевой уровень. Отметка «Не наблюдалось» в средний балл не входит.",
        ]
      : [none("Нет пяти оценок по одной компетенции. Оценки вносит эксперт.")],
    bars,
    note: targetNote(s),
  });
  const compare = (heading: string, rows: string[][], a: string, b: string) => {
    const ok = rows.some((row) => row[1] !== DASH);
    sections.push({
      heading,
      lines: ok
        ? []
        : [none("Для сравнения нужны оценки минимум пяти человек в обеих группах и защита малых подгрупп.")],
      ...(ok ? { table: table(["Компетенция", a, b], rows) } : {}),
    });
  };
  compare("Головной офис и филиалы", byBlock, "ГО", "РФ");
  compare("Директора и заместители в филиалах", byRole, "Директора", "Заместители");
  const rows = Object.keys(limits).map((id) => {
    const a = testValues(go, id),
      b = testValues(rf, id),
      both = pair(a, b);
    return [tests[id], String(limits[id]), ...(both ? both.map(spread) : [DASH, DASH])];
  });
  sections.push({
    chapter: "03",
    heading: "Тесты по группам",
    lines: [
      "Для каждой группы приведены медиана, диапазон от минимума до максимума и число участников. При разном составе методик или недостаточном размере групп сравнение скрыто.",
    ],
    table: table(["Методика", "Макс.", "ГО", "РФ"], rows),
    note: "Для управленческих ситуаций учитывается число совпадений с предварительным ключом из 28. Результат справочный. Сравнение внутри проекта в Казахстане за ноябрь–декабрь 2026 года не является национальной нормой.",
  });
  sections.push(...matrixSections(kept));
  sections.push(
    { chapter: "05", heading: "Сильные стороны группы", lines: [t.strengths || pending] },
    { heading: "Зоны развития", lines: [t.areas || pending] },
    {
      heading: "Программа развития",
      lines: [t.program || none("Эксперт пока не представил программу развития.")],
    },
  );
  return {
    format: "fund-team",
    title: "Командный отчёт",
    subtitle: "Оценка руководителей · Даму · 2026",
    sections,
    text: editorial(t),
  };
}
