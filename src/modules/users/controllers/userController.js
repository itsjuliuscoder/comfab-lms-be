import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { uploadToCloudinary, deleteFromCloudinary } from '../../../config/cloudinary.js';
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '../../../utils/response.js';
import { getPaginationParams, createPaginationResult } from '../../../utils/pagination.js';
import { logger } from '../../../utils/logger.js';
import {
  resolveInviteContext,
  resolveInviteContextFromAssignment,
  validateInviteAssignment,
} from '../../../config/email/inviteContext.js';

const SUPER_ADMIN_ROLE = 'SUPER_ADMIN';
const ADMIN_ROLE = 'ADMIN';
const INSTRUCTOR_ROLE = 'INSTRUCTOR';
const PARTICIPANT_ROLE = 'PARTICIPANT';
const isSuperAdmin = (user) => user?.role === SUPER_ADMIN_ROLE;
const isPlatformAdminRole = (role) => role === SUPER_ADMIN_ROLE || role === ADMIN_ROLE;
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function superAdminOnlyResponse(res, message = 'Only a Super Admin can perform this action') {
  return res.status(403).json({
    ok: false,
    error: {
      code: 'SUPER_ADMIN_REQUIRED',
      message,
    },
  });
}

function assertCanAssignRole(actor, role) {
  if (role === SUPER_ADMIN_ROLE && !isSuperAdmin(actor)) {
    const error = new Error('Only a Super Admin can assign the Super Admin role');
    error.code = 'SUPER_ADMIN_REQUIRED';
    error.statusCode = 403;
    throw error;
  }
}

function roleAssignmentErrorResponse(res, error) {
  if (error.code === 'SUPER_ADMIN_REQUIRED') {
    return superAdminOnlyResponse(res, error.message);
  }
  return null;
}

function inviteValidationErrorResponse(res, error) {
  if (error.code) {
    return res.status(400).json({
      ok: false,
      error: {
        code: error.code,
        message: error.message,
      },
    });
  }
  return null;
}

async function buildInviteAssignment({
  role,
  cohortId,
  programId,
  roleInCohort = 'MEMBER',
  skipCohortCapacityCheck = false,
}) {
  validateInviteAssignment({ role, cohortId, programId });
  const inviteContext = await resolveInviteContext({ role, cohortId, programId });

  if (cohortId && !skipCohortCapacityCheck) {
    const { Cohort } = await import('../../cohorts/models/Cohort.js');
    const cohort = await Cohort.findById(cohortId);
    if (cohort?.isFull()) {
      const error = new Error('Cohort is full');
      error.code = 'COHORT_FULL';
      throw error;
    }
  }

  const assignment = isPlatformAdminRole(role)
    ? null
    : {
        cohortId: inviteContext.cohortId || null,
        programId: inviteContext.programId || null,
        roleInCohort,
      };

  return { inviteContext, assignment };
}

