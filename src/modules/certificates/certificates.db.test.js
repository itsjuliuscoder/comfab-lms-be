import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import jwt from "jsonwebtoken";
import request from "supertest";
import {
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  hasLocalTestMongo,
} from "../../test/localMongo.js";

vi.mock("../enrollments/services/enrollmentNotificationService.js", () => ({
  notifyCourseCompleted: vi.fn(),
  notifyProgramCompleted: vi.fn(),
  notifyEnrollmentCompletedIfNeeded: vi.fn(),
}));

const { config } = await import("../../config/env.js");
const { makeCourse, makeProgram, makeUser, joinProgram } = await import("../../test/fixtures.js");
const { Enrollment } = await import("../enrollments/models/Enrollment.js");
const { Certificate } = await import("./models/Certificate.js");
const { issueCourseCertificate, revokeCertificate, reissueCertificate } = await import(
  "./services/certificateService.js"
);
const { evaluateCourseCompletion } = await import("../completion/services/completionService.js");
const { LessonProgress } = await import("../courses/models/LessonProgress.js");
const certificateRoutes = (await import("./routes/certificates.js")).default;

const app = express();
app.use(express.json());
app.use("/api/v1/certificates", certificateRoutes);

const tokenFor = (user) =>
  jwt.sign({ userId: user._id.toString(), tokenType: "access" }, config.jwt.secret, { expiresIn: "5m" });

async function completedCourseFor(learner) {
  const admin = await makeUser({ role: "ADMIN" });
  const program = await makeProgram(admin);
  const { course } = await makeCourse({ owner: admin, program, lessons: 1 });
  const enrollment = await Enrollment.create({
    userId: learner._id,
    courseId: course._id,
    status: "COMPLETED",
    progressPct: 100,
    completedAt: new Date(),
  });
  return { admin, program, course, enrollment };
}

