import mongoose from "mongoose";
import { Certificate } from "../models/Certificate.js";
import {
  findByCredentialId,
  listCertificatesForUser,
  reissueCertificate,
  revokeCertificate,
  verifyUrlFor,
} from "../services/certificateService.js";
import { renderCertificatePdf } from "../services/certificatePdf.js";
import { isAdminRole } from "../../../middleware/rbac.js";
import {
  successResponse,
  errorResponse,
  notFoundResponse,
  forbiddenResponse,
} from "../../../utils/response.js";
import { getPaginationParams, createPaginationResult } from "../../../utils/pagination.js";
import { logger } from "../../../utils/logger.js";

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const withLinks = (certificate) => ({
  ...certificate.toOwnerJSON(),
  verifyUrl: verifyUrlFor(certificate.credentialId),
});

async function loadOwnedCertificate(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    notFoundResponse(res, "Certificate");
    return null;
  }
  const certificate = await Certificate.findById(id);
  if (!certificate) {
    notFoundResponse(res, "Certificate");
    return null;
  }
  const isOwner = certificate.userId.toString() === req.user._id.toString();
  if (!isOwner && !isAdminRole(req.user.role)) {
    forbiddenResponse(res, "Access denied");
    return null;
  }
  return certificate;
}

async function sendPdf(res, certificate) {
  try {
    const pdf = await renderCertificatePdf(certificate.toPublicJSON(), {
      verifyUrl: verifyUrlFor(certificate.credentialId),
    });
    const safeName = certificate.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="CONFAB-${safeName || "certificate"}-${certificate.credentialId}.pdf"`
    );
    return res.status(200).send(pdf);
  } catch (error) {
    if (error.code === "PDF_LIBS_MISSING") {
      logger.error(error.message);
      return res.status(503).json({
        ok: false,
        error: { code: error.code, message: "Certificate downloads are temporarily unavailable. Please try again later." },
      });
    }
    throw error;
  }
}

// GET /certificates/me
export const getMyCertificates = async (req, res) => {
  try {
    const certificates = await listCertificatesForUser(req.user._id);
    return successResponse(res, { certificates: certificates.map(withLinks) }, "Certificates retrieved");
  } catch (error) {
    logger.error("Get my certificates error:", error);
    return errorResponse(res, error);
  }
};

// GET /certificates/:id
export const getCertificate = async (req, res) => {
  try {
    const certificate = await loadOwnedCertificate(req, res);
    if (!certificate) return undefined;
    return successResponse(res, { certificate: withLinks(certificate) }, "Certificate retrieved");
  } catch (error) {
    logger.error("Get certificate error:", error);
    return errorResponse(res, error);
  }
};

// GET /certificates/:id/download
export const downloadCertificate = async (req, res) => {
  try {
    const certificate = await loadOwnedCertificate(req, res);
    if (!certificate) return undefined;
    return await sendPdf(res, certificate);
  } catch (error) {
    logger.error("Download certificate error:", error);
    return errorResponse(res, error);
  }
};

// GET /certificates/verify/:credentialId (public)
export const verifyCertificate = async (req, res) => {
  try {
    const certificate = await findByCredentialId(req.params.credentialId);
    if (!certificate) {
      return notFoundResponse(res, "Certificate");
    }
    return successResponse(
      res,
      { certificate: { ...certificate.toPublicJSON(), verifyUrl: verifyUrlFor(certificate.credentialId) } },
      certificate.status === "ISSUED" ? "Certificate is valid" : "Certificate has been revoked"
    );
  } catch (error) {
    logger.error("Verify certificate error:", error);
    return errorResponse(res, error);
  }
};

// GET /certificates/verify/:credentialId/pdf (public)
export const downloadVerifiedCertificate = async (req, res) => {
  try {
    const certificate = await findByCredentialId(req.params.credentialId);
    if (!certificate) {
      return notFoundResponse(res, "Certificate");
    }
    return await sendPdf(res, certificate);
  } catch (error) {
    logger.error("Public certificate download error:", error);
    return errorResponse(res, error);
  }
};

// GET /certificates (admin)
export const listCertificates = async (req, res) => {
  try {
    const { page, limit, skip } = getPaginationParams(req.query);
    const filter = {};
    if (["ISSUED", "REVOKED"].includes(req.query.status)) filter.status = req.query.status;
    if (["COURSE", "PROGRAM"].includes(req.query.type)) filter.type = req.query.type;
    if (req.query.search) {
      const pattern = new RegExp(escapeRegex(String(req.query.search).trim()), "i");
      filter.$or = [{ recipientName: pattern }, { title: pattern }, { credentialId: pattern }];
    }

    const [certificates, total] = await Promise.all([
      Certificate.find(filter)
        .populate("userId", "name email")
        .sort({ issuedAt: -1 })
        .skip(skip)
        .limit(limit),
      Certificate.countDocuments(filter),
    ]);

    const items = certificates.map((certificate) => ({
      ...withLinks(certificate),
      learner: certificate.userId
        ? { id: certificate.userId._id.toString(), name: certificate.userId.name, email: certificate.userId.email }
        : null,
    }));

    return successResponse(
      res,
      createPaginationResult(items, total, page, limit),
      "Certificates retrieved"
    );
  } catch (error) {
    logger.error("List certificates error:", error);
    return errorResponse(res, error);
  }
};

// POST /certificates/:id/revoke (admin)
export const revoke = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return notFoundResponse(res, "Certificate");
    const certificate = await revokeCertificate(req.params.id, {
      reason: req.body?.reason,
      revokedBy: req.user._id,
    });
    if (!certificate) return notFoundResponse(res, "Certificate");
    return successResponse(res, { certificate: withLinks(certificate) }, "Certificate revoked");
  } catch (error) {
    logger.error("Revoke certificate error:", error);
    return errorResponse(res, error);
  }
};

// POST /certificates/:id/reissue (admin)
export const reissue = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return notFoundResponse(res, "Certificate");
    const certificate = await reissueCertificate(req.params.id);
    if (!certificate) return notFoundResponse(res, "Certificate");
    return successResponse(res, { certificate: withLinks(certificate) }, "Certificate reissued");
  } catch (error) {
    logger.error("Reissue certificate error:", error);
    return errorResponse(res, error);
  }
};
