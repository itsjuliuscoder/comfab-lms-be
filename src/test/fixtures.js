import { User } from "../modules/users/models/User.js";
import Program from "../modules/programs/models/Program.js";
import UserProgram from "../modules/programs/models/UserProgram.js";
import { Course } from "../modules/courses/models/Course.js";
import { Section } from "../modules/courses/models/Section.js";
import { Lesson } from "../modules/courses/models/Lesson.js";
import { Assessment } from "../modules/assessments/models/Assessment.js";

let counter = 0;
const next = () => `${process.pid}${++counter}`;

export async function makeUser(overrides = {}) {
  const id = next();
  return User.create({
    name: `Test User ${id}`,
    email: `user${id}@confab.test`,
    password: "LocalTest!2026",
    role: "PARTICIPANT",
    emailVerified: true,
    ...overrides,
  });
}

export async function makeProgram(owner, overrides = {}) {
  const now = new Date();
  return Program.create({
    name: `Program ${next()}`,
    description: "Test program",
    code: `P${next()}`.slice(0, 20),
    status: "ACTIVE",
    startDate: now,
    endDate: new Date(now.getTime() + 86400000 * 30),
    duration: 4,
    maxParticipants: 50,
    enrollmentOpen: true,
    enrollmentStartDate: now,
    enrollmentEndDate: new Date(now.getTime() + 86400000 * 30),
    ownerId: owner._id,
    coordinatorId: owner._id,
    ...overrides,
  });
}

export async function makeCourse({ owner, program, lessons = 2, quiz = false, status = "PUBLISHED" }) {
  const course = await Course.create({
    title: `Course ${next()}`,
    summary: "Test course",
    ownerId: owner._id,
    programId: program._id,
    status,
  });
  const section = await Section.create({ courseId: course._id, title: "Section", order: 1, isPublished: true });
  const lessonDocs = [];
  for (let i = 1; i <= lessons; i += 1) {
    lessonDocs.push(
      await Lesson.create({
        courseId: course._id,
        sectionId: section._id,
        title: `Lesson ${i}`,
        type: "TEXT",
        content: "Body",
        order: i,
        isPublished: true,
      })
    );
  }
  const assessment = quiz
    ? await Assessment.create({
        courseId: course._id,
        ownerId: owner._id,
        title: "Quiz",
        type: "QUIZ",
        passingScore: 70,
        isPublished: true,
        isAutoGraded: true,
        questions: [
          { question: "Q?", type: "TRUE_FALSE", options: ["True", "False"], correctAnswer: "True", points: 10, order: 1 },
        ],
      })
    : null;
  return { course, lessons: lessonDocs, assessment };
}

export async function joinProgram(user, program, status = "ACTIVE") {
  return UserProgram.create({ userId: user._id, programId: program._id, status });
}