describe.skipIf(!hasLocalTestMongo)("certificates (local MongoDB)", () => {
  beforeAll(() => connectTestDatabase("certificates"));
  afterAll(() => disconnectTestDatabase());
  beforeEach(() => clearTestDatabase());

  it("issues one certificate per learner and course, even when asked twice at once", async () => {
    const learner = await makeUser({ name: "Amaka Learner" });
    const { enrollment, course } = await completedCourseFor(learner);

    const [first, second] = await Promise.all([
      issueCourseCertificate(enrollment),
      issueCourseCertificate(enrollment),
    ]);

    expect(first.certificate._id.equals(second.certificate._id)).toBe(true);
    expect(await Certificate.countDocuments({ userId: learner._id, courseId: course._id })).toBe(1);
    expect(first.certificate.recipientName).toBe("Amaka Learner");
    expect((await Enrollment.findById(enrollment._id)).certificateIssued).toBe(true);
  });

  it("refuses to issue for an unfinished course", async () => {
    const learner = await makeUser();
    const { enrollment } = await completedCourseFor(learner);
    enrollment.status = "ACTIVE";
    await expect(issueCourseCertificate(enrollment)).rejects.toThrow(/incomplete/);
  });

  it("keeps the enrollment flag in sync on revoke and reissue", async () => {
    const learner = await makeUser();
    const { enrollment } = await completedCourseFor(learner);
    const { certificate } = await issueCourseCertificate(enrollment);

    await revokeCertificate(certificate._id, { reason: "Issued in error" });
    expect((await Enrollment.findById(enrollment._id)).certificateIssued).toBe(false);

    const restored = await reissueCertificate(certificate._id);
    expect(restored.status).toBe("ISSUED");
    expect(restored.credentialId).toBe(certificate.credentialId);
    expect((await Enrollment.findById(enrollment._id)).certificateIssued).toBe(true);
  });

  it("issues course and program certificates when the learner finishes", async () => {
    const admin = await makeUser({ role: "ADMIN" });
    const learner = await makeUser();
    const program = await makeProgram(admin);
    const { course, lessons } = await makeCourse({ owner: admin, program, lessons: 1 });
    await joinProgram(learner, program);
    await Enrollment.create({ userId: learner._id, courseId: course._id });
    await LessonProgress.create({
      userId: learner._id,
      courseId: course._id,
      lessonId: lessons[0]._id,
      completed: true,
      completedAt: new Date(),
    });

    const result = await evaluateCourseCompletion(learner._id, course._id);

    expect(result.certificate?.type).toBe("COURSE");
    expect(result.program.certificate?.type).toBe("PROGRAM");
    expect(await Certificate.countDocuments({ userId: learner._id })).toBe(2);
  });

  describe("routes", () => {
    it("verifies a valid certificate publicly with minimal data", async () => {
      const learner = await makeUser({ name: "Public Name" });
      const { enrollment } = await completedCourseFor(learner);
      const { certificate } = await issueCourseCertificate(enrollment);

      const res = await request(app).get(`/api/v1/certificates/verify/${certificate.credentialId.toLowerCase()}`);

      expect(res.status).toBe(200);
      expect(res.body.data.certificate).toMatchObject({ status: "ISSUED", recipientName: "Public Name" });
      expect(res.body.data.certificate.userId).toBeUndefined();
    });

    it("shows revoked certificates as revoked and unknown IDs as not found", async () => {
      const learner = await makeUser();
      const { enrollment } = await completedCourseFor(learner);
      const { certificate } = await issueCourseCertificate(enrollment);
      await revokeCertificate(certificate._id, { reason: "x" });

      const revoked = await request(app).get(`/api/v1/certificates/verify/${certificate.credentialId}`);
      expect(revoked.body.data.certificate.status).toBe("REVOKED");

      const unknown = await request(app).get("/api/v1/certificates/verify/CNF-26-ZZZZZZ");
      expect(unknown.status).toBe(404);
    });

    it("lets only the owner (or an admin) download or read a certificate", async () => {
      const learner = await makeUser();
      const stranger = await makeUser();
      const { enrollment, admin } = await completedCourseFor(learner);
      const { certificate } = await issueCourseCertificate(enrollment);

      const denied = await request(app)
        .get(`/api/v1/certificates/${certificate._id}/download`)
        .set("Authorization", `Bearer ${tokenFor(stranger)}`);
      expect(denied.status).toBe(403);

      const own = await request(app)
        .get(`/api/v1/certificates/${certificate._id}`)
        .set("Authorization", `Bearer ${tokenFor(learner)}`);
      expect(own.status).toBe(200);
      expect(own.body.data.certificate.verifyUrl).toContain(certificate.credentialId);

      const asAdmin = await request(app)
        .get(`/api/v1/certificates/${certificate._id}`)
        .set("Authorization", `Bearer ${tokenFor(admin)}`);
      expect(asAdmin.status).toBe(200);
    });

    it("lists only the learner's own certificates", async () => {
      const learner = await makeUser();
      const other = await makeUser();
      await issueCourseCertificate((await completedCourseFor(learner)).enrollment);
      await issueCourseCertificate((await completedCourseFor(other)).enrollment);

      const res = await request(app)
        .get("/api/v1/certificates/me")
        .set("Authorization", `Bearer ${tokenFor(learner)}`);
      expect(res.body.data.certificates).toHaveLength(1);
    });

    it("keeps the admin list and revoke actions admin-only", async () => {
      const learner = await makeUser();
      const { enrollment, admin } = await completedCourseFor(learner);
      const { certificate } = await issueCourseCertificate(enrollment);

      const asLearner = await request(app)
        .post(`/api/v1/certificates/${certificate._id}/revoke`)
        .set("Authorization", `Bearer ${tokenFor(learner)}`)
        .send({ reason: "nope" });
      expect(asLearner.status).toBe(403);

      const list = await request(app)
        .get("/api/v1/certificates?search=" + certificate.credentialId)
        .set("Authorization", `Bearer ${tokenFor(admin)}`);
      expect(list.status).toBe(200);
      expect(list.body.data.data).toHaveLength(1);
    });
  });
});
