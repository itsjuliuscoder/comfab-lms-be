import { getLearningSummary } from "../services/learningSummaryService.js";
import { successResponse, errorResponse } from "../../../utils/response.js";
import { logger } from "../../../utils/logger.js";

// GET /users/me/learning-summary
export const getMyLearningSummary = async (req, res) => {
  try {
    const summary = await getLearningSummary(req.user._id);
    return successResponse(res, summary, "Learning summary retrieved");
  } catch (error) {
    logger.error("Get learning summary error:", error);
    return errorResponse(res, error);
  }
};