function parseSendInvitationEmailFlag(value, defaultValue = true) {
  if (value === undefined || value === null || value === '') {
    return defaultValue;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  return String(value).toLowerCase() !== 'false';
}

async function assignUserToCohort(userId, cohortId, roleInCohort = 'MEMBER') {
  if (!cohortId) {
    return { membership: null, isNew: false };
  }

  const { UserCohort } = await import('../../cohorts/models/UserCohort.js');
  let membership = await UserCohort.findOne({ userId, cohortId });

  if (membership) {
    let changed = false;
    if (membership.status !== 'ACTIVE') {
      membership.status = 'ACTIVE';
      membership.graduatedAt = null;
      changed = true;
    }
    if (roleInCohort && membership.roleInCohort !== roleInCohort) {
      membership.roleInCohort = roleInCohort;
      changed = true;
    }
    if (changed) {
      await membership.save();
    }
    return { membership, isNew: false };
  }

  membership = new UserCohort({
    userId,
    cohortId,
    roleInCohort,
  });
  await membership.save();

  return { membership, isNew: true };
}

async function assignExistingParticipantToProgram({
  existingUser,
  requestedRole,
  cohortId,
  programId,
  roleInCohort,
  assignedBy,
  sendEmail = true,
}) {
  if (requestedRole !== PARTICIPANT_ROLE || existingUser.role !== PARTICIPANT_ROLE) {
    const error = new Error(
      'This email already belongs to a user with a different role'
    );
    error.code = 'EXISTING_USER_ROLE_CONFLICT';
    error.statusCode = 400;
    throw error;
  }

  const { inviteContext, assignment } = await buildInviteAssignment({
    role: requestedRole,
    cohortId,
    programId,
    roleInCohort,
    skipCohortCapacityCheck: true,
  });

  const { enrollUserInProgram } = await import(
    '../../programs/services/programEnrollmentService.js'
  );
  const programAssignment = await enrollUserInProgram(
    existingUser._id,
    assignment.programId,
    {
      status: 'ACTIVE',
      skipCapacityCheck: true,
      programRole: PARTICIPANT_ROLE,
    }
  );

  const cohortAssignment = await assignUserToCohort(
    existingUser._id,
    assignment.cohortId,
    assignment.roleInCohort || roleInCohort
  );
  const wasAlreadyAssigned =
    !programAssignment.isNew && !cohortAssignment.isNew;

  if (!wasAlreadyAssigned) {
    await notifyUserOfProgramAssignment({
      user: existingUser,
      programAssignment,
      cohortAssignment,
      programRole: PARTICIPANT_ROLE,
      inviteContext,
      assignedBy,
      sendEmail,
    });
  }

  return {
    user: existingUser,
    programAssignment,
    cohortAssignment,
    wasAlreadyAssigned,
  };
}

async function notifyUserOfProgramAssignment({
  user,
  programAssignment,
  cohortAssignment,
  programRole,
  inviteContext,
  assignedBy,
  sendEmail = true,
}) {
  if (!user?._id || !programAssignment?.program?._id) {
    return;
  }

  try {
    const { createNotification } = await import('../../notifications/services/notificationService.js');
    const programName = programAssignment.program.name || 'a program';
    await createNotification({
      userId: user._id,
      type: 'SYSTEM',
      title: 'Program assignment',
      message: `You have been assigned to ${programName} as ${programRole.toLowerCase()}.`,
      link: `/dashboard/programs/${programAssignment.program._id.toString()}`,
      data: {
        programId: programAssignment.program._id.toString(),
        programRole,
        assignedBy: assignedBy?._id?.toString(),
      },
      priority: 'MEDIUM',
    });
  } catch (notificationError) {
    logger.error('Failed to notify user of program assignment:', notificationError);
  }

  if (!sendEmail) {
    return;
  }

  try {
    const { sendProgramAssignmentEmail } = await import('../../../config/email.js');
    await sendProgramAssignmentEmail(
      user,
      {
        programId: programAssignment.program._id.toString(),
        programName: inviteContext?.programName || programAssignment.program.name,
        cohortName: inviteContext?.cohortName || cohortAssignment?.membership?.cohortId?.name || null,
        programRole,
      },
      assignedBy
    );
  } catch (emailError) {
    logger.error('Failed to send program assignment email:', emailError);
  }
}

async function assignExistingInstructorToProgram({
  existingUser,
  requestedRole,
  cohortId,
  programId,
  roleInCohort,
  assignedBy,
  sendEmail = true,
}) {
  if (requestedRole !== INSTRUCTOR_ROLE || existingUser.role !== INSTRUCTOR_ROLE) {
    const error = new Error(
      'This email already belongs to a user with a different role'
    );
    error.code = 'EXISTING_USER_ROLE_CONFLICT';
    error.statusCode = 400;
    throw error;
  }

  const { inviteContext, assignment } = await buildInviteAssignment({
    role: requestedRole,
    cohortId,
    programId,
    roleInCohort,
    skipCohortCapacityCheck: true,
  });

  const { enrollUserInProgram } = await import(
    '../../programs/services/programEnrollmentService.js'
  );
  const programAssignment = await enrollUserInProgram(
    existingUser._id,
    assignment.programId,
    {
      status: 'ACTIVE',
      skipCapacityCheck: true,
      programRole: INSTRUCTOR_ROLE,
    }
  );

  const cohortAssignment = await assignUserToCohort(
    existingUser._id,
    assignment.cohortId,
    assignment.roleInCohort || roleInCohort
  );
  const wasAlreadyAssigned =
    !programAssignment.isNew &&
    !programAssignment.wasActivated &&
    !programAssignment.programRoleChanged &&
    !cohortAssignment.isNew;

  if (!wasAlreadyAssigned) {
    await notifyUserOfProgramAssignment({
      user: existingUser,
      programAssignment,
      cohortAssignment,
      programRole: INSTRUCTOR_ROLE,
      inviteContext,
      assignedBy,
      sendEmail,
    });
  }

  return {
    user: existingUser,
    programAssignment,
    cohortAssignment,
    wasAlreadyAssigned,
  };
}

function acknowledgeExistingPlatformAdmin(existingUser, requestedRole) {
  if (!isPlatformAdminRole(existingUser.role)) {
    return null;
  }

  if (existingUser.role !== requestedRole) {
    const error = new Error(
      'This email already belongs to a user with a different role'
    );
    error.code = 'EXISTING_USER_ROLE_CONFLICT';
    error.statusCode = 400;
    throw error;
  }

  return {
    user: existingUser,
    assigned: false,
    alreadyHasAccess: true,
    wasAlreadyAssigned: true,
  };
}

async function handleExistingUserProgramInvite({
  existingUser,
  requestedRole,
  cohortId,
  programId,
  roleInCohort,
  assignedBy,
  sendEmail = true,
}) {
  const platformAdminAcknowledgement = acknowledgeExistingPlatformAdmin(
    existingUser,
    requestedRole
  );
  if (platformAdminAcknowledgement) {
    return platformAdminAcknowledgement;
  }

  if (requestedRole === PARTICIPANT_ROLE && existingUser.role === PARTICIPANT_ROLE) {
    const assignmentResult = await assignExistingParticipantToProgram({
      existingUser,
      requestedRole,
      cohortId,
      programId,
      roleInCohort,
      assignedBy,
      sendEmail,
    });
    return {
      ...assignmentResult,
      assigned: true,
      programRole: PARTICIPANT_ROLE,
    };
  }

  if (requestedRole === INSTRUCTOR_ROLE && existingUser.role === INSTRUCTOR_ROLE) {
    const assignmentResult = await assignExistingInstructorToProgram({
      existingUser,
      requestedRole,
      cohortId,
      programId,
      roleInCohort,
      assignedBy,
      sendEmail,
    });
    return {
      ...assignmentResult,
      assigned: true,
      programRole: INSTRUCTOR_ROLE,
    };
  }

  const error = new Error(
    'This email already belongs to a user with a different role'
  );
  error.code = 'EXISTING_USER_ROLE_CONFLICT';
  error.statusCode = 400;
  throw error;
}

async function resolveExcelRowAssignment({
  rowProgramCode,
  rowCohortName,
  fallbackProgramId,
  fallbackCohortId,
}) {
  let programId = fallbackProgramId || null;
  let cohortId = fallbackCohortId || null;

  if (rowProgramCode) {
    const { default: Program } = await import('../../programs/models/Program.js');
    const program = await Program.findOne({
      code: rowProgramCode.toString().trim().toUpperCase(),
    }).select('_id name code');

    if (!program) {
      const error = new Error(`Program code "${rowProgramCode}" was not found`);
      error.code = 'PROGRAM_NOT_FOUND';
      throw error;
    }

    programId = program._id.toString();
    cohortId = null;
  }

  if (rowCohortName) {
    if (!programId) {
      const error = new Error('A programCode is required when cohortName is provided');
      error.code = 'PROGRAM_REQUIRED_FOR_COHORT';
      throw error;
    }

    const { Cohort } = await import('../../cohorts/models/Cohort.js');
    const escapedCohortName = escapeRegex(rowCohortName.toString().trim());
    const cohort = await Cohort.findOne({
      programId,
      name: { $regex: `^${escapedCohortName}$`, $options: 'i' },
    }).select('_id name programId');

    if (!cohort) {
      const error = new Error(`Cohort "${rowCohortName}" was not found for the selected program`);
      error.code = 'COHORT_NOT_FOUND';
      throw error;
    }

    cohortId = cohort._id.toString();
  }

  return { programId, cohortId };
}

function existingUserAssignmentErrorResponse(res, error) {
  if (error.code === 'EXISTING_USER_ROLE_CONFLICT') {
    return res.status(error.statusCode || 400).json({
      ok: false,
      error: {
        code: error.code,
        message: error.message,
      },
    });
  }
  return inviteValidationErrorResponse(res, error);
}

// GET /users/profile - Get current user profile
export const getProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('-password');
    return successResponse(res, { user }, 'Profile retrieved successfully');
  } catch (error) {
    logger.error('Get profile error:', error);
    return errorResponse(res, error);
  }
};

