import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const LOGO_PATH = path.resolve(here, "../../../assets/confab-logo.png");

// Public-site palette (confab-lms-fe/app/globals.css).
const COLORS = {
  ivory: "#F4F1E8",
  ink: "#10120F",
  muted: "#5C6159",
  forest: "#174C35",
  forestDark: "#0D2F21",
  gold: "#D8A83F",
};

export class PdfLibrariesMissingError extends Error {
  constructor() {
    super("Certificate PDF libraries (pdfkit, qrcode) are not installed on the server");
    this.code = "PDF_LIBS_MISSING";
  }
}

export async function loadPdfLibraries() {
  try {
    const [{ default: PDFDocument }, { default: QRCode }] = await Promise.all([
      import("pdfkit"),
      import("qrcode"),
    ]);
    return { PDFDocument, QRCode };
  } catch {
    throw new PdfLibrariesMissingError();
  }
}

const formatDate = (value) =>
  new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/**
 * Renders a landscape A4 certificate and resolves with the PDF bytes.
 * `certificate` is the public certificate shape; `verifyUrl` is encoded in the QR code.
 */
export async function renderCertificatePdf(certificate, { verifyUrl, libraries } = {}) {
  const { PDFDocument, QRCode } = libraries || (await loadPdfLibraries());
  const qrPng = await QRCode.toBuffer(verifyUrl, {
    margin: 0,
    width: 240,
    color: { dark: COLORS.forestDark, light: "#00000000" },
  });

  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margin: 0,
    info: {
      Title: `${certificate.recipientName} — ${certificate.title}`,
      Author: certificate.issuerName,
      Subject: `Credential ${certificate.credentialId}`,
    },
  });

  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const { width, height } = doc.page;
  const isProgram = certificate.type === "PROGRAM";
  const revoked = certificate.status === "REVOKED";

  // Background and frame
  doc.rect(0, 0, width, height).fill(COLORS.ivory);
  doc.rect(0, 0, width, 14).fill(COLORS.forestDark);
  doc.rect(0, height - 14, width, 14).fill(COLORS.forestDark);
  doc.lineWidth(1.5).rect(32, 36, width - 64, height - 72).stroke(COLORS.gold);
  doc.lineWidth(0.5).rect(40, 44, width - 80, height - 88).stroke(COLORS.gold);

  // Header: logo + issuer
  if (fs.existsSync(LOGO_PATH)) {
    doc.image(LOGO_PATH, width / 2 - 22, 66, { width: 44 });
  }
  doc
    .fillColor(COLORS.forest)
    .font("Helvetica-Bold")
    .fontSize(10)
    .text("CONFAB LEARNING", 0, 118, { width, align: "center", characterSpacing: 3 });

  // Title
  doc
    .fillColor(COLORS.forestDark)
    .font("Times-Bold")
    .fontSize(38)
    .text(isProgram ? "Certificate of Achievement" : "Certificate of Completion", 0, 146, {
      width,
      align: "center",
    });

  doc
    .fillColor(COLORS.muted)
    .font("Helvetica")
    .fontSize(12)
    .text("This certifies that", 0, 206, { width, align: "center" });

  // Recipient
  doc
    .fillColor(COLORS.ink)
    .font("Times-BoldItalic")
    .fontSize(34)
    .text(certificate.recipientName, 80, 228, { width: width - 160, align: "center" });
  doc
    .moveTo(width / 2 - 170, 274)
    .lineTo(width / 2 + 170, 274)
    .lineWidth(1)
    .stroke(COLORS.gold);

  doc
    .fillColor(COLORS.muted)
    .font("Helvetica")
    .fontSize(12)
    .text(isProgram ? "has successfully completed every course in the program" : "has successfully completed the course", 0, 290, {
      width,
      align: "center",
    });

  doc
    .fillColor(COLORS.forest)
    .font("Helvetica-Bold")
    .fontSize(22)
    .text(certificate.title, 100, 312, { width: width - 200, align: "center" });

  if (!isProgram && certificate.programName) {
    doc
      .fillColor(COLORS.muted)
      .font("Helvetica-Oblique")
      .fontSize(11)
      .text(`Part of the ${certificate.programName} program`, 0, doc.y + 6, { width, align: "center" });
  }

  // Footer: date, signature line, QR + credential
  const footerY = height - 150;
  doc.fillColor(COLORS.muted).font("Helvetica").fontSize(9).text("COMPLETED", 90, footerY, { characterSpacing: 2 });
  doc
    .fillColor(COLORS.ink)
    .font("Helvetica-Bold")
    .fontSize(13)
    .text(formatDate(certificate.completedAt || certificate.issuedAt), 90, footerY + 14);

  doc.moveTo(width / 2 - 110, footerY + 30).lineTo(width / 2 + 110, footerY + 30).lineWidth(0.8).stroke(COLORS.ink);
  doc
    .fillColor(COLORS.ink)
    .font("Helvetica-Bold")
    .fontSize(11)
    .text("The CONFAB Learning Team", width / 2 - 110, footerY + 38, { width: 220, align: "center" });
  doc
    .fillColor(COLORS.muted)
    .font("Helvetica")
    .fontSize(9)
    .text(certificate.issuerName, width / 2 - 150, footerY + 54, { width: 300, align: "center" });

  doc.image(qrPng, width - 160, footerY - 22, { width: 70 });
  doc
    .fillColor(COLORS.muted)
    .font("Helvetica")
    .fontSize(8)
    .text("Verify this certificate", width - 190, footerY + 52, { width: 130, align: "center" });
  doc
    .fillColor(COLORS.forestDark)
    .font("Helvetica-Bold")
    .fontSize(9)
    .text(certificate.credentialId, width - 190, footerY + 64, { width: 130, align: "center", characterSpacing: 1 });

  if (revoked) {
    doc.save();
    doc.rotate(-24, { origin: [width / 2, height / 2] });
    doc
      .fillColor("#B42318")
      .opacity(0.25)
      .font("Helvetica-Bold")
      .fontSize(96)
      .text("REVOKED", 0, height / 2 - 50, { width, align: "center" });
    doc.restore();
  }

  doc.end();
  return done;
}
