import { describe, expect, it } from "vitest";
import {
  computeCourseCompletion,
  computeProgramCompletion,
  isAssessmentSatisfied,
} from "./completionRules.js";

const lessons = [{ _id: "l1" }, { _id: "l2" }];
const quiz = { _id: "q1", title: "Quiz", type: "QUIZ", isAutoGraded: true, passingScore: 70 };

describe("computeCourseCompletion", () => {
  it("is not complete when lessons are done but the quiz is not passed", () => {
    const result = computeCourseCompletion({
      lessons,
      lessonProgress: [
        { lessonId: "l1", completed: true },
        { lessonId: "l2", completed: true },
      ],
      assessments: [quiz],
      submissions: [{ assessmentId: "q1", status: "GRADED", passed: false, percentage: 50 }],
    });
    expect(result.lessonsComplete).toBe(true);
    expect(result.courseComplete).toBe(false);
    expect(result.progressPct).toBe(67);
    expect(result.pendingAssessments.map((a) => a.assessmentId)).toEqual(["q1"]);
    expect(result.assessments[0].bestScore).toBe(50);
  });

  it("is complete once every lesson is done and the quiz is passed", () => {
    const result = computeCourseCompletion({
      lessons,
      lessonProgress: [
        { lessonId: "l1", completed: true },
        { lessonId: "l2", completed: true },
      ],
      assessments: [quiz],
      submissions: [{ assessmentId: "q1", status: "GRADED", passed: true, percentage: 90 }],
    });
    expect(result.courseComplete).toBe(true);
    expect(result.progressPct).toBe(100);
  });

  it("is complete with lessons only when a course has no assessments", () => {
    const result = computeCourseCompletion({
      lessons,
      lessonProgress: [
        { lessonId: "l1", completed: true },
        { lessonId: "l2", completed: true },
      ],
    });
    expect(result.courseComplete).toBe(true);
  });

  it("never completes an empty course", () => {
    expect(computeCourseCompletion({}).courseComplete).toBe(false);
  });
});

describe("isAssessmentSatisfied", () => {
  it("accepts a submitted attempt for manually graded assessments", () => {
    const essay = { _id: "e1", type: "ASSIGNMENT", isAutoGraded: false };
    expect(isAssessmentSatisfied(essay, [{ assessmentId: "e1", status: "SUBMITTED" }])).toBe(true);
    expect(isAssessmentSatisfied(essay, [{ assessmentId: "e1", status: "IN_PROGRESS" }])).toBe(false);
  });

  it("accepts a submitted survey", () => {
    const survey = { _id: "s1", type: "SURVEY", isAutoGraded: true };
    expect(isAssessmentSatisfied(survey, [{ assessmentId: "s1", status: "GRADED", passed: false }])).toBe(true);
  });
});

describe("computeProgramCompletion", () => {
  it("averages course progress and completes only when every course is complete", () => {
    expect(
      computeProgramCompletion([
        { courseId: "c1", status: "COMPLETED", progressPct: 100 },
        { courseId: "c2", status: "ACTIVE", progressPct: 40 },
      ])
    ).toEqual({ completionPercentage: 70, programComplete: false, completedCourses: 1, totalCourses: 2 });

    expect(
      computeProgramCompletion([
        { courseId: "c1", status: "COMPLETED", progressPct: 100 },
        { courseId: "c2", status: "COMPLETED", progressPct: 100 },
      ]).programComplete
    ).toBe(true);
  });

  it("never completes a program with no courses", () => {
    expect(computeProgramCompletion([]).programComplete).toBe(false);
  });
});
