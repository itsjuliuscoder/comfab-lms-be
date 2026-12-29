import { Activity } from "../models/Activity.js";

// The web app logs verb-first names (START_LESSON); the Activity model stores noun-first
// names (LESSON_VIEWED). Map the client's names onto the stored ones.
const CLIENT_ACTION_ALIASES = {
  VIEW_COURSE: "COURSE_VIEWED",
  ENROLL_COURSE: "ENROLLMENT_CREATED",
  CREATE_COURSE: "COURSE_CREATED",
  UPDATE_COURSE: "COURSE_UPDATED",
  DELETE_COURSE: "COURSE_DELETED",
  START_LESSON: "LESSON_VIEWED",
  COMPLETE_LESSON: "LESSON_COMPLETED",
  CREATE_LESSON: "LESSON_CREATED",
  UPDATE_LESSON: "LESSON_UPDATED",
  DELETE_LESSON: "LESSON_DELETED",
  UPLOAD_FILE: "FILE_UPLOADED",
  DOWNLOAD_FILE: "FILE_DOWNLOADED",
  CREATE_NOTE: "NOTE_CREATED",
  UPDATE_NOTE: "NOTE_UPDATED",
  DELETE_NOTE: "NOTE_DELETED",
};

const TARGET_TYPES = new Set(["USER", "COURSE", "LESSON", "ENROLLMENT", "COHORT", "FILE", "NOTE", "DISCUSSION", "SYSTEM", "OTHER"]);
const TARGET_MODELS = new Set(["User", "Course", "Lesson", "Enrollment", "Cohort", "File", "Note", "Discussion"]);

const storedActions = () => new Set(Activity.schema.path("action").enumValues);

/** Returns the stored action name, or null when the action isn't one we record. */
export function normalizeActivityAction(action) {
  const upper = String(action || "").trim().toUpperCase();
  const mapped = CLIENT_ACTION_ALIASES[upper] || upper;
  return storedActions().has(mapped) ? mapped : null;
}

export function normalizeActivityTarget(target = {}) {
  const type = String(target.type || "").toUpperCase();
  const normalized = {
    type: TARGET_TYPES.has(type) ? type : "OTHER",
    name: target.name,
  };
  if (target.id && /^[a-f0-9]{24}$/i.test(String(target.id)) && TARGET_MODELS.has(target.model)) {
    normalized.id = target.id;
    normalized.model = target.model;
  }
  return normalized;
}
