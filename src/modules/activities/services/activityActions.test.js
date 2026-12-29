import { describe, expect, it } from "vitest";
import { normalizeActivityAction, normalizeActivityTarget } from "./activityActions.js";

describe("activity action names", () => {
  it("maps the web app's names to stored names", () => {
    expect(normalizeActivityAction("START_LESSON")).toBe("LESSON_VIEWED");
    expect(normalizeActivityAction("COMPLETE_LESSON")).toBe("LESSON_COMPLETED");
    expect(normalizeActivityAction("VIEW_COURSE")).toBe("COURSE_VIEWED");
    expect(normalizeActivityAction("ENROLL_COURSE")).toBe("ENROLLMENT_CREATED");
  });

  it("keeps stored names and drops unknown ones", () => {
    expect(normalizeActivityAction("USER_LOGIN")).toBe("USER_LOGIN");
    expect(normalizeActivityAction("SUBMIT_ASSESSMENT")).toBeNull();
    expect(normalizeActivityAction("")).toBeNull();
  });

  it("falls back to OTHER for unknown targets and drops bad ids", () => {
    expect(normalizeActivityTarget({ type: "ASSESSMENT", id: "abc", model: "Assessment" })).toEqual({
      type: "OTHER",
      name: undefined,
    });
    expect(
      normalizeActivityTarget({ type: "lesson", id: "6b3363711396ad7f1b711d66", model: "Lesson", name: "Intro" })
    ).toEqual({ type: "LESSON", id: "6b3363711396ad7f1b711d66", model: "Lesson", name: "Intro" });
  });
});
