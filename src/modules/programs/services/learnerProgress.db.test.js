import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import {
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  hasLocalTestMongo,
} from "../../../test/localMongo.js";

const sendProgramNudgeEmail = vi.fn().mockResolvedValue({ ok: true });
vi.mock("../../../config/email.js", async (importOriginal) => ({
  ...(await importOriginal()),
  sendProgramNudgeEmail,
}));

const { config } = await import("../../../config/env.js");
const { makeCourse, makeProgram, makeUser, joinProgram } = await import("../../../test/fixtures.js");
const { Enrollment } = await import("../../enrollments/models/Enrollment.js");
const { LessonProgress } = await import("../../courses/models/LessonProgress.js");
const { Notification } = await import("../../notifications/models/Notification.js");
const UserProgram = (await import("../models/UserProgram.js")).default;
const { classifyLearner, canNudge } = await import("./learnerProgressService.js");
const programRoutes = (await import("../routes/programs.js")).default;

const app = express();
app.use(express.json());
app.use("/api/v1/programs", programRoutes);

const tokenFor = (user) =>
  jwt.sign({ userId: user._id.toString(), tokenType: "access" }, config.jwt.secret, { expiresIn: "5m" });

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (n) => new Date(Date.now() - n * DAY);

describe("classifyLearner", () => {
  const now = new Date("2026-12-29T12:00:00Z");
  const ago = (n) => new Date(now.getTime() - n * DAY);

  it("treats recent activity as on track and old activity as stalled", () => {
    expect(classifyLearner({ completed: false, lastActivityAt: ago(3), joinedAt: ago(40), now })).toBe("ON_TRACK");
    expect(classifyLearner({ completed: false, lastActivityAt: ago(20), joinedAt: ago(40), now })).toBe("STALLED");
  });

  it("gives new members time before calling them stalled", () => {
    expect(classifyLearner({ completed: false, lastActivityAt: null, joinedAt: ago(2), now })).toBe("NOT_STARTED");
    expect(classifyLearner({ completed: false, lastActivityAt: null, joinedAt: ago(30), now })).toBe("STALLED");
  });

  it("respects a custom threshold and never flags finished learners", () => {
    expect(classifyLearner({ completed: false, lastActivityAt: ago(5), joinedAt: ago(9), now, stalledDays: 3 })).toBe("STALLED");
    expect(classifyLearner({ completed: true, lastActivityAt: ago(300), joinedAt: ago(400), now })).toBe("COMPLETED");
  });

  it("allows a nudge only after the cooldown", () => {
    expect(canNudge(null, now)).toBe(true);
    expect(canNudge(new Date(now.getTime() - 24 * 60 * 60 * 1000), now)).toBe(false);
    expect(canNudge(new Date(now.getTime() - 4 * DAY), now)).toBe(true);
  });
});

