import { createHash } from "node:crypto";
import type { TeamDecision } from "@prisma/client";
import type { DecisionRule, TeamDecisionView } from "../../../packages/core/team-decision";

export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

type Evidence = { testId: string; testVersionId: string; resultId?: string; score: unknown };

// A decision belongs to the results actually reviewed. A retake must not
// silently inherit an exclusion, even if the same method was assigned again.
export function evidenceKey(results: Evidence[]) {
  return digest(
    results
      .map((r) => [r.testId, r.testVersionId, r.resultId, r.score])
      .sort((a, b) => JSON.stringify(a.slice(0, 3)).localeCompare(JSON.stringify(b.slice(0, 3)))),
  );
}

export function decisionView(
  results: Evidence[],
  previous: TeamDecision | undefined,
  inScope: boolean,
): TeamDecisionView {
  const current = previous && previous.evidenceKey === evidenceKey(results) ? previous : null;
  return {
    state: !current ? "pending" : current.excluded ? "excluded" : "included",
    revision: previous?.revision || 0,
    rule: current?.rule as DecisionRule | undefined,
    hidePersonality: current?.hidePersonality ?? false,
    hideMotivation: current?.hideMotivation ?? false,
    inScope,
  };
}
