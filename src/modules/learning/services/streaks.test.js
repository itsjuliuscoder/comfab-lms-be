import { describe, expect, it } from "vitest";
import { computeMilestones, computeStreaks, dayKey } from "./streaks.js";

const at = (iso) => new Date(iso);

describe("computeStreaks", () => {
  const now = at("2026-12-29T15:00:00Z"); // Tuesday

  it("counts a streak that includes today", () => {
    const result = computeStreaks(
      [at("2026-12-27T10:00:00Z"), at("2026-12-28T10:00:00Z"), at("2026-12-29T09:00:00Z")],
      { now }
    );
    expect(result.currentStreak).toBe(3);
    expect(result.activeToday).toBe(true);
  });

  it("keeps yesterday's streak alive until today ends", () => {
    const result = computeStreaks([at("2026-12-27T10:00:00Z"), at("2026-12-28T10:00:00Z")], { now });
    expect(result.currentStreak).toBe(2);
    expect(result.activeToday).toBe(false);
  });

  it("resets after a missed day but remembers the longest run", () => {
    const result = computeStreaks(
      [
        at("2026-12-01T10:00:00Z"),
        at("2026-12-02T10:00:00Z"),
        at("2026-12-03T10:00:00Z"),
        at("2026-12-04T10:00:00Z"),
        at("2026-12-26T10:00:00Z"),
      ],
      { now }
    );
    expect(result.currentStreak).toBe(0);
    expect(result.longestStreak).toBe(4);
  });

  it("counts this week's activity against the goal (weeks start Monday)", () => {
    const result = computeStreaks(
      [at("2026-12-27T10:00:00Z"), at("2026-12-28T10:00:00Z"), at("2026-12-29T09:00:00Z"), at("2026-12-29T11:00:00Z")],
      { now, weeklyGoal: 3 }
    );
    expect(result.thisWeek).toBe(3); // Sunday the 27th belongs to last week
    expect(result.weeklyGoalMet).toBe(true);
    expect(result.week[0]).toMatchObject({ date: "2026-12-28", active: true });
    expect(result.week[1]).toMatchObject({ date: "2026-12-29", isToday: true });
  });

  it("uses the learner's time zone for day boundaries", () => {
    // 23:30 UTC on the 28th is already the 29th in Lagos (UTC+1).
    expect(dayKey(at("2026-12-28T23:30:00Z"), "Africa/Lagos")).toBe("2026-12-29");
    expect(dayKey(at("2026-12-28T23:30:00Z"), "Not/AZone")).toBe("2026-12-28");
  });
});

describe("computeMilestones", () => {
  it("marks earned milestones", () => {
    const milestones = computeMilestones({
      lessonsCompleted: 5,
      coursesCompleted: 1,
      longestStreak: 7,
      certificates: 1,
      programsCompleted: 0,
    });
    const earned = milestones.filter((m) => m.earned).map((m) => m.id);
    expect(earned).toEqual(["first-lesson", "first-course", "streak-7", "first-certificate"]);
  });
});