describe.skipIf(!hasLocalTestMongo)("program learner progress (local MongoDB)", () => {
  beforeAll(() => connectTestDatabase("learner_progress"));
  afterAll(() => disconnectTestDatabase());
  beforeEach(async () => {
    sendProgramNudgeEmail.mockClear();
    await clearTestDatabase();
  });

  async function setup() {
    const admin = await makeUser({ role: "ADMIN" });
    const program = await makeProgram(admin);
    const first = await makeCourse({ owner: admin, program, lessons: 2 });
    const second = await makeCourse({ owner: admin, program, lessons: 1 });

    const active = await makeUser({ name: "Ada Active" });
    const stalled = await makeUser({ name: "Sam Stalled" });
    const fresh = await makeUser({ name: "Nia New" });
    const done = await makeUser({ name: "Dee Done" });

    const memberships = {};
    for (const [user, joined, status] of [
      [active, 30, "ACTIVE"],
      [stalled, 40, "ACTIVE"],
      [fresh, 1, "ACTIVE"],
      [done, 60, "COMPLETED"],
    ]) {
      memberships[user.name] = await joinProgram(user, program, status);
      await UserProgram.updateOne({ _id: memberships[user.name]._id }, { $set: { enrolledAt: daysAgo(joined) } });
    }

    const lesson = first.lessons[0];
    await LessonProgress.create({
      userId: active._id, courseId: first.course._id, lessonId: lesson._id,
      completed: true, completedAt: daysAgo(2), lastAccessedAt: daysAgo(2),
    });
    await LessonProgress.create({
      userId: stalled._id, courseId: first.course._id, lessonId: lesson._id,
      completed: true, completedAt: daysAgo(25), lastAccessedAt: daysAgo(25),
    });
    for (const course of [first.course, second.course]) {
      await Enrollment.create({ userId: done._id, courseId: course._id, status: "COMPLETED", progressPct: 100, completedAt: daysAgo(10) });
    }
    await Enrollment.create({ userId: active._id, courseId: first.course._id, status: "ACTIVE", progressPct: 50 });

    return { admin, program, first, second, active, stalled, fresh, done };
  }

  it("reports each learner's standing, stalled learners first", async () => {
    const { admin, program, first, active, stalled, fresh, done } = await setup();

    const res = await request(app)
      .get(`/api/v1/programs/${program._id}/learner-progress`)
      .set("Authorization", `Bearer ${tokenFor(admin)}`);

    expect(res.status).toBe(200);
    const { summary, learners, courses } = res.body.data;
    expect(summary).toMatchObject({ total: 4, STALLED: 1, ON_TRACK: 1, NOT_STARTED: 1, COMPLETED: 1 });
    expect(learners.map((l) => l.name)).toEqual([stalled.name, fresh.name, active.name, done.name]);

    const sam = learners[0];
    expect(sam.daysInactive).toBeGreaterThanOrEqual(24);
    expect(sam.nextCourse.id).toBe(first.course._id.toString());
    expect(sam.canNudge).toBe(true);

    const dee = learners.find((l) => l.name === done.name);
    expect(dee).toMatchObject({ completedCourses: 2, totalCourses: 2, percent: 100, canNudge: false });
    expect(courses[0]).toMatchObject({ completed: 1, started: 2 });
  });

  it("uses the stalledDays threshold from the query", async () => {
    const { admin, program } = await setup();
    const res = await request(app)
      .get(`/api/v1/programs/${program._id}/learner-progress?stalledDays=1`)
      .set("Authorization", `Bearer ${tokenFor(admin)}`);
    // Ada (active 2 days ago), Sam, and Nia (joined a day ago, nothing done) all pass a 1-day threshold.
    expect(res.body.data.summary.STALLED).toBe(3);
    expect(res.body.data.stalledDays).toBe(1);
  });

  it("nudges active learners once, and skips finished or recently nudged ones", async () => {
    const { admin, program, stalled, done } = await setup();
    const send = () =>
      request(app)
        .post(`/api/v1/programs/${program._id}/nudges`)
        .set("Authorization", `Bearer ${tokenFor(admin)}`)
        .send({ userIds: [stalled._id.toString(), done._id.toString()], message: "We miss you!" });

    const first = await send();
    expect(first.status).toBe(200);
    expect(first.body.data.nudged).toEqual([stalled._id.toString()]);
    expect(first.body.data.skipped).toEqual([{ userId: done._id.toString(), reason: "COMPLETED" }]);

    const notification = await Notification.findOne({ userId: stalled._id });
    expect(notification).toMatchObject({ type: "ADMIN_MESSAGE", message: "We miss you!", link: `/dashboard/programs/${program._id}` });
    await vi.waitFor(() => expect(sendProgramNudgeEmail).toHaveBeenCalledTimes(1));

    const membership = await UserProgram.findOne({ userId: stalled._id, programId: program._id });
    expect(membership.nudgeCount).toBe(1);
    expect(membership.lastNudgedAt).toBeInstanceOf(Date);

    const second = await send();
    expect(second.body.data.nudged).toEqual([]);
    expect(second.body.data.skipped).toContainEqual({ userId: stalled._id.toString(), reason: "RECENTLY_NUDGED" });
    expect(await Notification.countDocuments({ userId: stalled._id })).toBe(1);
  });

  it("is only for program staff", async () => {
    const { program, active } = await setup();
    const outsider = await makeUser({ role: "INSTRUCTOR" });
    for (const user of [active, outsider]) {
      const res = await request(app)
        .get(`/api/v1/programs/${program._id}/learner-progress`)
        .set("Authorization", `Bearer ${tokenFor(user)}`);
      expect(res.status).toBe(403);
      const nudge = await request(app)
        .post(`/api/v1/programs/${program._id}/nudges`)
        .set("Authorization", `Bearer ${tokenFor(user)}`)
        .send({ userIds: [active._id.toString()] });
      expect(nudge.status).toBe(403);
    }
    expect(await Notification.countDocuments({})).toBe(0);
  });
});
