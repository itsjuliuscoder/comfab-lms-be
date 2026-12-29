import mongoose from "mongoose";
import { Course } from "../../courses/models/Course.js";
import { Lesson } from "../../courses/models/Lesson.js";
import { Enrollment } from "../../enrollments/models/Enrollment.js";
import { Certificate } from "../../certificates/models/Certificate.js";
import Program from "../../programs/models/Program.js";
import UserProgram from "../../programs/models/UserProgram.js";
import { getCourseCompletionForUser } from "./completionService.js";

const courseState = (completion, enrollment) => {
  if (enrollment?.status === "COMPLETED" || completion.courseComplete) return "COMPLETED";
  if (completion.completedCount > 0 || completion.assessments.some((a) => a.satisfied)) return "IN_PROGRESS";
  return "NOT_STARTED";
};

/**
 * Everything the learner's program journey map needs, in course order.
 * Returns null when the learner isn't a member of the program.
 */
export async function getProgramJourneyForUser(userId, programId) {
  if (!mongoose.isValidObjectId(programId)) return null;
  const userProgram = await UserProgram.findOne({
    userId,
    programId,
    status: { $in: ["PENDING", "ACTIVE", "COMPLETED"] },
  }).lean();
  if (!userProgram) return null;

  const [program, courses, enrollments, certificates] = await Promise.all([
    Program.findById(programId).select("name code description").lean(),
    Course.find({ programId, status: "PUBLISHED" })
      .select("title summary thumbnailUrl estimatedDuration difficulty")
      .sort({ createdAt: 1 })
      .lean(),
    Enrollment.find({ userId }).select("courseId status").lean(),
    Certificate.find({ userId, status: "ISSUED", $or: [{ programId }, { type: "COURSE" }] }).lean(),
  ]);
  if (!program) return null;

  const enrollmentByCourse = new Map(enrollments.map((e) => [e.courseId.toString(), e]));
  const courseCertificate = new Map(
    certificates.filter((c) => c.type === "COURSE").map((c) => [c.courseId?.toString(), c])
  );
  const programCertificate = certificates.find((c) => c.type === "PROGRAM" && c.programId?.toString() === String(programId));

  const lessonCounts = await Lesson.aggregate([
    { $match: { courseId: { $in: courses.map((c) => c._id) }, isPublished: true } },
    { $group: { _id: "$courseId", count: { $sum: 1 } } },
  ]);
  const lessonCountByCourse = new Map(lessonCounts.map((row) => [row._id.toString(), row.count]));

  const nodes = [];
  for (const course of courses) {
    const id = course._id.toString();
    const completion = await getCourseCompletionForUser(userId, course._id);
    const enrollment = enrollmentByCourse.get(id);
    const certificate = courseCertificate.get(id);
    nodes.push({
      courseId: id,
      title: course.title,
      summary: course.summary ?? null,
      thumbnailUrl: course.thumbnailUrl ?? null,
      estimatedDuration: course.estimatedDuration ?? null,
      lessonCount: lessonCountByCourse.get(id) ?? 0,
      enrolled: Boolean(enrollment && enrollment.status !== "WITHDRAWN"),
      state: courseState(completion, enrollment),
      progressPct: enrollment?.status === "COMPLETED" ? 100 : completion.progressPct,
      completedLessons: completion.completedCount,
      totalLessons: completion.totalCount,
      assessments: completion.assessments.map((a) => ({
        assessmentId: a.assessmentId,
        title: a.title,
        passed: a.satisfied,
        bestScore: a.bestScore,
        passingScore: a.passingScore,
      })),
      certificate: certificate ? { id: certificate._id.toString(), credentialId: certificate.credentialId } : null,
    });
  }

  const completedCourses = nodes.filter((n) => n.state === "COMPLETED").length;
  const next = nodes.find((n) => n.state === "IN_PROGRESS") ?? nodes.find((n) => n.state !== "COMPLETED");

  return {
    program: {
      id: program._id.toString(),
      name: program.name,
      code: program.code,
      description: program.description || null,
    },
    membership: {
      status: userProgram.status,
      completionPercentage: nodes.length ? Math.round((completedCourses / nodes.length) * 100) : 0,
      completedAt: userProgram.completedAt ?? null,
    },
    courses: nodes,
    completedCourses,
    totalCourses: nodes.length,
    nextCourseId: next?.courseId ?? null,
    certificate: programCertificate
      ? { id: programCertificate._id.toString(), credentialId: programCertificate.credentialId }
      : null,
  };
}
