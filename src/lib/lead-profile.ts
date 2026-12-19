import { sanitizeHttpUrl, sanitizePhoneDigits, sanitizeSingleLine, sanitizeText } from "./sanitize";

export const DECISION_MAKER_STATUSES = [
  { value: "unknown", label: "Unknown" },
  { value: "owner", label: "Owner / Founder" },
  { value: "decision_maker", label: "Direct Decision-Maker" },
  { value: "procurement", label: "Procurement / Buyer" },
  { value: "influencer", label: "Internal Influencer / Chef / QA" },
  { value: "gatekeeper", label: "Gatekeeper / Reception" },
] as const;

export type DecisionMakerStatus = (typeof DECISION_MAKER_STATUSES)[number]["value"];

export const NEXT_ACTION_TYPES = [
  "Send Sample / Tasting Kit",
  "WhatsApp Rate Card",
  "Discovery Call",
  "Site / Kitchen Visit",
  "Pro-Forma Quote",
  "CSR Proposal",
] as const;

export const QUALIFICATION_CHECKLIST_ITEMS = [
  { key: "legit_business", label: "Legitimate, identifiable buyer / business" },
  { key: "decision_maker_route", label: "Decision-maker or credible procurement route" },
  { key: "specific_need", label: "Specific honey, gifting, manufacturing, or CSR need" },
  { key: "solution_fit", label: "Plausible Honey Palace product fit (verified catalogue)" },
  { key: "sufficient_interest", label: "Sufficient interest to continue" },
  { key: "next_action_confirmed", label: "Concrete next action & date confirmed" },
] as const;

export type QualificationChecklistKey = (typeof QUALIFICATION_CHECKLIST_ITEMS)[number]["key"];

export type QualificationChecklist = Record<QualificationChecklistKey, boolean>;

export const SCORE_RUBRIC_FACTORS = [
  { key: "decision_maker_access", label: "Decision-maker access", max: 2 },
  { key: "problem_clarity", label: "Need / problem clarity", max: 2 },
  { key: "solution_fit", label: "Honey Palace product fit", max: 2 },
  { key: "interest_engagement", label: "Interest / engagement", max: 2 },
  { key: "urgency_next_step", label: "Urgency / next step", max: 2 },
] as const;

export type ScoreRubricKey = (typeof SCORE_RUBRIC_FACTORS)[number]["key"];

export type ScoreRubric = Record<ScoreRubricKey, 0 | 1 | 2>;

export type ResearchProfile = {
  public_observations: string;
  problem_hypothesis: string;
  solution_hypothesis: string;
  current_process: string;
  pain_points: string;
  source_details: string;
  urgency: string;
  primary_objection: string;
};

export type QualificationData = {
  checklist: QualificationChecklist;
  evidence: string;
  next_action: string;
  due_date: string;
  due_time: string;
  rubric: ScoreRubric;
};

export type QualificationGateResult = {
  canQualify: boolean;
  completedChecklistCount: number;
  totalChecklistCount: number;
  hasScheduledAction: boolean;
  missing: string[];
};

const VALID_DM_STATUSES = new Set<string>(DECISION_MAKER_STATUSES.map((s) => s.value));

export function normalizeDecisionMakerStatus(raw?: unknown): DecisionMakerStatus {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "unknown";
  return VALID_DM_STATUSES.has(s) ? (s as DecisionMakerStatus) : "unknown";
}

export function normalizeResearchProfile(raw?: unknown): ResearchProfile {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    public_observations: sanitizeText(obj.public_observations, 2000),
    problem_hypothesis: sanitizeText(obj.problem_hypothesis, 2000),
    solution_hypothesis: sanitizeText(obj.solution_hypothesis, 2000),
    current_process: sanitizeText(obj.current_process, 2000),
    pain_points: sanitizeText(obj.pain_points, 2000),
    source_details: sanitizeText(obj.source_details, 1000),
    urgency: sanitizeSingleLine(obj.urgency, 200),
    primary_objection: sanitizeText(obj.primary_objection, 1000),
  };
}

