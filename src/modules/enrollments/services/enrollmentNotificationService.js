import { Enrollment } from '../models/Enrollment.js';
import { sendCourseCompletionEmail, sendProgramCompletionEmail } from '../../../config/email.js';
import { config } from '../../../config/env.js';
import { createNotification } from '../../notifications/services/notificationService.js';
import { logger } from '../../../utils/logger.js';

const certificatePageUrl = (certificate) =>
  certificate ? `${config.app.clientUrl}/dashboard/certificates?highlight=${certificate._id}` : null;

/**
 * Email and in-app notification are sent independently: a failing email provider
 * must never stop the learner from seeing their completion in the app.
 */
export async function notifyCourseCompleted(enrollment, { certificate = null } = {}) {
  const populated = await Enrollment.findById(enrollment._id)
    .populate('userId', 'name email')
    .populate('courseId', 'title summary _id');

  if (!populated?.userId || !populated?.courseId) {
    return;
  }

  try {
    await createNotification({
      userId: populated.userId._id,
      type: 'COURSE_COMPLETION',
      title: certificate ? 'Course completed — certificate ready' : 'Course completed',
      message: certificate
        ? `Congratulations! You completed "${populated.courseId.title}". Your certificate is ready.`
        : `Congratulations! You completed "${populated.courseId.title}".`,
      link: certificate
        ? `/dashboard/certificates?highlight=${certificate._id}`
        : `/dashboard/courses/${populated.courseId._id}/learn`,
      data: {
        courseId: populated.courseId._id.toString(),
        enrollmentId: populated._id.toString(),
        ...(certificate ? { certificateId: certificate._id.toString() } : {}),
      },
      priority: 'HIGH',
    });
  } catch (error) {
    logger.error('Failed to create course completion notification:', error);
  }

  try {
    await sendCourseCompletionEmail(populated.userId, populated.courseId, {
      certificateIssued: Boolean(certificate) || populated.certificateIssued,
      certificateUrl: certificatePageUrl(certificate),
    });
  } catch (error) {
    logger.error('Failed to send course completion email:', error);
  }
}

export async function notifyProgramCompleted({ user, program, certificate = null }) {
  try {
    await createNotification({
      userId: user._id,
      type: 'PROGRAM_COMPLETION',
      title: 'Program completed — certificate ready',
      message: `You completed every course in "${program.name}". Your program certificate is ready.`,
      link: certificate
        ? `/dashboard/certificates?highlight=${certificate._id}`
        : `/dashboard/programs/${program._id}`,
      data: {
        programId: program._id.toString(),
        ...(certificate ? { certificateId: certificate._id.toString() } : {}),
      },
      priority: 'HIGH',
    });
  } catch (error) {
    logger.error('Failed to create program completion notification:', error);
  }

  try {
    await sendProgramCompletionEmail(user, program, { certificateUrl: certificatePageUrl(certificate) });
  } catch (error) {
    logger.error('Failed to send program completion email:', error);
  }
}

/** Used when an admin changes an enrollment's status by hand. */
export async function notifyEnrollmentCompletedIfNeeded(previousStatus, enrollment) {
  if (previousStatus === 'COMPLETED' || enrollment.status !== 'COMPLETED') {
    return;
  }
  await notifyCourseCompleted(enrollment);
}
