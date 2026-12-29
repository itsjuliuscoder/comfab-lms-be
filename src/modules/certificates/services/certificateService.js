import { Certificate } from "../models/Certificate.js";
import { Enrollment } from "../../enrollments/models/Enrollment.js";
import { Course } from "../../courses/models/Course.js";
import { User } from "../../users/models/User.js";
import Program from "../../programs/models/Program.js";
import UserProgram from "../../programs/models/UserProgram.js";
import { config } from "../../../config/env.js";
import { logger } from "../../../utils/logger.js";
import { generateCredentialId, isCredentialIdFormat } from "./credentialId.js";

const DUPLICATE_KEY = 11000;

export const verifyUrlFor = (credentialId) => `${config.app.clientUrl}/verify/${credentialId}`;

/**
 * Creates a certificate once. Safe to call repeatedly or concurrently: an existing
 * certificate for the same learner + course/program is returned instead.
 */
async function createOnce(uniqueFilter, buildDoc) {
  const existing = await Certificate.findOne(uniqueFilter);
  if (existing) return { certificate: existing, isNew: false };

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const certificate = await Certificate.create({ ...buildDoc(), credentialId: generateCredentialId() });
      return { certificate, isNew: true };
    } catch (error) {
      if (error?.code !== DUPLICATE_KEY) throw error;
      const raced = await Certificate.findOne(uniqueFilter);
      if (raced) return { certificate: raced, isNew: false };
      // Otherwise the credential ID collided; try another one.
    }
  }
  throw new Error("Could not allocate a unique credential ID");
}

export async function issueCourseCertificate(enrollment) {
  if (enrollment.status !== "COMPLETED") {
    throw new Error("Cannot issue a certificate for an incomplete course");
  }
  const [user, course] = await Promise.all([
    User.findById(enrollment.userId).select("name"),
    Course.findById(enrollment.courseId).select("title programId"),
  ]);
  if (!user || !course) throw new Error("Learner or course not found");
  const program = course.programId ? await Program.findById(course.programId).select("name") : null;

  const result = await createOnce(
    { type: "COURSE", userId: enrollment.userId, courseId: enrollment.courseId },
    () => ({
      type: "COURSE",
      userId: enrollment.userId,
      courseId: enrollment.courseId,
      programId: course.programId ?? null,
      enrollmentId: enrollment._id,
      recipientName: user.name,
      title: course.title,
      programName: program?.name ?? null,
      completedAt: enrollment.completedAt ?? new Date(),
    })
  );

  if (result.certificate.status === "ISSUED") {
    await Enrollment.updateOne(
      { _id: enrollment._id },
      { $set: { certificateIssued: true, certificateIssuedAt: result.certificate.issuedAt } }
    );
  }
  return result;
}

export async function issueProgramCertificate(userProgram) {
  if (userProgram.status !== "COMPLETED") {
    throw new Error("Cannot issue a certificate for an incomplete program");
  }
  const [user, program] = await Promise.all([
    User.findById(userProgram.userId).select("name"),
    Program.findById(userProgram.programId).select("name"),
  ]);
  if (!user || !program) throw new Error("Learner or program not found");

  const result = await createOnce(
    { type: "PROGRAM", userId: userProgram.userId, programId: userProgram.programId },
    () => ({
      type: "PROGRAM",
      userId: userProgram.userId,
      programId: userProgram.programId,
      userProgramId: userProgram._id,
      recipientName: user.name,
      title: program.name,
      programName: program.name,
      completedAt: userProgram.completedAt ?? new Date(),
    })
  );

  await UserProgram.updateOne(
    { _id: userProgram._id },
    { $addToSet: { certificates: result.certificate._id } }
  );
  return result;
}

async function setEnrollmentFlag(certificate, issued) {
  if (certificate.type !== "COURSE") return;
  await Enrollment.updateOne(
    { userId: certificate.userId, courseId: certificate.courseId },
    { $set: { certificateIssued: issued, certificateIssuedAt: issued ? certificate.issuedAt : null } }
  );
}

export async function revokeCertificate(certificateId, { reason, revokedBy }) {
  const certificate = await Certificate.findById(certificateId);
  if (!certificate) return null;
  certificate.status = "REVOKED";
  certificate.revokedAt = new Date();
  certificate.revokedReason = reason || null;
  certificate.revokedBy = revokedBy || null;
  await certificate.save();
  await setEnrollmentFlag(certificate, false);
  logger.info("Certificate revoked", { credentialId: certificate.credentialId });
  return certificate;
}

/** Restores a revoked certificate and refreshes its name/title snapshot. Keeps the credential ID. */
export async function reissueCertificate(certificateId) {
  const certificate = await Certificate.findById(certificateId);
  if (!certificate) return null;
  const user = await User.findById(certificate.userId).select("name");
  const source =
    certificate.type === "COURSE"
      ? await Course.findById(certificate.courseId).select("title")
      : await Program.findById(certificate.programId).select("name");

  if (user?.name) certificate.recipientName = user.name;
  if (source) certificate.title = source.title || source.name;
  certificate.status = "ISSUED";
  certificate.revokedAt = null;
  certificate.revokedReason = null;
  certificate.revokedBy = null;
  certificate.issuedAt = new Date();
  await certificate.save();
  await setEnrollmentFlag(certificate, true);
  return certificate;
}

export async function findByCredentialId(credentialId) {
  if (!isCredentialIdFormat(credentialId)) return null;
  return Certificate.findOne({ credentialId: String(credentialId).toUpperCase() });
}

export async function listCertificatesForUser(userId) {
  return Certificate.find({ userId }).sort({ issuedAt: -1 });
}
