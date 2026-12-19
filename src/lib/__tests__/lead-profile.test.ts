import { describe, expect, it } from "vitest";
import {
  computeScoreFromRubric,
  evaluateQualificationGate,
  normalizeQualification,
  normalizeResearchProfile,
  score100To10,
} from "../lead-profile";

describe("Lead Profile & Qualification Gate", () => {
  it("normalizes research profile safely and truncates invalid types", () => {
    const res = normalizeResearchProfile({
      public_observations: "4-star boutique hotel in Osu",
      problem_hypothesis: "Ad-hoc bulk sourcing",
      solution_hypothesis: "25L raw honey supply + FDA/GSA/Halal certs",
      urgency: "High",
      primary_objection: 12345 as unknown as string,
    });
    expect(res.public_observations).toBe("4-star boutique hotel in Osu");
    expect(res.solution_hypothesis).toBe("25L raw honey supply + FDA/GSA/Halal certs");
    expect(res.primary_objection).toBe("");
    expect(res.current_process).toBe("");
  });

  it("maps 5-factor rubric (0-2 each) to /10, /100, and cold/warm/hot temperatures", () => {
    expect(
      computeScoreFromRubric({
        decision_maker_access: 2,
        problem_clarity: 1,
        solution_fit: 2,
        interest_engagement: 1,
        urgency_next_step: 0,
      })
    ).toEqual({ score10: 6, score100: 60, temperature: "warm" });

    expect(
      computeScoreFromRubric({
        decision_maker_access: 2,
        problem_clarity: 2,
        solution_fit: 2,
        interest_engagement: 2,
        urgency_next_step: 1,
      })
    ).toEqual({ score10: 9, score100: 90, temperature: "hot" });

    expect(
      computeScoreFromRubric({
        decision_maker_access: 1,
        problem_clarity: 1,
        solution_fit: 0,
        interest_engagement: 0,
        urgency_next_step: 0,
      })
    ).toEqual({ score10: 2, score100: 20, temperature: "cold" });
  });

  it("enforces hard qualification gate: blocks until all 6 checklist items + next action + due date are set", () => {
    const incomplete = normalizeQualification({
      checklist: {
        legit_business: true,
        decision_maker_route: true,
        specific_need: true,
        solution_fit: true,
        sufficient_interest: false,
        next_action_confirmed: false,
      },
      next_action: "Send Sample / Tasting Kit",
      due_date: "",
    });
    const gateFail = evaluateQualificationGate(incomplete);
    expect(gateFail.canQualify).toBe(false);
    expect(gateFail.completedChecklistCount).toBe(4);
    expect(gateFail.missing).toContain("Sufficient interest to continue");
    expect(gateFail.missing).toContain("Concrete next action & date confirmed");
    expect(gateFail.missing).toContain("Next action due date");

    const missingScheduleOnly = normalizeQualification({
      checklist: {
        legit_business: true,
        decision_maker_route: true,
        specific_need: true,
        solution_fit: true,
        sufficient_interest: true,
        next_action_confirmed: true,
      },
      next_action: "",
      due_date: "2026-12-20",
    });
    expect(evaluateQualificationGate(missingScheduleOnly).canQualify).toBe(false);

    const complete = normalizeQualification({
      checklist: {
        legit_business: true,
        decision_maker_route: true,
        specific_need: true,
        solution_fit: true,
        sufficient_interest: true,
        next_action_confirmed: true,
      },
      next_action: "Pro-Forma Quote",
      due_date: "2026-12-20",
      due_time: "10:00",
    });
    const gatePass = evaluateQualificationGate(complete);
    expect(gatePass.canQualify).toBe(true);
    expect(gatePass.missing).toEqual([]);
  });

  it("derives default 0-10 rubric and scheduled date from legacy lead fields", () => {
    expect(score100To10(64)).toBe(6);
    const derived = normalizeQualification(null, 64, "2026-12-22T11:30:00.000Z");
    expect(computeScoreFromRubric(derived.rubric).score10).toBe(6);
    expect(derived.due_date).toBe("2026-12-22");
    expect(derived.due_time).toBe("11:30");
  });
});
