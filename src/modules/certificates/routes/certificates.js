import express from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { requireAuth } from "../../../middleware/auth.js";
import { requireAdmin } from "../../../middleware/rbac.js";
import { validateBody } from "../../../middleware/validation.js";
import { asyncHandler } from "../../../middleware/error.js";
import {
  downloadCertificate,
  downloadVerifiedCertificate,
  getCertificate,
  getMyCertificates,
  listCertificates,
  reissue,
  revoke,
  verifyCertificate,
} from "../controllers/certificateController.js";

const router = express.Router();

// Public verification: rate limited so credential IDs can't be enumerated quickly.
const verifyLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: { code: "RATE_LIMITED", message: "Too many requests. Please wait a minute." } },
});

const revokeSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

router.get("/verify/:credentialId", verifyLimiter, asyncHandler(verifyCertificate));
router.get("/verify/:credentialId/pdf", verifyLimiter, asyncHandler(downloadVerifiedCertificate));

router.get("/me", requireAuth, asyncHandler(getMyCertificates));
router.get("/", requireAuth, requireAdmin, asyncHandler(listCertificates));
router.get("/:id", requireAuth, asyncHandler(getCertificate));
router.get("/:id/download", requireAuth, asyncHandler(downloadCertificate));
router.post("/:id/revoke", requireAuth, requireAdmin, validateBody(revokeSchema), asyncHandler(revoke));
router.post("/:id/reissue", requireAuth, requireAdmin, asyncHandler(reissue));

export default router;