// PATCH /users/profile - Update user profile
export const updateProfile = async (req, res) => {
  try {
    const { name, email } = req.body;
    const updates = {};

    if (name) updates.name = name;
    if (email) {
      // Check if email is already taken
      const existingUser = await User.findByEmail(email);
      if (existingUser && existingUser._id.toString() !== req.user._id.toString()) {
        return res.status(400).json({
          ok: false,
          error: {
            code: 'EMAIL_TAKEN',
            message: 'Email is already taken',
          },
        });
      }
      updates.email = email;
    }

    const user = await User.findByIdAndUpdate(
      req.user._id,
      updates,
      { new: true, runValidators: true }
    ).select('-password');

    return successResponse(res, { user }, 'Profile updated successfully');
  } catch (error) {
    logger.error('Update profile error:', error);
    return errorResponse(res, error);
  }
};

// POST /users/avatar - Upload profile picture
export const uploadAvatar = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'NO_FILE',
          message: 'No file uploaded',
        },
      });
    }

    // Upload to Cloudinary
    const result = await uploadToCloudinary(req.file, 'avatars');

    // Update user avatar
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { avatarUrl: result.url },
      { new: true }
    ).select('-password');

    return successResponse(res, { user }, 'Avatar uploaded successfully');
  } catch (error) {
    logger.error('Upload avatar error:', error);
    return errorResponse(res, error);
  }
};

// PATCH /users/change-password - Change password
export const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;

    // Get user with password
    const user = await User.findById(req.user._id).select('+password');
    
    // Verify current password
    const isCurrentPasswordValid = await user.comparePassword(currentPassword);
    if (!isCurrentPasswordValid) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'INVALID_PASSWORD',
          message: 'Current password is incorrect',
        },
      });
    }

    // Update password
    user.password = newPassword;
    await user.save();

    try {
      const { sendPasswordChangedEmail } = await import('../../../config/email.js');
      await sendPasswordChangedEmail(user);
    } catch (emailError) {
      logger.error('Failed to send password changed email:', emailError);
    }

    return successResponse(res, null, 'Password changed successfully');
  } catch (error) {
    logger.error('Change password error:', error);
    return errorResponse(res, error);
  }
};

