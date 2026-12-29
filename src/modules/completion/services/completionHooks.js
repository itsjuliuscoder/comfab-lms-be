import { logger } from "../../../utils/logger.js";
import {
  notifyCourseCompleted,
  notifyProgramCompleted,
} from "../../enrollments/services/enrollmentNotificationService.js";
import {
  issueCourseCertificate,
  issueProgramCertificate,
} from "../../certificates/services/certificateService.js";

/**
 * What happens when a learner finishes a course or a program: issue the certificate,
 * then tell the learner. Kept apart from the completion rules so either side can change
 * independently. Pass notify: false for quiet backfills of past completions.
 */
export async function onCourseCompleted({ enrollment, notify = true }) {
  let certificate = null;
  try {
    ({ certificate } = await issueCourseCertificate(enrollment));
  } catch (error) {
    logger.error("Failed to issue course certificate:", error);
  }
  if (notify) {
    // Don't make the learner wait on email delivery.
    void Promise.resolve()
      .then(() => notifyCourseCompleted(enrollment, { certificate }))
      .catch((error) => logger.error("Course completion notification failed:", error));
  }
  return { certificate };
}

export async function onProgramCompleted({ user, program, userProgram, notify = true }) {
  let certificate = null;
  try {
    ({ certificate } = await issueProgramCertificate(userProgram));
  } catch (error) {
    logger.error("Failed to issue program certificate:", error);
  }
  if (notify) {
    void Promise.resolve()
      .then(() => notifyProgramCompleted({ user, program, certificate }))
      .catch((error) => logger.error("Program completion notification failed:", error));
  }
  return { certificate };
}
