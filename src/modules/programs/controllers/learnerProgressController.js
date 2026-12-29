import Program from "../models/Program.js";
import {
  canManageProgram,
  DEFAULT_STALLED_DAYS,
  getProgramLearnerProgress,
  nudgeLearners,
} from "../services/learnerProgressService.js";
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from "../../../utils/response.js";
import { logger } from "../../../utils/logger.js";

const loadManagedProgram = async (req, res) => {
  const program = await Program.findById(req.params.id).select("ownerId coordinatorId").lean().catch(() => null);
  if (!program) {
    notFoundResponse(res, "Program");
    return null;
  }
  if (!canManageProgram(program, req.user)) {
    forbiddenResponse(res, "Only program staff can see learner progress");
    return null;
  }
  return program;
};

// GET /programs/:id/learner-progress — every learner's standing, stalled learners first.
export const getLearnerProgress = async (req, res) => {
  try {
    if (!(await loadManagedProgram(req, res))) return undefined;
    const stalledDays = Number(req.query.stalledDays) || DEFAULT_STALLED_DAYS;
    const progress = await getProgramLearnerProgress(req.params.id, { stalledDays });
    return successResponse(res, progress, "Learner progress retrieved");
  } catch (error) {
    logger.error("Get learner progress error:", error);
    return errorResponse(res, error);
  }
};

// POST /programs/:id/nudges — check in on selected learners (notification + email).
export const sendLearnerNudges = async (req, res) => {
  try {
    if (!(await loadManagedProgram(req, res))) return undefined;
    const result = await nudgeLearners(req.params.id, {
      userIds: req.body.userIds,
      message: req.body.message?.trim() || null,
      sender: req.user,
    });
    const sent = result.nudged.length;
    return successResponse(
      res,
      result,
      sent ? `Nudge sent to ${sent} learner${sent === 1 ? "" : "s"}` : "No learners were nudged"
    );
  } catch (error) {
    logger.error("Send learner nudges error:", error);
    return errorResponse(res, error);
  }
};
