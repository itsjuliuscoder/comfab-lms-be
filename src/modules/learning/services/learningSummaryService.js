import { LessonProgress } from "../../courses/models/LessonProgress.js";
import { Lesson } from "../../courses/models/Lesson.js";
import { Course } from "../../courses/models/Course.js";
import { Enrollment } from "../../enrollments/models/Enrollment.js";
import { AssessmentSubmission } from "../../assessments/models/AssessmentSubmission.js";
import { Certificate } from "../../certificates/models/Certificate.js";
import UserProgram from "../../programs/models/UserProgram.js";
import { User } from "../../users/models/User.js";
import { computeMilestones, computeStreaks } from "./streaks.js";

const ACTIVITY_WINDOW_DAYS = 400;

/** Where to pick up: the most recently touched lesson in a course that isn't finished. */
async function findResumePoint(userId) {
  const activeEnrollments = await Enrollment.find({ userId, status: "ACTIVE" })
    .select("courseId progressPct")
    .lean();
  if (activeEnrollments.length === 0) return null;
  const activeCourseIds = activeEnrollments.map((e) => e.courseId);

  const latest = await LessonProgress.findOne({ userId, courseId: { $in: activeCourseIds } })
    .sort({ lastAccessedAt: -1, updatedAt: -1 })
    .lean();

  // Never started anything: suggest the first active course.
  const courseId = latest?.courseId ?? activeCourseIds[0];
  const course = await Course.findById(courseId).select("title thumbnailUrl").lean();
  if (!course) return null;

  const lessons = await Lesson.find({ courseId, isPublished: true }).select("title order sectionId").sort({ order: 1 }).lean();
  const done = new Set(
    (await LessonProgress.find({ userId, courseId, completed: true }).select("lessonId").lean()).map((p) =>
      p.lessonId.toString()
    )
  );
  // Prefer the lesson they were last on if it's unfinished, else the next unfinished one.
  const lastLesson = latest && !latest.completed ? lessons.find((l) => l._id.equals(latest.lessonId)) : null;
  const nextLesson = lastLesson ?? lessons.find((l) => !done.has(l._id.toString())) ?? null;
  const enrollment = activeEnrollments.find((e) => e.courseId.equals(courseId));

  return {
    courseId: courseId.toString(),
    courseTitle: course.title,
    thumbnailUrl: course.thumbnailUrl ?? null,
    lessonId: nextLesson?._id.toString() ?? null,
    lessonTitle: nextLesson?.title ?? null,
    progressPct: enrollment?.progressPct ?? 0,
    completedLessons: done.size,
    totalLessons: lessons.length,
    lastAccessedAt: latest?.lastAccessedAt ?? latest?.updatedAt ?? null,
    hasStarted: Boolean(latest),
  };
}

export async function getLearningSummary(userId, { now = new Date() } = {}) {
  const since = new Date(now.getTime() - ACTIVITY_WINDOW_DAYS * 24 * 60 * 60 * 1000);

  const [user, completedLessons, passedSubmissions, coursesCompleted, certificates, programsCompleted, resume] =
    await Promise.all([
      User.findById(userId).select("preferences").lean(),
      LessonProgress.find({ userId, completed: true, completedAt: { $gte: since } }).select("completedAt").lean(),
      AssessmentSubmission.find({ userId, passed: true, submitTime: { $gte: since } }).select("submitTime").lean(),
      Enrollment.countDocuments({ userId, status: "COMPLETED" }),
      Certificate.countDocuments({ userId, status: "ISSUED" }),
      UserProgram.countDocuments({ userId, status: "COMPLETED" }),
      findResumePoint(userId),
    ]);

  const totalLessonsCompleted = await LessonProgress.countDocuments({ userId, completed: true });
  const timeZone = user?.preferences?.timezone || "UTC";
  const weeklyGoal = user?.preferences?.weeklyLessonGoal ?? 3;

  const streaks = computeStreaks(
    [...completedLessons.map((p) => p.completedAt), ...passedSubmissions.map((s) => s.submitTime)],
    { now, timeZone, weeklyGoal }
  );

  return {
    resume,
    streaks,
    totals: {
      lessonsCompleted: totalLessonsCompleted,
      coursesCompleted,
      certificates,
      programsCompleted,
    },
    milestones: computeMilestones({
      lessonsCompleted: totalLessonsCompleted,
      coursesCompleted,
      longestStreak: streaks.longestStreak,
      certificates,
      programsCompleted,
    }),
  };
}
