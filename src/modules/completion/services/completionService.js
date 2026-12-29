import { Lesson } from "../../courses/models/Lesson.js";
import { Course } from "../../courses/models/Course.js";
import { LessonProgress } from "../../courses/models/LessonProgress.js";
import { Assessment } from "../../assessments/models/Assessment.js";
import { AssessmentSubmission } from "../../assessments/models/AssessmentSubmission.js";
import { Enrollment } from "../../enrollments/models/Enrollment.js";
import { User } from "../../users/models/User.js";
import Program from "../../programs/models/Program.js";
import UserProgram from "../../programs/models/UserProgram.js";
import { computeCourseCompletion, computeProgramCompletion } from "./completionRules.js";
import { onCourseCompleted, onProgramCompleted } from "./completionHooks.js";

export async function getCourseCompletionForUser(userId, courseId) {
  const [lessons, lessonProgress, assessments] = await Promise.all([
    Lesson.find({ courseId, isPublished: true }).select("_id").sort({ order: 1 }).lean(),
    LessonProgress.find({ userId, courseId }).lean(),
    Assessment.find({ courseId, isPublished: true })
      .select("_id title type isAutoGraded passingScore")
      .sort({ createdAt: 1 })
      .lean(),
  ]);

  const submissions = assessments.length
    ? await AssessmentSubmission.find({
        userId,
        assessmentId: { $in: assessments.map((a) => a._id) },
      })
        .select("assessmentId status passed percentage")
        .lean()
    : [];

  return computeCourseCompletion({ lessons, lessonProgress, assessments, submissions });
}

/**
 * Recomputes a learner's progress for one course and marks it COMPLETED once every
 * lesson is done and every assessment is satisfied. Completion is sticky: content
 * added later does not take a finished course (or its certificate) away.
 */
export async function evaluateCourseCompletion(userId, courseId, { notify = true } = {}) {
  const enrollment = await Enrollment.findOne({
    userId,
    courseId,
    status: { $in: ["ACTIVE", "COMPLETED"] },
  });
  const completion = await getCourseCompletionForUser(userId, courseId);
  if (!enrollment) {
    return { completion, enrollment: null, newlyCompleted: false, program: null, certificate: null };
  }

  const wasCompleted = enrollment.status === "COMPLETED";
  enrollment.progressPct = wasCompleted ? 100 : completion.progressPct;
  enrollment.lastAccessedAt = new Date();

  const newlyCompleted = !wasCompleted && completion.courseComplete;
  if (newlyCompleted) {
    enrollment.status = "COMPLETED";
    enrollment.progressPct = 100;
    enrollment.completedAt = new Date();
  }
  await enrollment.save();

  let certificate = null;
  if (newlyCompleted) {
    ({ certificate } = await onCourseCompleted({ enrollment, completion, notify }));
  }

  const course = await Course.findById(courseId).select("programId title").lean();
  const program = course?.programId
    ? await evaluateProgramCompletion(userId, course.programId, { notify })
    : null;

  return { completion, enrollment, newlyCompleted, program, certificate, courseTitle: course?.title ?? null };
}

export async function getProgramCompletionForUser(userId, programId) {
  const courses = await Course.find({ programId, status: "PUBLISHED" })
    .select("_id title")
    .sort({ createdAt: 1 })
    .lean();
  const enrollments = await Enrollment.find({
    userId,
    courseId: { $in: courses.map((c) => c._id) },
  })
    .select("courseId status progressPct")
    .lean();
  const byCourse = new Map(enrollments.map((e) => [e.courseId.toString(), e]));

  const courseStates = courses.map((course) => {
    const enrollment = byCourse.get(course._id.toString());
    return {
      courseId: course._id.toString(),
      title: course.title,
      status: enrollment?.status ?? null,
      progressPct: enrollment?.progressPct ?? 0,
    };
  });

  return { ...computeProgramCompletion(courseStates), courses: courseStates };
}

export async function evaluateProgramCompletion(userId, programId, { notify = true } = {}) {
  const userProgram = await UserProgram.findOne({
    userId,
    programId,
    status: { $in: ["ACTIVE", "COMPLETED"] },
  });
  const completion = await getProgramCompletionForUser(userId, programId);
  if (!userProgram) {
    return { completion, userProgram: null, newlyCompleted: false, certificate: null };
  }

  const wasCompleted = userProgram.status === "COMPLETED";
  const newlyCompleted = !wasCompleted && completion.programComplete;

  if (newlyCompleted) {
    await userProgram.complete();
  } else if (!wasCompleted) {
    userProgram.completionPercentage = completion.completionPercentage;
    await userProgram.save();
  }

  const program = await Program.findById(programId).select("name code");
  let certificate = null;
  if (newlyCompleted) {
    const user = await User.findById(userId).select("name email");
    if (user && program) {
      ({ certificate } = await onProgramCompleted({ user, program, userProgram, notify }));
    }
  }

  return { completion, userProgram, newlyCompleted, certificate, programName: program?.name ?? null };
}

/** Shape returned to the learner after an action that can change completion. */
export function toCompletionPayload({ completion, newlyCompleted, program, certificate, courseTitle = null }) {
  return {
    ...completion,
    courseTitle,
    courseNewlyCompleted: Boolean(newlyCompleted),
    certificate: certificate
      ? { id: certificate._id.toString(), credentialId: certificate.credentialId, type: certificate.type }
      : null,
    program: program
      ? {
          programId: program.userProgram?.programId?.toString() ?? null,
          name: program.programName ?? null,
          completionPercentage: program.completion.completionPercentage,
          completedCourses: program.completion.completedCourses,
          totalCourses: program.completion.totalCourses,
          programComplete: program.completion.programComplete,
          programNewlyCompleted: Boolean(program.newlyCompleted),
          certificate: program.certificate
            ? {
                id: program.certificate._id.toString(),
                credentialId: program.certificate.credentialId,
                type: program.certificate.type,
              }
            : null,
        }
      : null,
  };
}
