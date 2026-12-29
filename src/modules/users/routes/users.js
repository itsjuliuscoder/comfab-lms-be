import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../../../config/env.js';
import { requireAuth } from '../../../middleware/auth.js';
import { requireAdmin, requireInstructor, requireSuperAdmin } from '../../../middleware/rbac.js';
import { validateBody, validateQuery } from '../../../middleware/validation.js';
import { asyncHandler } from '../../../middleware/error.js';
import {
  getProfile,
  updateProfile,
  uploadAvatar,
  changePassword,
  getPreferences,
  updatePreferences,
  getAllUsers,
  getUserById,
  updateUser,
  deleteUser,
  bulkActions,
  searchUsers,
  verifyInstructor,
  inviteUser,
  bulkInviteUsers,
  bulkInviteUsersFromExcel,
  downloadBulkInviteTemplate,
  resendInvite,
} from '../controllers/userController.js';
import { getMyLearningSummary } from '../../learning/controllers/learningSummaryController.js';

const router = express.Router();

// Configure multer for file uploads
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.upload.maxFileSizeMB * 1024 * 1024, // Use environment variable
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'), false);
    }
  },
});

// Configure multer for Excel file uploads
const excelUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.upload.maxFileSizeMB * 1024 * 1024, // Use environment variable
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', // .xlsx
      'application/vnd.ms-excel', // .xls
      'application/octet-stream' // Generic binary
    ];
    
    if (allowedTypes.includes(file.mimetype) || file.originalname.match(/\.(xlsx|xls)$/i)) {
      cb(null, true);
    } else {
      cb(new Error('Only Excel files (.xlsx, .xls) are allowed'), false);
    }
  },
});

// Validation schemas
const updateProfileSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters').max(100, 'Name cannot exceed 100 characters').optional(),
  email: z.string().email('Invalid email address').optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters'),
});

const updatePreferencesSchema = z.object({
  emailNotifications: z.boolean().optional(),
  pushNotifications: z.boolean().optional(),
  language: z.string().optional(),
  timezone: z.string().optional(),
  weeklyLessonGoal: z.number().int().min(1).max(21).optional(),
});

const updateUserSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters').max(100, 'Name cannot exceed 100 characters').optional(),
  email: z.string().email('Invalid email address').optional(),
  role: z.enum(['SUPER_ADMIN', 'ADMIN', 'INSTRUCTOR', 'PARTICIPANT']).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
});

const bulkActionsSchema = z.object({
  action: z.enum(['activate', 'suspend', 'delete', 'resend_invite']),
  userIds: z.array(z.string()).min(1, 'At least one user ID is required'),
});

const inviteUserSchema = z.object({
  name: z.string().min(2, 'Name must be at least 2 characters').max(100, 'Name cannot exceed 100 characters'),
  email: z.string().email('Invalid email address'),
  role: z.enum(['SUPER_ADMIN', 'ADMIN', 'INSTRUCTOR', 'PARTICIPANT']).default('PARTICIPANT'),
  cohortId: z.string().min(1, 'Cohort ID must be provided if specified').optional(),
  programId: z.string().min(1, 'Program ID must be provided if specified').optional(),
  roleInCohort: z.enum(['LEADER', 'MEMBER', 'MENTOR']).default('MEMBER').optional(),
});

const bulkInviteSchema = z.object({
  users: z.array(z.object({
    name: z.string().min(2, 'Name must be at least 2 characters').max(100, 'Name cannot exceed 100 characters'),
    email: z.string().email('Invalid email address'),
    role: z.enum(['SUPER_ADMIN', 'ADMIN', 'INSTRUCTOR', 'PARTICIPANT']).default('PARTICIPANT'),
    roleInCohort: z.enum(['LEADER', 'MEMBER', 'MENTOR']).default('MEMBER').optional(),
  })).min(1, 'At least one user is required').max(100, 'Maximum 100 users can be invited at once'),
  cohortId: z.string().min(1, 'Cohort ID must be provided if specified').optional(),
  programId: z.string().min(1, 'Program ID must be provided if specified').optional(),
  roleInCohort: z.enum(['LEADER', 'MEMBER', 'MENTOR']).default('MEMBER').optional(),
  sendInvitationEmail: z.boolean().default(true),
});

// User Profile Routes (authenticated users)
router.get('/profile', requireAuth, asyncHandler(getProfile));
router.patch('/profile', requireAuth, validateBody(updateProfileSchema), asyncHandler(updateProfile));
router.post('/avatar', requireAuth, upload.single('avatar'), asyncHandler(uploadAvatar));
router.patch('/change-password', requireAuth, validateBody(changePasswordSchema), asyncHandler(changePassword));
router.get('/me/learning-summary', requireAuth, asyncHandler(getMyLearningSummary));
router.get('/preferences', requireAuth, asyncHandler(getPreferences));
router.patch('/preferences', requireAuth, validateBody(updatePreferencesSchema), asyncHandler(updatePreferences));

// Admin User Management Routes (admin only)
router.post('/invite', requireAuth, requireAdmin, validateBody(inviteUserSchema), asyncHandler(inviteUser));
router.post('/bulk-invite', requireAuth, requireAdmin, validateBody(bulkInviteSchema), asyncHandler(bulkInviteUsers));
router.post('/bulk-invite-excel', requireAuth, requireAdmin, excelUpload.single('excelFile'), asyncHandler(bulkInviteUsersFromExcel));
router.get('/bulk-invite-template', requireAuth, requireAdmin, asyncHandler(downloadBulkInviteTemplate));

// User directory routes for admin management and instructor email recipient selection
router.get('/', requireAuth, requireInstructor, asyncHandler(getAllUsers));
router.get('/search', requireAuth, requireInstructor, asyncHandler(searchUsers));
router.get('/:id', requireAuth, requireAdmin, asyncHandler(getUserById));
router.patch('/:id', requireAuth, requireAdmin, validateBody(updateUserSchema), asyncHandler(updateUser));
router.delete('/:id', requireAuth, requireSuperAdmin, asyncHandler(deleteUser));
router.post('/:id/resend-invite', requireAuth, requireAdmin, asyncHandler(resendInvite));
router.post('/bulk-actions', requireAuth, requireAdmin, validateBody(bulkActionsSchema), asyncHandler(bulkActions));
router.post('/:id/verify', requireAuth, requireAdmin, asyncHandler(verifyInstructor));

export default router;
