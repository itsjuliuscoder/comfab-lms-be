import mongoose from "mongoose";
import Program from "../models/Program.js";
import UserProgram from "../models/UserProgram.js";
import { Course } from "../../courses/models/Course.js";
import { LessonProgress } from "../../courses/models/LessonProgress.js";
import { Enrollment } from "../../enrollments/models/Enrollment.js";
import { AssessmentSubmission } from "../../assessments/models/AssessmentSubmission.js";
import { Certificate } from "../../certificates/models/Certificate.js";
import { createNotification } from "../../notifications/services/notificationService.js";
import { sendProgramNudgeEmail } from "../../../config/email.js";
import { config } from "../../../config/env.js";
import { logger } from "../../../utils/logger.js";

export const DEFAULT_STALLED_DAYS = 14;
/** A learner can't be nudged again within this window, so admins can't spam them. */
export const NUDGE_COOLDOWN_HOURS = 72;
export const MAX_NUDGE_BATCH = 200;

const DAY_MS = 24 * 60 * 60 * 1000;

const maxDate = (...dates) =>
  dates.filter(Boolean).reduce((latest, date) => (!latest || date > latest ? date : latest), null);

/**
 * Where a learner stands. Pure, so the thresholds are easy to test.
 *  - COMPLETED: finished the program.
 *  - NOT_STARTED: no activity yet, but joined recently.
 *  - STALLED: no activity for `stalledDays` (or never started, and joined longer ago than that).
 *  - ON_TRACK: active recently.
 */
export function classifyLearner({ completed, lastActivityAt, joinedAt, now = new Date(), stalledDays = DEFAULT_STALLED_DAYS }) {
  if (completed) return "COMPLETED";
  const threshold = now.getTime() - stalledDays * DAY_MS;
  if (!lastActivityAt) {
    return joinedAt && new Date(joinedAt).getTime() < threshold ? "STALLED" : "NOT_STARTED";
  }
  return new Date(lastActivityAt).getTime() < threshold ? "STALLED" : "ON_TRACK";
}

export const daysSince = (date, now = new Date()) =>
  date ? Math.max(0, Math.floor((now.getTime() - new Date(date).getTime()) / DAY_MS)) : null;

export const canNudge = (lastNudgedAt, now = new Date()) =>
  !lastNudgedAt || now.getTime() - new Date(lastNudgedAt).getTime() >= NUDGE_COOLDOWN_HOURS * 60 * 60 * 1000;

/** Owner, coordinator or platform admin. */
export function canManageProgram(program, user) {
  if (!program || !user) return false;
  if (["SUPER_ADMIN", "ADMIN"].includes(user.role)) return true;
  const userId = user._id?.toString();
  return [program.ownerId, program.coordinatorId].some((id) => id && id.toString() === userId);
}

const STATUS_ORDER = { STALLED: 0, NOT_STARTED: 1, ON_TRACK: 2, COMPLETED: 3 };

/**
 * Per-learner progress for one program, for the admin view.
 * Returns null when the program doesn't exist.
 */
export async function getProgramLearnerProgress(programId, { stalledDays = DEFAULT_STALLED_DAYS, now = new Date() } = {}) {
  if (!mongoose.isValidObjectId(programId)) return null;
  const program = await Program.findById(programId).select("name code ownerId coordinatorId").lean();
  if (!program) return null;

  const [courses, members] = await Promise.all([
    Course.find({ programId, status: "PUBLISHED" }).select("title").sort({ createdAt: 1 }).lean(),
    UserProgram.find({
      programId,
      programRole: { $ne: "INSTRUCTOR" },
      status: { $in: ["ACTIVE", "COMPLETED"] },
    })
      .populate("userId", "name email avatar")
      .lean(),
  ]);

  const learners = members.filter((member) => member.userId);
  const userIds = learners.map((member) => member.userId._id);
  const courseIds = courses.map((course) => course._id);

  const [enrollments, lessonActivity, submissionActivity, certificates] = userIds.length
    ? await Promise.all([
        Enrollment.find({ userId: { $in: userIds }, courseId: { $in: courseIds } })
          .select("userId courseId status progressPct")
          .lean(),
        LessonProgress.aggregate([
          { $match: { userId: { $in: userIds }, courseId: { $in: courseIds } } },
          {
            $group: {
              _id: "$userId",
              lastAccessedAt: { $max: "$lastAccessedAt" },
              lastCompletedAt: { $max: "$completedAt" },
              lessonsCompleted: { $sum: { $cond: ["$completed", 1, 0] } },
            },
          },
        ]),
        AssessmentSubmission.aggregate([
          { $match: { userId: { $in: userIds }, courseId: { $in: courseIds } } },
          { $group: { _id: "$userId", lastSubmittedAt: { $max: "$submitTime" } } },
        ]),
        Certificate.find({ type: "PROGRAM", programId, status: "ISSUED", userId: { $in: userIds } })
          .select("userId credentialId issuedAt")
          .lean(),
      ])
    : [[], [], [], []];

  const byUser = (rows, key = "_id") => new Map(rows.map((row) => [row[key].toString(), row]));
  const lessonsByUser = byUser(lessonActivity);
  const submissionsByUser = byUser(submissionActivity);
  const certificatesByUser = byUser(certificates, "userId");
  const enrollmentsByUser = new Map();
  for (const enrollment of enrollments) {
    const key = enrollment.userId.toString();
    if (!enrollmentsByUser.has(key)) enrollmentsByUser.set(key, new Map());
    enrollmentsByUser.get(key).set(enrollment.courseId.toString(), enrollment);
  }

  const courseFunnel = courses.map((course) => ({ courseId: course._id.toString(), title: course.title, started: 0, completed: 0 }));

  const rows = learners.map((member) => {
    const user = member.userId;
    const key = user._id.toString();
    const lessons = lessonsByUser.get(key);
    const submissions = submissionsByUser.get(key);
    const userEnrollments = enrollmentsByUser.get(key) || new Map();

    let completedCourses = 0;
    let nextCourse = null;
    courses.forEach((course, index) => {
      const enrollment = userEnrollments.get(course._id.toString());
      const done = enrollment?.status === "COMPLETED";
      if (done) {
        completedCourses += 1;
        courseFunnel[index].completed += 1;
      }
      if (done || (enrollment?.progressPct || 0) > 0) courseFunnel[index].started += 1;
      if (!done && !nextCourse) nextCourse = { id: course._id.toString(), title: course.title };
    });

    const totalCourses = courses.length;
    const completed = member.status === "COMPLETED" || (totalCourses > 0 && completedCourses === totalCourses);
    const lastActivityAt = maxDate(lessons?.lastAccessedAt, lessons?.lastCompletedAt, submissions?.lastSubmittedAt);
    const status = classifyLearner({ completed, lastActivityAt, joinedAt: member.enrolledAt, now, stalledDays });
    const certificate = certificatesByUser.get(key);

    return {
      userId: key,
      name: user.name,
      email: user.email,
      avatar: user.avatar || null,
      joinedAt: member.enrolledAt,
      status,
      completedCourses,
      totalCourses,
      percent: totalCourses ? Math.round((completedCourses / totalCourses) * 100) : 0,
      lessonsCompleted: lessons?.lessonsCompleted || 0,
      lastActivityAt,
      daysInactive: daysSince(lastActivityAt || member.enrolledAt, now),
      nextCourse: completed ? null : nextCourse,
      lastNudgedAt: member.lastNudgedAt || null,
      nudgeCount: member.nudgeCount || 0,
      canNudge: !completed && canNudge(member.lastNudgedAt, now),
      certificate: certificate ? { credentialId: certificate.credentialId, issuedAt: certificate.issuedAt } : null,
    };
  });

  rows.sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      (b.daysInactive ?? 0) - (a.daysInactive ?? 0) ||
      a.name.localeCompare(b.name)
  );

  const summary = { total: rows.length, COMPLETED: 0, ON_TRACK: 0, NOT_STARTED: 0, STALLED: 0 };
  for (const row of rows) summary[row.status] += 1;

  return {
    program: { id: program._id.toString(), name: program.name, code: program.code },
    stalledDays,
    nudgeCooldownHours: NUDGE_COOLDOWN_HOURS,
    summary,
    courses: courseFunnel,
    learners: rows,
  };
}