// GET /users/preferences - Get user preferences
export const getPreferences = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('preferences');
    const preferences = {
      emailNotifications: user?.preferences?.emailNotifications ?? true,
      pushNotifications: user?.preferences?.pushNotifications ?? false,
      language: user?.preferences?.language ?? 'en',
      timezone: user?.preferences?.timezone ?? 'UTC',
      weeklyLessonGoal: user?.preferences?.weeklyLessonGoal ?? 3,
    };

    return successResponse(res, { preferences }, 'Preferences retrieved successfully');
  } catch (error) {
    logger.error('Get preferences error:', error);
    return errorResponse(res, error);
  }
};

// PATCH /users/preferences - Update user preferences
export const updatePreferences = async (req, res) => {
  try {
    const { emailNotifications, pushNotifications, language, timezone, weeklyLessonGoal } = req.body;

    const user = await User.findById(req.user._id);
    if (!user) {
      return notFoundResponse(res, 'User');
    }

    user.preferences = {
      emailNotifications: emailNotifications ?? user.preferences?.emailNotifications ?? true,
      pushNotifications: pushNotifications ?? user.preferences?.pushNotifications ?? false,
      language: language ?? user.preferences?.language ?? 'en',
      timezone: timezone ?? user.preferences?.timezone ?? 'UTC',
      weeklyLessonGoal: weeklyLessonGoal ?? user.preferences?.weeklyLessonGoal ?? 3,
    };
    await user.save();

    return successResponse(res, { preferences: user.preferences }, 'Preferences updated successfully');
  } catch (error) {
    logger.error('Update preferences error:', error);
    return errorResponse(res, error);
  }
};

// Admin User Management

// GET /users - List all users (admin)
export const getAllUsers = async (req, res) => {
  try {
    const { page, limit } = getPaginationParams(req.query);
    const { role, status, search } = req.query;

    // Build query
    const query = {};
    if (role) query.role = role;
    if (status === 'PENDING') {
      query.inviteToken = { $ne: null, $exists: true };
    } else if (status) {
      query.status = status;
    }
    if (search) {
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { email: { $regex: search, $options: 'i' } },
      ];
    }

    // Get total count
    const total = await User.countDocuments(query);

    // Get users with pagination
    const users = await User.find(query)
      .select('-password')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);

    const publicUsers = users.map((user) => user.toPublicJSON());
    const result = createPaginationResult(publicUsers, total, page, limit);
    return successResponse(res, result, 'Users retrieved successfully');
  } catch (error) {
    logger.error('Get all users error:', error);
    return errorResponse(res, error);
  }
};

// GET /users/:id - Get specific user (admin)
export const getUserById = async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select('-password');
    
    if (!user) {
      return notFoundResponse(res, 'User');
    }

    return successResponse(res, { user: user.toPublicJSON() }, 'User retrieved successfully');
  } catch (error) {
    logger.error('Get user by ID error:', error);
    return errorResponse(res, error);
  }
};

// PATCH /users/:id - Update user (admin)
export const updateUser = async (req, res) => {
  try {
    const { name, email, role, status } = req.body;
    const existingUser = await User.findById(req.params.id);

    if (!existingUser) {
      return notFoundResponse(res, 'User');
    }

    if (
      existingUser.role === SUPER_ADMIN_ROLE &&
      !isSuperAdmin(req.user)
    ) {
      return superAdminOnlyResponse(
        res,
        'Only a Super Admin can modify another Super Admin'
      );
    }

    try {
      assertCanAssignRole(req.user, role);
    } catch (roleError) {
      const response = roleAssignmentErrorResponse(res, roleError);
      if (response) return response;
      throw roleError;
    }

    const updates = {};

    if (name) updates.name = name;
    if (email) updates.email = email;
    if (role) updates.role = role;
    if (status) updates.status = status;

    const user = await User.findByIdAndUpdate(
      req.params.id,
      updates,
      { new: true, runValidators: true }
    ).select('-password');

    return successResponse(res, { user: user.toPublicJSON() }, 'User updated successfully');
  } catch (error) {
    logger.error('Update user error:', error);
    return errorResponse(res, error);
  }
};

// DELETE /users/:id - Delete user (admin)
export const deleteUser = async (req, res) => {
  try {
    if (req.params.id === req.user._id.toString()) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'CANNOT_DELETE_SELF',
          message: 'A Super Admin cannot delete their own account',
        },
      });
    }

    const user = await User.findByIdAndDelete(req.params.id);
    
    if (!user) {
      return notFoundResponse(res, 'User');
    }

    return successResponse(res, null, 'User deleted successfully');
  } catch (error) {
    logger.error('Delete user error:', error);
    return errorResponse(res, error);
  }
};

