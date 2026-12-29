import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  hasLocalTestMongo,
} from "../../../test/localMongo.js";

const hooks = vi.hoisted(() => ({
  onCourseCompleted: vi.fn(async () => ({ certificate: null })),
  onProgramCompleted: vi.fn(async () => ({ certificate: null })),
}));
vi.mock("./completionHooks.js", () => hooks);

const { makeCourse, makeProgram, makeUser, joinProgram } = await import("../../../test/fixtures.js");
const { evaluateCourseCompletion } = await import("./completionService.js");
const {
  syncProgramCourseEnrollments,
  enrollProgramMembersInCourse,
} = await import("../../programs/services/programCourseAccessService.js");
const { Enrollment } = await import("../../enrollments/models/Enrollment.js");
const { LessonProgress } = await import("../../courses/models/LessonProgress.js");
const { AssessmentSubmission } = await import("../../assessments/models/AssessmentSubmission.js");
const { Course } = await import("../../courses/models/Course.js");
const UserProgram = (await import("../../programs/models/UserProgram.js")).default;

const completeLessons = (user, course, lessons) =>
  Promise.all(
    lessons.map((lesson) =>
      LessonProgress.create({ userId: user._id, courseId: course._id, lessonId: lesson._id, completed: true, completedAt: new Date() })
    )
  );

describe.skipIf(!hasLocalTestMongo)("completion + program course access (local MongoDB)", () => {
  beforeAll(() => connectTestDatabase("completion"));
  afterAll(() => disconnectTestDatabase());
  beforeEach(async () => {
    await clearTestDatabase();
    vi.clearAllMocks();
  });

  it("enrolls a program member in every published course, but not drafts or withdrawn courses", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const learner = await makeUser();
    const program = await makeProgram(admin);
    const a = await makeCourse({ owner: admin, program });
    const b = await makeCourse({ owner: admin, program });
    await makeCourse({ owner: admin, program, status: "DRAFT" });
    await Enrollment.create({ userId: learner._id, courseId: b.course._id, status: "WITHDRAWN" });

    const result = await syncProgramCourseEnrollments(learner._id, program._id);

    expect(result).toEqual({ created: 1, totalCourses: 2 });
    const enrollments = await Enrollment.find({ userId: learner._id }).lean();
    expect(enrollments.find((e) => e.courseId.equals(a.course._id)).status).toBe("ACTIVE");
    expect(enrollments.find((e) => e.courseId.equals(b.course._id)).status).toBe("WITHDRAWN");
  });

  it("enrolls existing members when a program course is published later", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const learner = await makeUser();
    const pending = await makeUser();
    const program = await makeProgram(admin);
    await joinProgram(learner, program, "ACTIVE");
    await joinProgram(pending, program, "PENDING");
    const { course } = await makeCourse({ owner: admin, program, status: "DRAFT" });

    expect((await enrollProgramMembersInCourse(course._id)).created).toBe(0);
    await Course.updateOne({ _id: course._id }, { status: "PUBLISHED" });
    expect((await enrollProgramMembersInCourse(course._id)).created).toBe(1);
    expect(await Enrollment.countDocuments({ courseId: course._id, userId: pending._id })).toBe(0);
  });

  it("does not complete a course until its quiz is passed, then completes course and program", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const learner = await makeUser();
    const program = await makeProgram(admin);
    const first = await makeCourse({ owner: admin, program, lessons: 2, quiz: true });
    const second = await makeCourse({ owner: admin, program, lessons: 1 });
    await joinProgram(learner, program);
    await syncProgramCourseEnrollments(learner._id, program._id);

    await completeLessons(learner, first.course, first.lessons);
    let result = await evaluateCourseCompletion(learner._id, first.course._id);
    expect(result.completion.lessonsComplete).toBe(true);
    expect(result.newlyCompleted).toBe(false);
    expect(result.enrollment.status).toBe("ACTIVE");
    expect(result.enrollment.progressPct).toBe(67);

    await AssessmentSubmission.create({
      assessmentId: first.assessment._id,
      courseId: first.course._id,
      userId: learner._id,
      attemptNumber: 1,
      startTime: new Date(),
      status: "GRADED",
      passed: true,
      percentage: 100,
      totalScore: 10,
      maxPossibleScore: 10,
    });
    result = await evaluateCourseCompletion(learner._id, first.course._id);
    expect(result.newlyCompleted).toBe(true);
    expect(result.enrollment.status).toBe("COMPLETED");
    expect(hooks.onCourseCompleted).toHaveBeenCalledTimes(1);
    expect(result.program.completion.completionPercentage).toBe(50);
    expect(result.program.newlyCompleted).toBe(false);

    // Re-evaluating a finished course must not fire the completion hook again.
    await evaluateCourseCompletion(learner._id, first.course._id);
    expect(hooks.onCourseCompleted).toHaveBeenCalledTimes(1);

    await completeLessons(learner, second.course, second.lessons);
    result = await evaluateCourseCompletion(learner._id, second.course._id);
    expect(result.program.newlyCompleted).toBe(true);
    expect(hooks.onProgramCompleted).toHaveBeenCalledTimes(1);
    const membership = await UserProgram.findOne({ userId: learner._id, programId: program._id });
    expect(membership.status).toBe("COMPLETED");
    expect(membership.completionPercentage).toBe(100);
  });
});
