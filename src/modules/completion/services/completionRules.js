/**
 * Pure completion rules (no database access) so they can be unit tested.
 *
 * A course is complete when every published lesson is complete AND every published
 * assessment is satisfied:
 *   - auto-graded QUIZ / EXAM / ASSIGNMENT → needs a submission with passed === true
 *   - manually graded (no grading flow yet) or SURVEY → needs a submitted attempt
 */

const SUBMITTED_STATUSES = new Set(["SUBMITTED", "GRADED", "REVIEWED"]);

const idOf = (value) => (value?._id ?? value)?.toString();

export function isAssessmentSatisfied(assessment, submissions = []) {
  const mine = submissions.filter((s) => idOf(s.assessmentId) === idOf(assessment._id));
  if (assessment.type === "SURVEY" || assessment.isAutoGraded === false) {
    return mine.some((s) => SUBMITTED_STATUSES.has(s.status));
  }
  return mine.some((s) => s.passed === true);
}

export function bestScoreFor(assessment, submissions = []) {
  const scores = submissions
    .filter((s) => idOf(s.assessmentId) === idOf(assessment._id) && SUBMITTED_STATUSES.has(s.status))
    .map((s) => Number(s.percentage) || 0);
  return scores.length ? Math.max(...scores) : null;
}

export function computeCourseCompletion({ lessons = [], lessonProgress = [], assessments = [], submissions = [] }) {
  const progressByLesson = new Map(lessonProgress.map((doc) => [idOf(doc.lessonId), doc]));

  const lessonItems = lessons.map((lesson) => {
    const doc = progressByLesson.get(idOf(lesson._id));
    return {
      lessonId: idOf(lesson._id),
      completed: doc?.completed ?? false,
      completedStepIds: doc?.completedStepIds ?? [],
      completedAt: doc?.completedAt ?? null,
    };
  });

  const assessmentItems = assessments.map((assessment) => ({
    assessmentId: idOf(assessment._id),
    title: assessment.title,
    type: assessment.type,
    passingScore: assessment.passingScore ?? null,
    satisfied: isAssessmentSatisfied(assessment, submissions),
    bestScore: bestScoreFor(assessment, submissions),
  }));

  const completedLessons = lessonItems.filter((l) => l.completed).length;
  const satisfiedAssessments = assessmentItems.filter((a) => a.satisfied).length;
  const totalUnits = lessonItems.length + assessmentItems.length;
  const doneUnits = completedLessons + satisfiedAssessments;

  return {
    progressPct: totalUnits === 0 ? 0 : Math.min(100, Math.round((doneUnits / totalUnits) * 100)),
    completedCount: completedLessons,
    totalCount: lessonItems.length,
    lessonsComplete: lessonItems.length > 0 && completedLessons === lessonItems.length,
    assessmentsComplete: satisfiedAssessments === assessmentItems.length,
    courseComplete: totalUnits > 0 && doneUnits === totalUnits,
    lessons: lessonItems,
    assessments: assessmentItems,
    pendingAssessments: assessmentItems.filter((a) => !a.satisfied),
  };
}

/**
 * courseStates: [{ courseId, status, progressPct }] for every published course in the program
 * (missing enrollment → status null, progress 0).
 */
export function computeProgramCompletion(courseStates = []) {
  if (courseStates.length === 0) {
    return { completionPercentage: 0, programComplete: false, completedCourses: 0, totalCourses: 0 };
  }
  const completedCourses = courseStates.filter((c) => c.status === "COMPLETED").length;
  const sum = courseStates.reduce(
    (acc, c) => acc + (c.status === "COMPLETED" ? 100 : Math.min(100, Number(c.progressPct) || 0)),
    0
  );
  return {
    completionPercentage: Math.round(sum / courseStates.length),
    programComplete: completedCourses === courseStates.length,
    completedCourses,
    totalCourses: courseStates.length,
  };
}