// POST /users/:id/resend-invite - Resend invitation email (admin)
export const resendInvite = async (req, res) => {
  try {
    const user = await User.findById(req.params.id).select('+password');

    if (!user) {
      return notFoundResponse(res, 'User');
    }

    if (!user.inviteToken && user.password) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'USER_ALREADY_ONBOARDED',
          message: 'User has already completed onboarding',
        },
      });
    }

    const crypto = await import('crypto');
    const inviteToken = crypto.randomBytes(32).toString('hex');
    user.inviteToken = inviteToken;
    user.inviteTokenExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await user.save();

    try {
      const { sendInvitationEmail } = await import('../../../config/email.js');
      const inviteContext = await resolveInviteContextFromAssignment(user);
      await sendInvitationEmail(user, inviteToken, req.user, inviteContext);
    } catch (emailError) {
      logger.error('Failed to resend invite email:', emailError);
      return res.status(500).json({
        ok: false,
        error: {
          code: 'EMAIL_SEND_FAILED',
          message: 'Failed to send invitation email',
        },
      });
    }

    return successResponse(res, {
      user: user.toPublicJSON(),
      message: 'Invitation email resent successfully',
    }, 'Invitation email resent successfully');
  } catch (error) {
    logger.error('Resend invite error:', error);
    return errorResponse(res, error);
  }
};

// POST /users/bulk-actions - Bulk user operations
export const bulkActions = async (req, res) => {
  try {
    const { action, userIds } = req.body;

    if (!userIds || !Array.isArray(userIds) || userIds.length === 0) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'INVALID_USER_IDS',
          message: 'User IDs array is required',
        },
      });
    }

    let result;
    switch (action) {
      case 'activate':
        result = await User.updateMany(
          { _id: { $in: userIds } },
          { status: 'ACTIVE' }
        );
        break;
      case 'suspend':
        result = await User.updateMany(
          { _id: { $in: userIds } },
          { status: 'SUSPENDED' }
        );
        break;
      case 'delete':
        if (!isSuperAdmin(req.user)) {
          return superAdminOnlyResponse(res);
        }
        if (userIds.some((userId) => userId === req.user._id.toString())) {
          return res.status(400).json({
            ok: false,
            error: {
              code: 'CANNOT_DELETE_SELF',
              message: 'A Super Admin cannot delete their own account',
            },
          });
        }
        result = await User.deleteMany({ _id: { $in: userIds } });
        break;
      case 'resend_invite': {
        const pendingUsers = await User.find({
          _id: { $in: userIds },
          inviteToken: { $ne: null, $exists: true },
        });
        const { sendInvitationEmail } = await import('../../../config/email.js');
        const crypto = await import('crypto');
        let sent = 0;
        let skipped = 0;

        for (const pendingUser of pendingUsers) {
          try {
            const inviteToken = crypto.randomBytes(32).toString('hex');
            pendingUser.inviteToken = inviteToken;
            pendingUser.inviteTokenExpires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
            await pendingUser.save();
            const inviteContext = await resolveInviteContextFromAssignment(pendingUser);
            await sendInvitationEmail(pendingUser, inviteToken, req.user, inviteContext);
            sent += 1;
          } catch (emailError) {
            logger.error(`Failed to resend invite to ${pendingUser.email}:`, emailError);
            skipped += 1;
          }
        }

        skipped += userIds.length - pendingUsers.length;
        result = { sent, skipped };
        break;
      }
      default:
        return res.status(400).json({
          ok: false,
          error: {
            code: 'INVALID_ACTION',
            message: 'Invalid action specified',
          },
        });
    }

    return successResponse(res, { result }, 'Bulk action completed successfully');
  } catch (error) {
    logger.error('Bulk actions error:', error);
    return errorResponse(res, error);
  }
};

// GET /users/search - Search users
export const searchUsers = async (req, res) => {
  try {
    const { q, role, status } = req.query;
    const { page, limit } = getPaginationParams(req.query);

    // Build search query
    const query = {};
    if (q) {
      query.$or = [
        { name: { $regex: q, $options: 'i' } },
        { email: { $regex: q, $options: 'i' } },
      ];
    }
    if (role) query.role = role;
    if (status === 'PENDING') {
      query.inviteToken = { $ne: null, $exists: true };
    } else if (status) {
      query.status = status;
    }

    // Get total count
    const total = await User.countDocuments(query);

    // Get users with pagination
    const users = await User.find(query)
      .select('-password')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);

    const publicUsers = users.map((user) => user.toPublicJSON());
    const result = createPaginationResult(publicUsers, total, page, limit);
    return successResponse(res, result, 'Search completed successfully');
  } catch (error) {
    logger.error('Search users error:', error);
    return errorResponse(res, error);
  }
};

