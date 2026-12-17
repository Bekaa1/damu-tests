import type { ReportPerson } from "./reporting";
import { invalidProfile } from "./report-policy";

export const decisionRules = {
  speed: "Слишком быстрые ответы",
  series: "Серии одинаковых ответов",
  combined: "Несколько признаков невнимательного заполнения",
  expert: "Индивидуальная проверка качества ответов экспертом",
} as const;
export type DecisionRule = keyof typeof decisionRules;

// This small projection can be frozen in an internal snapshot. The explanation,
// reviewer identity and original evidence are separate internal records.
export type TeamDecisionView = {
  state: "pending" | "included" | "excluded";
  revision: number;
  rule?: DecisionRule;
  hidePersonality: boolean;
  hideMotivation?: boolean;
  inScope: boolean;
};

type Subject = Pick<ReportPerson, "results" | "teamDecision">;
export function excludedFromTeam(person: Subject) {
  // Historical snapshots did not carry a decision. Re-render them as originally computed.
  if (!person.teamDecision) return invalidProfile(person);
  return (
    !person.teamDecision.inScope ||
    person.teamDecision.state === "excluded" ||
    person.results.some((r) => r.score?.validity?.eligible === false || r.score?.excluded)
  );
}

export function suppressedResult(person: Subject, result: Subject["results"][number]) {
  return (
    !result.score ||
    result.score.reviewRequired ||
    Boolean(
      person.teamDecision &&
        (result.score.excluded ||
          result.score.validity?.eligible === false ||
          (person.teamDecision.hidePersonality && result.testId === "personality") ||
          (person.teamDecision.hideMotivation && result.testId === "motivation")),
    )
  );
}

export function qualityEvidence(results: Subject["results"]) {
  return results.flatMap((r) => {
    const score = r.score;
    if (!score) return [];
    const q = score.responseQuality;
    const flags = Array.isArray(score.qualityFlags)
      ? score.qualityFlags.filter((flag: unknown): flag is string => typeof flag === "string")
      : [];
    if (!flags.length && !score.reviewRequired && !score.invalidProfile) return [];
    return [
      {
        testId: r.testId,
        title: typeof r.name === "string" ? r.name : r.name?.ru || r.testId,
        flags,
        pendingReview: Boolean(score.reviewRequired),
        invalidProfile: Boolean(score.invalidProfile),
        fast: q?.fastAnswers ?? null,
        timed: q?.timedAnswers ?? null,
        longestRun: q?.longestRun ?? null,
      },
    ];
  });
}
