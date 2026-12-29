import mongoose from "mongoose";

const certificateSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ["COURSE", "PROGRAM"],
      required: true,
    },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    courseId: { type: mongoose.Schema.Types.ObjectId, ref: "Course", default: null },
    programId: { type: mongoose.Schema.Types.ObjectId, ref: "Program", default: null },
    enrollmentId: { type: mongoose.Schema.Types.ObjectId, ref: "Enrollment", default: null },
    userProgramId: { type: mongoose.Schema.Types.ObjectId, ref: "UserProgram", default: null },

    // Public, human-readable ID printed on the certificate and used by the verify page.
    credentialId: { type: String, required: true, unique: true, uppercase: true, trim: true },

    // Snapshots: the certificate shows what was true when it was issued.
    recipientName: { type: String, required: true, trim: true, maxlength: 120 },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    programName: { type: String, trim: true, maxlength: 200, default: null },
    issuerName: { type: String, required: true, trim: true, default: "CONFAB — Conference of Faithful Ambassadors" },
    completedAt: { type: Date, default: null },
    issuedAt: { type: Date, default: Date.now },

    status: { type: String, enum: ["ISSUED", "REVOKED"], default: "ISSUED" },
    revokedAt: { type: Date, default: null },
    revokedReason: { type: String, trim: true, maxlength: 500, default: null },
    revokedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// One certificate per learner per course / program. Partial indexes keep the two
// certificate types from colliding on their null field.
certificateSchema.index(
  { userId: 1, courseId: 1 },
  { unique: true, partialFilterExpression: { type: "COURSE" } }
);
certificateSchema.index(
  { userId: 1, programId: 1 },
  { unique: true, partialFilterExpression: { type: "PROGRAM" } }
);
certificateSchema.index({ status: 1, issuedAt: -1 });

/** Minimal data that is safe to show to anyone holding the credential ID. */
certificateSchema.methods.toPublicJSON = function () {
  return {
    credentialId: this.credentialId,
    type: this.type,
    status: this.status,
    recipientName: this.recipientName,
    title: this.title,
    programName: this.programName,
    issuerName: this.issuerName,
    completedAt: this.completedAt,
    issuedAt: this.issuedAt,
    revokedAt: this.status === "REVOKED" ? this.revokedAt : null,
  };
};

certificateSchema.methods.toOwnerJSON = function () {
  return {
    id: this._id.toString(),
    ...this.toPublicJSON(),
    courseId: this.courseId?.toString() ?? null,
    programId: this.programId?.toString() ?? null,
    revokedReason: this.status === "REVOKED" ? this.revokedReason : null,
  };
};

export const Certificate = mongoose.model("Certificate", certificateSchema);
export default Certificate;