// POST /users/:id/verify - Verify instructor (admin)
export const verifyInstructor = async (req, res) => {
  try {
    const user = await User.findById(req.params.id);
    
    if (!user) {
      return notFoundResponse(res, 'User');
    }

    if (user.role !== 'INSTRUCTOR') {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'NOT_INSTRUCTOR',
          message: 'User is not an instructor',
        },
      });
    }

    // In a real implementation, you might have a verification field
    // For now, we'll just return success
    return successResponse(res, { user }, 'Instructor verified successfully');
  } catch (error) {
    logger.error('Verify instructor error:', error);
    return errorResponse(res, error);
  }
};

// POST /users/invite - Invite user (admin)
export const inviteUser = async (req, res) => {
  try {
    const {
      name,
      email,
      role = 'PARTICIPANT',
      cohortId,
      programId,
      roleInCohort = 'MEMBER',
    } = req.body;
    const shouldSendAssignmentEmail = parseSendInvitationEmailFlag(
      req.body.sendInvitationEmail ?? req.body.sendWelcomeEmail
    );

    try {
      assertCanAssignRole(req.user, role);
    } catch (roleError) {
      const response = roleAssignmentErrorResponse(res, roleError);
      if (response) return response;
      throw roleError;
    }

    // Check if user already exists
    const existingUser = await User.findByEmail(email);
    if (existingUser) {
      try {
        const assignmentResult = await handleExistingUserProgramInvite({
          existingUser,
          requestedRole: role,
          cohortId,
          programId,
          roleInCohort,
          assignedBy: req.user,
          sendEmail: shouldSendAssignmentEmail,
        });

        const userData = existingUser.toPublicJSON
          ? existingUser.toPublicJSON()
          : existingUser;
        const message = assignmentResult.alreadyHasAccess
          ? 'User already has platform access.'
          : assignmentResult.wasAlreadyAssigned
            ? 'User is already assigned to this program.'
            : 'Existing user assigned to program successfully.';

        return successResponse(res, {
          user: userData,
          assigned: assignmentResult.assigned,
          alreadyAssigned: assignmentResult.wasAlreadyAssigned,
          alreadyHasAccess: assignmentResult.alreadyHasAccess || false,
          ...(assignmentResult.programRole ? { programRole: assignmentResult.programRole } : {}),
          message,
        }, message, 200);
      } catch (assignmentError) {
        const assignmentResponse = existingUserAssignmentErrorResponse(
          res,
          assignmentError
        );
        if (assignmentResponse) return assignmentResponse;
        throw assignmentError;
      }
    }

    let inviteContext;
    let assignment;
    try {
      ({ inviteContext, assignment } = await buildInviteAssignment({
        role,
        cohortId,
        programId,
        roleInCohort,
      }));
    } catch (validationError) {
      const validationResponse = inviteValidationErrorResponse(res, validationError);
      if (validationResponse) return validationResponse;
      throw validationError;
    }

    // Generate invite token
    const crypto = await import('crypto');
    const inviteToken = crypto.randomBytes(32).toString('hex');
    const inviteTokenExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    // Create user without password (they'll set it via invite)
    const user = new User({
      name,
      email,
      role,
      status: 'ACTIVE',
      inviteToken,
      inviteTokenExpires: inviteTokenExpiry,
      invitedBy: req.user._id,
      ...(assignment ? { cohortAssignment: assignment } : {}),
    });

    await user.save();

    // Send invite email
    try {
      const { sendInvitationEmail } = await import('../../../config/email.js');
      await sendInvitationEmail(user, inviteToken, req.user, inviteContext);
    } catch (emailError) {
      logger.error('Failed to send invite email:', emailError);
      // Don't fail the request if email fails, but log it
    }

    const userData = user.toPublicJSON();

    return successResponse(res, {
      user: userData,
      message: 'User invited successfully. Invitation email sent.',
    }, 'User invited successfully', 201);
  } catch (error) {
    logger.error('Invite user error:', error);
    return errorResponse(res, error);
  }
};