/**
 * Sends an in-app notification (and an email in the background) to each learner,
 * skipping anyone who isn't an active member, has finished, or was nudged recently.
 */
export async function nudgeLearners(programId, { userIds, message = null, sender, now = new Date() }) {
  const program = await Program.findById(programId).select("name").lean();
  if (!program) return null;

  const uniqueIds = [...new Set(userIds.map(String))].slice(0, MAX_NUDGE_BATCH);
  const members = await UserProgram.find({ programId, userId: { $in: uniqueIds } })
    .populate("userId", "name email")
    .lean();
  const membersByUser = new Map(members.filter((m) => m.userId).map((m) => [m.userId._id.toString(), m]));

  const resumeLink = `/dashboard/programs/${programId}`;
  const nudged = [];
  const skipped = [];

  for (const userId of uniqueIds) {
    const member = membersByUser.get(userId);
    if (!member || member.programRole === "INSTRUCTOR") {
      skipped.push({ userId, reason: "NOT_A_MEMBER" });
      continue;
    }
    if (member.status !== "ACTIVE") {
      skipped.push({ userId, reason: member.status === "COMPLETED" ? "COMPLETED" : "NOT_ACTIVE" });
      continue;
    }
    if (!canNudge(member.lastNudgedAt, now)) {
      skipped.push({ userId, reason: "RECENTLY_NUDGED" });
      continue;
    }

    // Claim the slot first so two admins clicking at once can't double-send.
    const claimed = await UserProgram.updateOne(
      {
        _id: member._id,
        $or: [
          { lastNudgedAt: { $exists: false } },
          { lastNudgedAt: null },
          { lastNudgedAt: { $lte: new Date(now.getTime() - NUDGE_COOLDOWN_HOURS * 60 * 60 * 1000) } },
        ],
      },
      { $set: { lastNudgedAt: now }, $inc: { nudgeCount: 1 } }
    );
    if (!claimed.modifiedCount) {
      skipped.push({ userId, reason: "RECENTLY_NUDGED" });
      continue;
    }

    try {
      await createNotification({
        userId: member.userId._id,
        type: "ADMIN_MESSAGE",
        title: `Your next step in ${program.name}`,
        message: message || "Your progress is saved. Pick up where you left off whenever you're ready.",
        link: resumeLink,
        data: { programId: programId.toString(), kind: "PROGRAM_NUDGE" },
        priority: "MEDIUM",
      });
    } catch (error) {
      logger.error("Failed to create nudge notification:", error);
    }

    void Promise.resolve()
      .then(() =>
        sendProgramNudgeEmail(member.userId, program, {
          message,
          senderName: sender?.name || null,
          resumeUrl: `${config.app.clientUrl}${resumeLink}`,
        })
      )
      .catch((error) => logger.error("Failed to send nudge email:", error));

    nudged.push(userId);
  }

  logger.info("Program nudges sent", {
    programId: programId.toString(),
    nudged: nudged.length,
    skipped: skipped.length,
    senderId: sender?._id?.toString(),
  });

  return { nudged, skipped };
}
