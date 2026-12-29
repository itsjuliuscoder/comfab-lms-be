import { Course } from "../../courses/models/Course.js";
import { Enrollment } from "../../enrollments/models/Enrollment.js";
import UserProgram from "../models/UserProgram.js";
import { createNotification } from "../../notifications/services/notificationService.js";
import { logger } from "../../../utils/logger.js";

/**
 * Upserts ACTIVE course enrollments without touching existing ones, so a learner who
 * withdrew from a course is not silently re-enrolled. Program members skip course
 * capacity checks: being accepted into the program is the access decision.
 */
async function upsertEnrollments(pairs) {
  if (pairs.length === 0) return 0;
  const now = new Date();
  const result = await Enrollment.bulkWrite(
    pairs.map(({ userId, courseId }) => ({
      updateOne: {
        filter: { userId, courseId },
        update: {
          $setOnInsert: {
            userId,
            courseId,
            status: "ACTIVE",
            progressPct: 0,
            enrolledAt: now,
            lastAccessedAt: now,
          },
        },
        upsert: true,
      },
    })),
    { ordered: false }
  );
  return result.upsertedCount ?? 0;
}

/** Gives an ACTIVE program participant an enrollment in every published program course. */
export async function syncProgramCourseEnrollments(userId, programId) {
  const courses = await Course.find({ programId, status: "PUBLISHED" }).select("_id").lean();
  const created = await upsertEnrollments(courses.map((course) => ({ userId, courseId: course._id })));
  if (created > 0) {
    logger.info("Program course access synced", {
      userId: userId.toString(),
      programId: programId.toString(),
      created,
    });
  }
  return { created, totalCourses: courses.length };
}

/** When a program course is published, enroll every ACTIVE participant of that program. */
export async function enrollProgramMembersInCourse(courseId) {
  const course = await Course.findById(courseId).select("_id title programId status").lean();
  if (!course?.programId || course.status !== "PUBLISHED") {
    return { created: 0 };
  }

  const members = await UserProgram.find({
    programId: course.programId,
    status: "ACTIVE",
    programRole: { $ne: "INSTRUCTOR" },
  })
    .select("userId")
    .lean();

  const existing = await Enrollment.find({
    courseId: course._id,
    userId: { $in: members.map((m) => m.userId) },
  })
    .select("userId")
    .lean();
  const alreadyEnrolled = new Set(existing.map((e) => e.userId.toString()));
  const newMembers = members.filter((m) => !alreadyEnrolled.has(m.userId.toString()));

  const created = await upsertEnrollments(newMembers.map((m) => ({ userId: m.userId, courseId: course._id })));

  await Promise.all(
    newMembers.map((member) =>
      createNotification({
        userId: member.userId,
        type: "ENROLLMENT",
        title: "New course in your program",
        message: `"${course.title}" was added to your program and is ready for you.`,
        link: `/dashboard/courses/${course._id}/learn`,
        data: { courseId: course._id.toString(), programId: course.programId.toString() },
        priority: "MEDIUM",
      }).catch((error) => logger.error("Failed to notify program member about new course:", error))
    )
  );

  return { created };
}

/** Safe wrapper for request handlers: access sync must never fail the main action. */
export async function syncProgramCourseEnrollmentsSafely(userId, programId) {
  try {
    return await syncProgramCourseEnrollments(userId, programId);
  } catch (error) {
    logger.error("Failed to sync program course enrollments:", error);
    return { created: 0, totalCourses: 0 };
  }
}

export async function enrollProgramMembersInCourseSafely(courseId) {
  try {
    return await enrollProgramMembersInCourse(courseId);
  } catch (error) {
    logger.error("Failed to enroll program members in course:", error);
    return { created: 0 };
  }
}