// POST /users/bulk-invite - Bulk invite users (admin)
export const bulkInviteUsers = async (req, res) => {
  try {
    const {
      users,
      cohortId,
      programId,
      roleInCohort = 'MEMBER',
      sendInvitationEmail: shouldSendInvitationEmail = true,
    } = req.body;

    const results = {
      successful: [],
      failed: [],
      skipped: [],
    };

    // Process each user
    for (const userData of users) {
      try {
        const {
          name,
          email,
          role = 'PARTICIPANT',
          roleInCohort: userRoleInCohort = roleInCohort,
        } = userData;

        assertCanAssignRole(req.user, role);

        // Check if user already exists
        const existingUser = await User.findByEmail(email);
        if (existingUser) {
          try {
            const assignmentResult = await handleExistingUserProgramInvite({
              existingUser,
              requestedRole: role,
              cohortId,
              programId,
              roleInCohort: userRoleInCohort,
              assignedBy: req.user,
              sendEmail: shouldSendInvitationEmail,
            });
            results.successful.push({
              email,
              name: existingUser.name || name,
              role: existingUser.role,
              userId: existingUser._id,
              assignedExistingUser: assignmentResult.assigned,
              alreadyAssigned: assignmentResult.wasAlreadyAssigned,
              alreadyHasAccess: assignmentResult.alreadyHasAccess || false,
              ...(assignmentResult.programRole ? { programRole: assignmentResult.programRole } : {}),
            });
          } catch (assignmentError) {
            results.failed.push({
              email,
              reason: assignmentError.message || 'Failed to assign existing user',
              name,
            });
          }
          continue;
        }

        let inviteContext;
        let assignment;
        try {
          ({ inviteContext, assignment } = await buildInviteAssignment({
            role,
            cohortId,
            programId,
            roleInCohort: userRoleInCohort,
          }));
        } catch (validationError) {
          results.failed.push({
            email,
            reason: validationError.message || 'Invalid invite assignment',
            name,
          });
          continue;
        }

        // Generate invite token
        const crypto = await import('crypto');
        const inviteToken = crypto.randomBytes(32).toString('hex');
        const inviteTokenExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

        // Create user without password
        const user = new User({
          name,
          email,
          role,
          status: 'ACTIVE',
          inviteToken,
          inviteTokenExpires: inviteTokenExpiry,
          invitedBy: req.user._id,
          ...(assignment ? { cohortAssignment: assignment } : {}),
        });

        await user.save();

        // Send invite email
        if (shouldSendInvitationEmail) {
          try {
            const { sendInvitationEmail } = await import('../../../config/email.js');
            await sendInvitationEmail(user, inviteToken, req.user, inviteContext);
          } catch (emailError) {
            logger.error(`Failed to send invite email to ${email}:`, emailError);
            // Don't fail the entire request if email fails
          }
        }

        results.successful.push({
          email,
          name,
          role,
          userId: user._id,
        });

      } catch (error) {
        logger.error(`Error processing user ${userData.email}:`, error);
        results.failed.push({
          email: userData.email,
          reason: error.message || 'Unknown error',
          name: userData.name,
        });
      }
    }

    // Log the bulk invite operation
    logger.info('Bulk invite completed', {
      totalUsers: users.length,
      successful: results.successful.length,
      failed: results.failed.length,
      skipped: results.skipped.length,
      invitedBy: req.user._id,
      cohortId,
    });

    return successResponse(res, {
      results,
      summary: {
        total: users.length,
        successful: results.successful.length,
        failed: results.failed.length,
        skipped: results.skipped.length,
      },
    }, `Bulk invite completed. ${results.successful.length} users invited successfully.`);

  } catch (error) {
    logger.error('Bulk invite error:', error);
    return errorResponse(res, error);
  }
};