export function score100To10(score100?: number | null): number {
  const n = Number(score100 ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(0, Math.min(10, Math.round(n / 10)));
}

function distributeScore10ToRubric(score10: number): ScoreRubric {
  const clamped = Math.max(0, Math.min(10, Math.round(score10)));
  const vals: Array<0 | 1 | 2> = [0, 0, 0, 0, 0];
  let rem = clamped;
  // Pass 1: assign 1 point per factor, Pass 2: assign 2nd point
  for (let pass = 0; pass < 2 && rem > 0; pass++) {
    for (let i = 0; i < vals.length && rem > 0; i++) {
      vals[i] = (vals[i] + 1) as 0 | 1 | 2;
      rem--;
    }
  }
  return {
    decision_maker_access: vals[0],
    problem_clarity: vals[1],
    solution_fit: vals[2],
    interest_engagement: vals[3],
    urgency_next_step: vals[4],
  };
}

function clampFactor(v: unknown, fallback: 0 | 1 | 2): 0 | 1 | 2 {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number.parseInt(v, 10) : NaN;
  if (n === 0 || n === 1 || n === 2) return n;
  return fallback;
}

export function normalizeQualification(
  raw?: unknown,
  fallbackScore100?: number | null,
  fallbackNextFollowup?: string | null
): QualificationData {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawCheck =
    obj.checklist && typeof obj.checklist === "object" ? (obj.checklist as Record<string, unknown>) : {};

  const checklist: QualificationChecklist = {
    legit_business: Boolean(rawCheck.legit_business),
    decision_maker_route: Boolean(rawCheck.decision_maker_route),
    specific_need: Boolean(rawCheck.specific_need),
    solution_fit: Boolean(rawCheck.solution_fit),
    sufficient_interest: Boolean(rawCheck.sufficient_interest),
    next_action_confirmed: Boolean(rawCheck.next_action_confirmed),
  };

  const defaultRubric = distributeScore10ToRubric(score100To10(fallbackScore100));
  const rawRubric =
    obj.rubric && typeof obj.rubric === "object" ? (obj.rubric as Record<string, unknown>) : {};

  const rubric: ScoreRubric = {
    decision_maker_access: clampFactor(rawRubric.decision_maker_access, defaultRubric.decision_maker_access),
    problem_clarity: clampFactor(rawRubric.problem_clarity, defaultRubric.problem_clarity),
    solution_fit: clampFactor(rawRubric.solution_fit, defaultRubric.solution_fit),
    interest_engagement: clampFactor(rawRubric.interest_engagement, defaultRubric.interest_engagement),
    urgency_next_step: clampFactor(rawRubric.urgency_next_step, defaultRubric.urgency_next_step),
  };

  let dueDate = sanitizeSingleLine(obj.due_date, 20);
  let dueTime = sanitizeSingleLine(obj.due_time, 10);
  if (!dueDate && fallbackNextFollowup) {
    const dt = new Date(fallbackNextFollowup);
    if (!Number.isNaN(dt.getTime())) {
      dueDate = dt.toISOString().slice(0, 10);
      if (!dueTime) {
        dueTime = dt.toISOString().slice(11, 16);
      }
    }
  }

  return {
    checklist,
    evidence: sanitizeText(obj.evidence, 2000),
    next_action: sanitizeSingleLine(obj.next_action, 160),
    due_date: /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? dueDate : "",
    due_time: /^\d{2}:\d{2}$/.test(dueTime) ? dueTime : "",
    rubric,
  };
}

export function computeScoreFromRubric(rubric: ScoreRubric): {
  score10: number;
  score100: number;
  temperature: "hot" | "warm" | "cold";
} {
  const score10 = Math.max(
    0,
    Math.min(
      10,
      Number(rubric.decision_maker_access || 0) +
        Number(rubric.problem_clarity || 0) +
        Number(rubric.solution_fit || 0) +
        Number(rubric.interest_engagement || 0) +
        Number(rubric.urgency_next_step || 0)
    )
  );
  const score100 = score10 * 10;
  const temperature: "hot" | "warm" | "cold" = score10 >= 8 ? "hot" : score10 >= 4 ? "warm" : "cold";
  return { score10, score100, temperature };
}

/**
 * Hard Qualification Gate:
 * A lead can move to `qualified` ONLY after all 6 checklist items are true
 * AND a concrete next action + due date is scheduled.
 */
export function evaluateQualificationGate(q: QualificationData): QualificationGateResult {
  const missing: string[] = [];
  let completed = 0;

  for (const item of QUALIFICATION_CHECKLIST_ITEMS) {
    if (q.checklist[item.key]) {
      completed++;
    } else {
      missing.push(item.label);
    }
  }

  const hasNextAction = q.next_action.trim().length > 0;
  const hasDueDate = /^\d{4}-\d{2}-\d{2}$/.test(q.due_date.trim());

  if (!hasNextAction) {
    missing.push("Next action type");
  }
  if (!hasDueDate) {
    missing.push("Next action due date");
  }

  return {
    canQualify: completed === QUALIFICATION_CHECKLIST_ITEMS.length && hasNextAction && hasDueDate,
    completedChecklistCount: completed,
    totalChecklistCount: QUALIFICATION_CHECKLIST_ITEMS.length,
    hasScheduledAction: hasNextAction && hasDueDate,
    missing,
  };
}

export function sanitizeWebsiteUrl(raw?: string | null): string | null {
  const s = sanitizeSingleLine(raw, 400).trim();
  if (!s) return null;
  const candidate = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  return sanitizeHttpUrl(candidate);
}

export function sanitizeWhatsappDisplay(raw?: string | null, fallbackPhone?: string | null): string {
  const digits = sanitizePhoneDigits(raw || fallbackPhone);
  return digits || sanitizeSingleLine(raw || fallbackPhone, 40);
}
