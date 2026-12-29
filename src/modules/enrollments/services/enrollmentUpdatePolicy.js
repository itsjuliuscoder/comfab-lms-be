const ADMIN_ROLES = ["SUPER_ADMIN", "ADMIN"];

/**
 * Decides which enrollment fields a user may change.
 * Admins may set status/progress. Owners may only withdraw.
 * Course completion itself is never set by hand — the completion service owns it.
 */
export function resolveEnrollmentUpdate({ user, enrollment, body = {} }) {
  const isAdmin = ADMIN_ROLES.includes(user?.role);
  const isOwner = enrollment?.userId?.toString() === user?._id?.toString();

  if (!isAdmin && !isOwner) {
    return { allowed: false, message: "Access denied" };
  }

  const { status, progressPct } = body;

  if (isAdmin) {
    const updates = {};
    if (status) updates.status = status;
    if (progressPct !== undefined) updates.progressPct = progressPct;
    return { allowed: true, updates };
  }

  if (progressPct !== undefined || (status && status !== "WITHDRAWN")) {
    return {
      allowed: false,
      message: "Progress and completion are updated automatically as you learn. You can only withdraw from a course.",
    };
  }

  return { allowed: true, updates: status ? { status } : {} };
}
