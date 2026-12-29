/**
 * Pure helpers for streaks, weekly goals and milestones. Days are calendar days in the
 * learner's time zone (IANA name, e.g. "Africa/Lagos"); an unknown zone falls back to UTC.
 */

export function dayKey(date, timeZone = "UTC") {
  try {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(date));
  } catch {
    return new Date(date).toISOString().slice(0, 10);
  }
}

const shiftDay = (key, days) => {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Monday of the week containing `key`. */
const weekStart = (key) => {
  const d = new Date(`${key}T00:00:00Z`);
  const offset = (d.getUTCDay() + 6) % 7;
  return shiftDay(key, -offset);
};

/**
 * @param {Date[]} activityDates  when the learner completed something (lessons, passed assessments)
 * @param {{ now?: Date, timeZone?: string, weeklyGoal?: number }} options
 */
export function computeStreaks(activityDates, { now = new Date(), timeZone = "UTC", weeklyGoal = 3 } = {}) {
  const days = new Set(activityDates.filter(Boolean).map((date) => dayKey(date, timeZone)));
  const today = dayKey(now, timeZone);
  const yesterday = shiftDay(today, -1);

  // Current streak: today or yesterday keeps it alive (you still have today to learn).
  let current = 0;
  let cursor = days.has(today) ? today : days.has(yesterday) ? yesterday : null;
  while (cursor && days.has(cursor)) {
    current += 1;
    cursor = shiftDay(cursor, -1);
  }

  let longest = 0;
  for (const day of days) {
    if (days.has(shiftDay(day, -1))) continue; // not the start of a run
    let length = 0;
    let probe = day;
    while (days.has(probe)) {
      length += 1;
      probe = shiftDay(probe, 1);
    }
    longest = Math.max(longest, length);
  }

  const monday = weekStart(today);
  const thisWeek = activityDates.filter((date) => {
    const key = dayKey(date, timeZone);
    return key >= monday && key <= today;
  }).length;

  // Mon..Sun activity flags for a small week strip in the UI.
  const week = Array.from({ length: 7 }, (_, i) => {
    const key = shiftDay(monday, i);
    return { date: key, active: days.has(key), isToday: key === today, isFuture: key > today };
  });

  return {
    currentStreak: current,
    longestStreak: longest,
    activeToday: days.has(today),
    thisWeek,
    weeklyGoal,
    weeklyGoalMet: thisWeek >= weeklyGoal,
    week,
  };
}

export const MILESTONES = [
  { id: "first-lesson", title: "First step", description: "Complete your first lesson" },
  { id: "first-course", title: "Course finisher", description: "Complete your first course" },
  { id: "streak-7", title: "One-week streak", description: "Learn 7 days in a row" },
  { id: "streak-30", title: "Thirty-day streak", description: "Learn 30 days in a row" },
  { id: "first-certificate", title: "Certified", description: "Earn your first certificate" },
  { id: "program-complete", title: "Program graduate", description: "Complete a whole program" },
];

export function computeMilestones({ lessonsCompleted, coursesCompleted, longestStreak, certificates, programsCompleted }) {
  const earned = {
    "first-lesson": lessonsCompleted > 0,
    "first-course": coursesCompleted > 0,
    "streak-7": longestStreak >= 7,
    "streak-30": longestStreak >= 30,
    "first-certificate": certificates > 0,
    "program-complete": programsCompleted > 0,
  };
  return MILESTONES.map((milestone) => ({ ...milestone, earned: Boolean(earned[milestone.id]) }));
}
