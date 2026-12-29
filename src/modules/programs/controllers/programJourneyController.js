import { getProgramJourneyForUser } from "../../completion/services/journeyService.js";
import { successResponse, errorResponse, notFoundResponse } from "../../../utils/response.js";
import { logger } from "../../../utils/logger.js";

// GET /programs/:id/journey — the signed-in learner's path through a program.
export const getMyProgramJourney = async (req, res) => {
  try {
    const journey = await getProgramJourneyForUser(req.user._id, req.params.id);
    if (!journey) {
      return notFoundResponse(res, "Program membership");
    }
    return successResponse(res, journey, "Program journey retrieved");
  } catch (error) {
    logger.error("Get program journey error:", error);
    return errorResponse(res, error);
  }
};
