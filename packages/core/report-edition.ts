import type { TeamDecisionView } from "./team-decision";

export type EditionStatus = "draft" | "review" | "approved";
export const statusNames = { draft: "Черновик", review: "На проверке", approved: "Утверждён" } as const;
export const editorialFields = {
  conclusion: "Заключение эксперта",
  recommendations: "Рекомендации",
  risks: "Риски",
  manager: "Страница для руководителя",
} as const;
export type EditionText = Record<keyof typeof editorialFields, string>;
export const blankText: EditionText = { conclusion: "", recommendations: "", risks: "", manager: "" };

export type ReportSection = { heading: string; lines: string[] };
export type ReportDocument = {
  title: string;
  subtitle: string;
  sections: ReportSection[];
  text: Partial<EditionText>;
};
export type ReportEntry = {
  id: string;
  kind: "individual" | "team";
  title: string;
  campaign: string;
  version: number;
  approvedAt: string;
  filename: string;
};
export type PublicReport = ReportEntry & { document: ReportDocument };
export type ReviewEdition = {
  id: string;
  subjectKey: string;
  version: number;
  status: EditionStatus;
  createdAt: string;
  approvedAt: string | null;
  supersededAt: string | null;
};
export type ReviewerData = {
  people: {
    id: string;
    name: string;
    unit: string;
    completed: number;
    total: number;
    evidenceKey: string;
    evidence: Array<{
      testId: string;
      title: string;
      flags: string[];
      pendingReview: boolean;
      invalidProfile: boolean;
      fast: number | null;
      timed: number | null;
      longestRun: number | null;
    }>;
    decision: TeamDecisionView;
    reason: string;
    decidedAt: string | null;
  }[];
  editions: ReviewEdition[];
};
export type ReportRights = {
  individual: boolean;
  team: boolean;
  risks: boolean;
  manager: boolean;
};
export const rightsLabels = {
  individual: "Индивидуальные отчёты",
  team: "Командный отчёт",
  risks: "Риски",
  manager: "Страница для руководителя",
} as const;
export type GrantData = {
  experts: { id: string; name: string; email: string }[];
  reviewerId: string | null;
  available: { individual: boolean; team: boolean };
  recipients: Array<
    ReportRights & {
      membershipId: string;
      email: string;
      name: string;
      writtenReference: string;
      revokedAt: string | null;
    }
  >;
  events: { actor: string; createdAt: string; action: string; title: string }[];
};
