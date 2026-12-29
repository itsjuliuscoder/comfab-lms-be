/**
 * Brings existing data in line with the new learner-journey rules:
 *   1. ACTIVE program participants get enrollments in every published program course.
 *   2. Course progress is recomputed (lessons + assessments); finished courses are completed.
 *   3. Certificates are issued for completed courses/programs that don't have one yet.
 *
 * Dry run by default — prints what would change and writes nothing.
 *   node scripts/backfillProgramEnrollmentsAndCompletion.js            # dry run
 *   node scripts/backfillProgramEnrollmentsAndCompletion.js --apply    # write changes
 *
 * Never sends emails or notifications (past completions should not spam learners).
 * Refuses non-local databases unless --allow-remote is passed, so run it against a copy first.
 *
 * Note: courses already marked COMPLETED stay completed even if they would not meet the new
 * rules (e.g. a quiz was never taken, or the learner marked it complete through the old
 * PUT /enrollments hole). They get NO certificate and are listed under "completedButUnmet"
 * so an admin can review them.
 */
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import UserProgram from '../src/modules/programs/models/UserProgram.js';
import { Enrollment } from '../src/modules/enrollments/models/Enrollment.js';
import { Course } from '../src/modules/courses/models/Course.js';
import { Certificate } from '../src/modules/certificates/models/Certificate.js';
import {
  evaluateCourseCompletion,
  evaluateProgramCompletion,
  getCourseCompletionForUser,
} from '../src/modules/completion/services/completionService.js';
import { onCourseCompleted } from '../src/modules/completion/services/completionHooks.js';
import { syncProgramCourseEnrollments } from '../src/modules/programs/services/programCourseAccessService.js';

const args = new Set(process.argv.slice(2));
const APPLY = args.has('--apply');
const ALLOW_REMOTE = args.has('--allow-remote');

function assertSafeTarget(uri) {
  const local = /^mongodb:\/\/(?:[^@/]*@)?(localhost|127\.0\.0\.1)(?::\d+)?\//.test(uri || '');
  if (!local && !ALLOW_REMOTE) {
    throw new Error('MONGODB_URI is not local. Run against a copy, or pass --allow-remote if you really mean it.');
  }
}

async function main() {
  assertSafeTarget(process.env.MONGODB_URI);
  await connectDatabase();
  const report = {
    mode: APPLY ? 'APPLY' : 'DRY RUN',
    missingProgramEnrollments: 0,
    coursesToComplete: 0,
    courseCertificatesToIssue: 0,
    programsTouched: 0,
    completedButUnmet: [],
  };

  // 1. Program course access
  const memberships = await UserProgram.find({ status: 'ACTIVE', programRole: { $ne: 'INSTRUCTOR' } })
    .select('userId programId')
    .lean();
  for (const membership of memberships) {
    const courses = await Course.find({ programId: membership.programId, status: 'PUBLISHED' }).select('_id').lean();
    const existing = await Enrollment.countDocuments({
      userId: membership.userId,
      courseId: { $in: courses.map((c) => c._id) },
    });
    report.missingProgramEnrollments += Math.max(0, courses.length - existing);
    if (APPLY) await syncProgramCourseEnrollments(membership.userId, membership.programId);
  }

  // 2 + 3. Course completion and certificates
  const enrollments = await Enrollment.find({ status: { $in: ['ACTIVE', 'COMPLETED'] } });
  const programKeys = new Set();
  for (const enrollment of enrollments) {
    const completion = await getCourseCompletionForUser(enrollment.userId, enrollment.courseId);
    const course = await Course.findById(enrollment.courseId).select('programId').lean();
    if (course?.programId) programKeys.add(`${enrollment.userId}:${course.programId}`);

    if (enrollment.status === 'ACTIVE') {
      if (completion.courseComplete) report.coursesToComplete += 1;
      if (APPLY) await evaluateCourseCompletion(enrollment.userId, enrollment.courseId, { notify: false });
      continue;
    }

    if (!completion.courseComplete) {
      // Possibly self-marked through the old PUT /enrollments hole: no certificate, flag for review.
      report.completedButUnmet.push({
        enrollmentId: enrollment._id.toString(),
        progressUnderNewRules: completion.progressPct,
        pendingAssessments: completion.pendingAssessments.map((a) => a.title),
      });
      continue;
    }
    const hasCertificate = await Certificate.exists({
      type: 'COURSE',
      userId: enrollment.userId,
      courseId: enrollment.courseId,
    });
    if (!hasCertificate) {
      report.courseCertificatesToIssue += 1;
      if (APPLY) await onCourseCompleted({ enrollment, notify: false });
    }
  }

  // Program completion (+ program certificates) for everyone touched above.
  for (const key of programKeys) {
    const [userId, programId] = key.split(':');
    report.programsTouched += 1;
    if (APPLY) await evaluateProgramCompletion(userId, programId, { notify: false });
  }

  console.log(JSON.stringify(report, null, 2));
  if (!APPLY) console.log('\nDry run only. Re-run with --apply to write these changes.');
  await disconnectDatabase();
}

main().catch(async (error) => {
  console.error(error.message);
  await disconnectDatabase().catch(() => {});
  process.exit(1);
});