// POST /users/bulk-invite-excel - Bulk invite users from Excel file (admin)
export const bulkInviteUsersFromExcel = async (req, res) => {
  try {
    const shouldSendInvitationEmail = parseSendInvitationEmailFlag(
      req.body.sendInvitationEmail ?? req.body.sendWelcomeEmail
    );
    const { cohortId, programId, roleInCohort = 'MEMBER' } = req.body;
    
    // Check if file was uploaded
    if (!req.file) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'NO_FILE',
          message: 'No Excel file uploaded',
        },
      });
    }

    // Import ExcelService
    const ExcelService = (await import('../services/excelService.js')).default;

    // Validate file
    try {
      ExcelService.validateFile(req.file);
    } catch (validationError) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'INVALID_FILE',
          message: validationError.message,
        },
      });
    }

    // Process Excel file
    let processedData;
    try {
      processedData = ExcelService.processExcelFile(req.file.buffer);
    } catch (processingError) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'PROCESSING_ERROR',
          message: processingError.message,
        },
      });
    }

    // Check if we have any valid users
    if (processedData.users.length === 0) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'NO_VALID_USERS',
          message: 'No valid users found in Excel file',
        },
        data: {
          excelProcessing: processedData,
        },
      });
    }

    // Check if we have too many users (limit to 1000 for Excel uploads)
    if (processedData.users.length > 1000) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'TOO_MANY_USERS',
          message: 'Maximum 1000 users allowed per Excel upload',
        },
        data: {
          totalUsers: processedData.users.length,
        },
      });
    }

    // Validate cohort if provided
    let cohort = null;
    if (cohortId) {
      const { Cohort } = await import('../../cohorts/models/Cohort.js');
      cohort = await Cohort.findById(cohortId);
      if (!cohort) {
        return res.status(400).json({
          ok: false,
          error: {
            code: 'COHORT_NOT_FOUND',
            message: 'Cohort not found',
          },
        });
      }
    }

    const results = {
      successful: [],
      failed: [],
      skipped: [],
      excelErrors: processedData.errors,
    };

    // Process each user from Excel
    for (const userData of processedData.users) {
      try {
        const {
          name,
          email,
          role = 'PARTICIPANT',
          programCode: rowProgramCode,
          cohortName: rowCohortName,
          roleInCohort: userRoleInCohort = roleInCohort,
        } = userData;

        assertCanAssignRole(req.user, role);
        const rowAssignment = isPlatformAdminRole(role)
          ? { programId: null, cohortId: null }
          : await resolveExcelRowAssignment({
              rowProgramCode,
              rowCohortName,
              fallbackProgramId: programId,
              fallbackCohortId: cohortId,
            });

        // Check if user already exists
        const existingUser = await User.findByEmail(email);
        if (existingUser) {
          try {
            const assignmentResult = await handleExistingUserProgramInvite({
              existingUser,
              requestedRole: role,
              cohortId: rowAssignment.cohortId,
              programId: rowAssignment.programId,
              roleInCohort: userRoleInCohort,
              assignedBy: req.user,
              sendEmail: shouldSendInvitationEmail,
            });
            results.successful.push({
              email,
              name: existingUser.name || name,
              role: existingUser.role,
              userId: existingUser._id,
              assignedExistingUser: assignmentResult.assigned,
              alreadyAssigned: assignmentResult.wasAlreadyAssigned,
              alreadyHasAccess: assignmentResult.alreadyHasAccess || false,
              ...(assignmentResult.programRole ? { programRole: assignmentResult.programRole } : {}),
            });
          } catch (assignmentError) {
            results.failed.push({
              email,
              reason: assignmentError.message || 'Failed to assign existing user',
              name,
            });
          }
          continue;
        }

        let inviteContext;
        let assignment;
        try {
          ({ inviteContext, assignment } = await buildInviteAssignment({
            role,
            cohortId: rowAssignment.cohortId,
            programId: rowAssignment.programId,
            roleInCohort: userRoleInCohort,
          }));
        } catch (validationError) {
          results.failed.push({
            email,
            reason: validationError.message || 'Invalid invite assignment',
            name,
          });
          continue;
        }

        // Generate invite token
        const crypto = await import('crypto');
        const inviteToken = crypto.randomBytes(32).toString('hex');
        const inviteTokenExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

        // Create user without password
        const user = new User({
          name,
          email,
          role,
          status: 'ACTIVE',
          inviteToken,
          inviteTokenExpires: inviteTokenExpiry,
          invitedBy: req.user._id,
          ...(assignment ? { cohortAssignment: assignment } : {}),
        });

        await user.save();

        // Send invite email
        if (shouldSendInvitationEmail) {
          try {
            const { sendInvitationEmail } = await import('../../../config/email.js');
            await sendInvitationEmail(user, inviteToken, req.user, inviteContext);
          } catch (emailError) {
            logger.error(`Failed to send invite email to ${email}:`, emailError);
            // Don't fail the entire request if email fails
          }
        }

        results.successful.push({
          email,
          name,
          role,
          programId: rowAssignment.programId,
          cohortId: rowAssignment.cohortId,
          userId: user._id,
        });

      } catch (error) {
        logger.error(`Error processing user ${userData.email}:`, error);
        results.failed.push({
          email: userData.email,
          reason: error.message || 'Unknown error',
          name: userData.name,
        });
      }
    }

    // Log the Excel bulk invite operation
    logger.info('Excel bulk invite completed', {
      totalRows: processedData.totalRows,
      validRows: processedData.validRows,
      invalidRows: processedData.invalidRows,
      successful: results.successful.length,
      failed: results.failed.length,
      skipped: results.skipped.length,
      invitedBy: req.user._id,
      cohortId,
      fileName: req.file.originalname,
    });

    return successResponse(res, {
      results,
      excelProcessing: {
        totalRows: processedData.totalRows,
        validRows: processedData.validRows,
        invalidRows: processedData.invalidRows,
        errors: processedData.errors,
      },
      summary: {
        total: processedData.users.length,
        successful: results.successful.length,
        failed: results.failed.length,
        skipped: results.skipped.length,
      },
    }, `Excel bulk invite completed. ${results.successful.length} users invited successfully.`);

  } catch (error) {
    logger.error('Excel bulk invite error:', error);
    return errorResponse(res, error);
  }
};

// GET /users/bulk-invite-template - Download Excel template (admin)
export const downloadBulkInviteTemplate = async (req, res) => {
  try {
    // Import ExcelService
    const ExcelService = (await import('../services/excelService.js')).default;
    const { default: Program } = await import('../../programs/models/Program.js');
    const programs = await Program.find({ status: 'ACTIVE' })
      .sort({ name: 1 })
      .select('code name')
      .lean();

    // Generate template
    const templateBuffer = ExcelService.generateTemplate({
      includeSuperAdmin: req.user?.role === SUPER_ADMIN_ROLE,
      programs: programs.map((program) => ({
        code: program.code,
        name: program.name,
      })),
    });

    // Set response headers
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="bulk_invite_template.xlsx"');
    res.setHeader('Content-Length', templateBuffer.length);

    // Send the file
    res.send(templateBuffer);

  } catch (error) {
    logger.error('Template download error:', error);
    return errorResponse(res, error);
  }
};
