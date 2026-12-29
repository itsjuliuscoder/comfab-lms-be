/**
 * Seeds a LOCAL database with a small program for walking the learner journey end to end.
 *
 * Refuses to run unless MONGODB_URI points at localhost / 127.0.0.1, so it can never
 * touch a shared or production database.
 *
 *   MONGODB_URI=mongodb://127.0.0.1:27017/confab_lms_local node scripts/seedLearnerJourney.js
 *
 * Test accounts (local only — these passwords mean nothing anywhere else):
 *   admin@confab.test        / LocalTest!2026   (ADMIN)
 *   instructor@confab.test   / LocalTest!2026   (INSTRUCTOR)
 *   learner@confab.test      / LocalTest!2026   (PARTICIPANT, not enrolled in anything)
 */
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import { User } from '../src/modules/users/models/User.js';
import Program from '../src/modules/programs/models/Program.js';
import { Course } from '../src/modules/courses/models/Course.js';
import { Section } from '../src/modules/courses/models/Section.js';
import { Lesson } from '../src/modules/courses/models/Lesson.js';
import { Assessment } from '../src/modules/assessments/models/Assessment.js';

export const SEED_PASSWORD = 'LocalTest!2026';
export const SEED_PROGRAM_CODE = 'PDP-LOCAL';

export function assertLocalMongoUri(uri) {
  const match = /^mongodb:\/\/(?:[^@/]*@)?(localhost|127\.0\.0\.1)(?::\d+)?\//.exec(uri || '');
  if (!match) {
    throw new Error('Refusing to seed: MONGODB_URI must point at localhost or 127.0.0.1');
  }
}

async function upsertUser({ email, name, role }) {
  let user = await User.findOne({ email });
  if (!user) user = new User({ email });
  user.name = name;
  user.role = role;
  user.status = 'ACTIVE';
  user.emailVerified = true;
  user.password = SEED_PASSWORD;
  await user.save();
  return user;
}

const lessonText = (topic) =>
  `<h2>${topic}</h2><p>This is a seeded lesson about <strong>${topic.toLowerCase()}</strong>. ` +
  'Read it, take a note, and mark it complete to move forward.</p>' +
  '<ul><li>Reflect on what this means for you</li><li>Write one action you will take this week</li></ul>';

async function seedCourse({ program, owner, title, summary, lessons, withQuiz }) {
  await Course.deleteMany({ title, programId: program._id });
  const course = await Course.create({
    title,
    summary,
    description: `${summary} Seeded for local learner-journey testing.`,
    outcomes: ['Understand the core idea', 'Apply it in a small weekly action'],
    ownerId: owner._id,
    programId: program._id,
    status: 'PUBLISHED',
    publishedAt: new Date(),
    difficulty: 'BEGINNER',
    estimatedDuration: 60,
    isPublic: true,
  });

  const section = await Section.create({
    courseId: course._id,
    title: 'Getting started',
    order: 1,
    isPublished: true,
  });

  let order = 1;
  for (const topic of lessons) {
    await Lesson.create({
      courseId: course._id,
      sectionId: section._id,
      title: topic,
      type: 'TEXT',
      content: lessonText(topic),
      order: order++,
      durationSec: 300,
      isPublished: true,
    });
  }

  if (withQuiz) {
    await Assessment.create({
      courseId: course._id,
      ownerId: owner._id,
      title: `${title} — check your understanding`,
      type: 'QUIZ',
      passingScore: 70,
      maxAttempts: 3,
      isPublished: true,
      isAutoGraded: true,
      questions: [
        {
          question: 'Purpose is best discovered by…',
          type: 'MULTIPLE_CHOICE',
          options: ['Waiting for a sign', 'Reflecting and taking small actions', 'Copying others'],
          correctAnswer: 'Reflecting and taking small actions',
          points: 10,
          order: 1,
        },
        {
          question: 'Small weekly actions compound over time.',
          type: 'TRUE_FALSE',
          options: ['True', 'False'],
          correctAnswer: 'True',
          points: 10,
          order: 2,
        },
      ],
    });
  }

  return course;
}

async function main() {
  assertLocalMongoUri(process.env.MONGODB_URI);
  await connectDatabase();

  const admin = await upsertUser({ email: 'admin@confab.test', name: 'Local Admin', role: 'ADMIN' });
  const instructor = await upsertUser({ email: 'instructor@confab.test', name: 'Ada Instructor', role: 'INSTRUCTOR' });
  await upsertUser({ email: 'learner@confab.test', name: 'Tobi Learner', role: 'PARTICIPANT' });

  const now = new Date();
  const end = new Date(now.getTime() + 1000 * 60 * 60 * 24 * 90);
  await Program.deleteMany({ code: SEED_PROGRAM_CODE });
  const program = await Program.create({
    name: 'Purpose Discovery (Local Pilot)',
    description: 'A two-course pilot program seeded for walking the learner journey end to end.',
    code: SEED_PROGRAM_CODE,
    status: 'ACTIVE',
    startDate: now,
    endDate: end,
    duration: 12,
    maxParticipants: 100,
    ownerId: admin._id,
    coordinatorId: instructor._id,
    isPublic: true,
    enrollmentOpen: true,
    enrollmentStartDate: new Date(now.getTime() - 1000 * 60 * 60 * 24),
    enrollmentEndDate: end,
    objectives: ['Discover your purpose', 'Turn it into weekly action'],
    settings: { allowSelfEnrollment: true, requireApproval: false },
  });

  await seedCourse({
    program,
    owner: instructor,
    title: 'Foundations of Purpose',
    summary: 'Find the why behind what you do.',
    lessons: ['Why purpose matters', 'Your story so far', 'Values that guide you'],
    withQuiz: true,
  });
  await seedCourse({
    program,
    owner: instructor,
    title: 'Purpose in Action',
    summary: 'Turn your purpose into a weekly rhythm.',
    lessons: ['Setting a weekly rhythm', 'Accountability partners'],
    withQuiz: false,
  });

  console.log(`Seeded program ${SEED_PROGRAM_CODE} with 2 courses (1 quiz). Accounts use the password documented in this file.`);
  await disconnectDatabase();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(async (error) => {
    console.error(error.message);
    await disconnectDatabase().catch(() => {});
    process.exit(1);
  });
}
