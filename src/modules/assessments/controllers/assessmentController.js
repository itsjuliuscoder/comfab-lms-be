import { Assessment } from '../models/Assessment.js';
import { AssessmentSubmission } from '../models/AssessmentSubmission.js';
import { Course } from '../../courses/models/Course.js';
import { createNotification } from '../../notifications/services/notificationService.js';
import { successResponse, errorResponse, notFoundResponse, forbiddenResponse } from '../../../utils/response.js';
import { getPaginationParams, createPaginationResult } from '../../../utils/pagination.js';
import { logger } from '../../../utils/logger.js';
import { evaluateCourseCompletion, toCompletionPayload } from '../../completion/services/completionService.js';

// GET /assessments - Get all assessments for a course
export const getCourseAssessments = async (req, res) => {
  try {
    const { courseId } = req.params;
    const { page, limit } = getPaginationParams(req.query);
    const { type, status, search } = req.query;

    // Check if course exists
    const course = await Course.findById(courseId);
    if (!course) {
      return notFoundResponse(res, 'Course');
    }

    // Build query
    const query = { courseId };
    if (type) query.type = type;
    if (status === 'published') query.isPublished = true;
    if (status === 'draft') query.isPublished = false;
    if (search) {
      query.$or = [
        { title: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
        { tags: { $in: [new RegExp(search, 'i')] } },
      ];
    }

    // For non-admin users, only show published assessments
    if (!['SUPER_ADMIN', 'ADMIN'].includes(req.user?.role) && course.ownerId.toString() !== req.user?._id.toString()) {
      query.isPublished = true;
    }

    // Get total count
    const total = await Assessment.countDocuments(query);

    // Get assessments with pagination
    const assessments = await Assessment.find(query)
      .populate('ownerId', 'name email')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);

    const result = createPaginationResult(assessments, total, page, limit);
    return successResponse(res, result, 'Assessments retrieved successfully');
  } catch (error) {
    logger.error('Get course assessments error:', error);
    return errorResponse(res, error);
  }
};

// POST /assessments - Create assessment (instructor/admin)
export const createAssessment = async (req, res) => {
  try {
    const { courseId } = req.params;
    const {
      title,
      description,
      type,
      questions,
      timeLimit,
      passingScore,
      maxAttempts,
      isPublished,
      isAutoGraded,
      allowReview,
      showCorrectAnswers,
      dueDate,
      instructions,
      tags,
      difficulty,
    } = req.body;

    // Check if course exists
    const course = await Course.findById(courseId);
    if (!course) {
      return notFoundResponse(res, 'Course');
    }

    // Check permissions
    if (course.ownerId.toString() !== req.user._id.toString() && !['SUPER_ADMIN', 'ADMIN'].includes(req.user.role)) {
      return forbiddenResponse(res, 'Only course owner or admin can create assessments');
    }

    // Validate questions
    if (!questions || questions.length === 0) {
      return errorResponse(res, new Error('At least one question is required'), 400);
    }

    // Set order for questions if not provided
    questions.forEach((question, index) => {
      if (!question.order) {
        question.order = index + 1;
      }
    });

    const assessment = new Assessment({
      courseId,
      title,
      description,
      type,
      questions,
      timeLimit,
      passingScore,
      maxAttempts,
      isPublished: isPublished !== undefined ? isPublished : false,
      isAutoGraded: isAutoGraded !== undefined ? isAutoGraded : true,
      allowReview: allowReview !== undefined ? allowReview : true,
      showCorrectAnswers: showCorrectAnswers !== undefined ? showCorrectAnswers : false,
      dueDate,
      instructions,
      tags,
      difficulty,
      ownerId: req.user._id,
    });

    await assessment.save();

    const populatedAssessment = await Assessment.findById(assessment._id)
      .populate('ownerId', 'name email');

    return successResponse(res, { assessment: populatedAssessment }, 'Assessment created successfully', 201);
  } catch (error) {
    logger.error('Create assessment error:', error);
    return errorResponse(res, error);
  }
};

// GET /assessments/:id - Get assessment by ID
export const getAssessmentById = async (req, res) => {
  try {
    const { courseId, assessmentId } = req.params;

    const assessment = await Assessment.findById(assessmentId)
      .populate('ownerId', 'name email')
      .populate('courseId', 'title status ownerId');

    if (!assessment) {
      return notFoundResponse(res, 'Assessment');
    }

    // Check if assessment belongs to the course
    if (assessment.courseId._id.toString() !== courseId) {
      return notFoundResponse(res, 'Assessment not found in this course');
    }

    // Check permissions
    if (!assessment.isPublished && 
        !['SUPER_ADMIN', 'ADMIN'].includes(req.user?.role) && 
        assessment.ownerId._id.toString() !== req.user?._id.toString()) {
      return forbiddenResponse(res, 'Access denied');
    }

    return successResponse(res, { assessment }, 'Assessment retrieved successfully');
  } catch (error) {
    logger.error('Get assessment by ID error:', error);
    return errorResponse(res, error);
  }
};

// PUT /assessments/:id - Update assessment (instructor/admin)
export const updateAssessment = async (req, res) => {
  try {
    const { courseId, assessmentId } = req.params;
    const updates = req.body;

    const assessment = await Assessment.findById(assessmentId)
      .populate('courseId', 'ownerId');

    if (!assessment) {
      return notFoundResponse(res, 'Assessment');
    }

    // Check if assessment belongs to the course
    if (assessment.courseId._id.toString() !== courseId) {
      return notFoundResponse(res, 'Assessment not found in this course');
    }

    // Check permissions
    if (assessment.ownerId.toString() !== req.user._id.toString() && !['SUPER_ADMIN', 'ADMIN'].includes(req.user.role)) {
      return forbiddenResponse(res, 'Only assessment owner or admin can update assessment');
    }

    // If questions are being updated, validate them
    if (updates.questions) {
      if (updates.questions.length === 0) {
        return errorResponse(res, new Error('At least one question is required'), 400);
      }

      // Set order for questions if not provided
      updates.questions.forEach((question, index) => {
        if (!question.order) {
          question.order = index + 1;
        }
      });
    }

    const updatedAssessment = await Assessment.findByIdAndUpdate(
      assessmentId,
      updates,
      { new: true, runValidators: true }
    ).populate('ownerId', 'name email');

    return successResponse(res, { assessment: updatedAssessment }, 'Assessment updated successfully');
  } catch (error) {
    logger.error('Update assessment error:', error);
    return errorResponse(res, error);
  }
};

// DELETE /assessments/:id - Delete assessment (instructor/admin)
export const deleteAssessment = async (req, res) => {
  try {
    const { courseId, assessmentId } = req.params;

    const assessment = await Assessment.findById(assessmentId)
      .populate('courseId', 'ownerId');

    if (!assessment) {
      return notFoundResponse(res, 'Assessment');
    }

    // Check if assessment belongs to the course
    if (assessment.courseId._id.toString() !== courseId) {
      return notFoundResponse(res, 'Assessment not found in this course');
    }

    // Check permissions
    if (assessment.ownerId.toString() !== req.user._id.toString() && !['SUPER_ADMIN', 'ADMIN'].includes(req.user.role)) {
      return forbiddenResponse(res, 'Only assessment owner or admin can delete assessment');
    }

    // Check if there are any submissions
    const submissionCount = await AssessmentSubmission.countDocuments({ assessmentId });
    if (submissionCount > 0) {
      return errorResponse(res, new Error('Cannot delete assessment with existing submissions'), 400);
    }

    await Assessment.findByIdAndDelete(assessmentId);

    return successResponse(res, null, 'Assessment deleted successfully');
  } catch (error) {
    logger.error('Delete assessment error:', error);
    return errorResponse(res, error);
  }
};

// POST /assessments/:id/start - Start assessment attempt
export const startAssessment = async (req, res) => {
  try {
    const { courseId, assessmentId } = req.params;
    const userId = req.user._id;

    const assessment = await Assessment.findById(assessmentId)
      .populate('courseId', 'title status');

    if (!assessment) {
      return notFoundResponse(res, 'Assessment');
    }

    // Check if assessment belongs to the course
    if (assessment.courseId._id.toString() !== courseId) {
      return notFoundResponse(res, 'Assessment not found in this course');
    }

    // Check if assessment is published
    if (!assessment.isPublished) {
      return forbiddenResponse(res, 'Assessment is not available');
    }

    // Check if user has reached max attempts
    const existingSubmissions = await AssessmentSubmission.findUserSubmissions(assessmentId, userId);
    if (existingSubmissions.length >= assessment.maxAttempts) {
      return errorResponse(res, new Error('Maximum attempts reached for this assessment'), 400);
    }

    // Check if there's an in-progress submission
    const inProgressSubmission = existingSubmissions.find(sub => sub.status === 'IN_PROGRESS');
    if (inProgressSubmission) {
      return successResponse(res, { 
        submission: inProgressSubmission,
        message: 'Resuming existing attempt'
      }, 'Resuming existing attempt');
    }

    // Create new submission
    const attemptNumber = existingSubmissions.length + 1;
    const submission = new AssessmentSubmission({
      assessmentId,
      courseId,
      userId,
      attemptNumber,
      startTime: new Date(),
      maxPossibleScore: assessment.totalPoints,
      status: 'IN_PROGRESS',
      ipAddress: req.ip,
      userAgent: req.get('User-Agent'),
    });

    await submission.save();

    return successResponse(res, { 
      submission,
      assessment: {
        id: assessment._id,
        title: assessment.title,
        description: assessment.description,
        timeLimit: assessment.timeLimit,
        questionCount: assessment.questions.length,
        totalPoints: assessment.totalPoints,
        instructions: assessment.instructions,
      }
    }, 'Assessment started successfully');
  } catch (error) {
    logger.error('Start assessment error:', error);
    return errorResponse(res, error);
  }
};

// POST /assessments/:id/submit - Submit assessment
export const submitAssessment = async (req, res) => {
  try {
    const { courseId, assessmentId } = req.params;
    const { submissionId, answers } = req.body;
    const userId = req.user._id;

    const assessment = await Assessment.findById(assessmentId);
    if (!assessment) {
      return notFoundResponse(res, 'Assessment');
    }

    // Check if assessment belongs to the course
    if (assessment.courseId.toString() !== courseId) {
      return notFoundResponse(res, 'Assessment not found in this course');
    }

    // Find submission
    const submission = await AssessmentSubmission.findOne({
      _id: submissionId,
      assessmentId,
      userId,
      status: 'IN_PROGRESS'
    });

    if (!submission) {
      return notFoundResponse(res, 'Submission not found or already submitted');
    }

    // Validate answers
    if (!answers || answers.length === 0) {
      return errorResponse(res, new Error('At least one answer is required'), 400);
    }

    // Check time limit
    const timeSpent = Math.floor((new Date() - submission.startTime) / 1000);
    const isTimeLimitExceeded = assessment.timeLimit && timeSpent > (assessment.timeLimit * 60);

    // Process answers and grade if auto-graded
    const processedAnswers = answers.map((answer, index) => {
      const question = assessment.questions[index];
      if (!question) return null;

      let isCorrect = null;
      let score = 0;
      let feedback = '';

      if (assessment.isAutoGraded) {
        switch (question.type) {
          case 'MULTIPLE_CHOICE':
          case 'SINGLE_CHOICE':
          case 'TRUE_FALSE':
            isCorrect = answer.answer === question.correctAnswer;
            score = isCorrect ? question.points : 0;
            feedback = isCorrect ? 'Correct!' : `Incorrect. The correct answer was: ${question.correctAnswer}`;
            break;
          case 'SHORT_ANSWER':
          case 'ESSAY':
          case 'FILE_UPLOAD':
            isCorrect = null;
            score = 0;
            feedback = 'Pending manual review';
            break;
        }
      }

      return {
        questionId: question._id,
        questionIndex: index,
        answer: answer.answer,
        isCorrect,
        score,
        feedback,
        explanation: question.explanation,
        timeSpent: answer.timeSpent || 0,
      };
    }).filter(Boolean);

    // Update submission
    submission.answers = processedAnswers;
    submission.submitTime = new Date();
    submission.timeSpent = timeSpent;
    submission.isTimeLimitExceeded = isTimeLimitExceeded;

    // Calculate score if auto-graded
    if (assessment.isAutoGraded) {
      const scoreResult = submission.calculateScore();
      submission.checkPassed(assessment.passingScore);
      submission.status = 'GRADED';
    } else {
      submission.status = 'SUBMITTED';
    }

    await submission.save();

    try {
      const course = await Course.findById(courseId).select('ownerId title');
      if (assessment.isAutoGraded) {
        await createNotification({
          userId,
          type: 'ASSESSMENT_RESULT',
          title: 'Assessment graded',
          message: `Your "${assessment.title}" result is ready. Score: ${submission.percentage ?? 0}%.`,
          link: `/dashboard/courses/${courseId}/assessments/${assessmentId}/results`,
          data: {
            assessmentId: assessmentId.toString(),
            courseId: courseId.toString(),
            submissionId: submission._id.toString(),
          },
          priority: 'MEDIUM',
        });
      } else if (course?.ownerId) {
        await createNotification({
          userId: course.ownerId,
          type: 'ASSESSMENT_RESULT',
          title: 'Assessment needs review',
          message: `${req.user.name} submitted "${assessment.title}" for manual review.`,
          link: `/dashboard/courses/${courseId}/assessments/${assessmentId}/results`,
          data: {
            assessmentId: assessmentId.toString(),
            courseId: courseId.toString(),
            submissionId: submission._id.toString(),
            participantId: userId.toString(),
          },
          priority: 'HIGH',
        });
      }
    } catch (notificationError) {
      logger.error('Failed to send assessment notifications:', notificationError);
    }

    let courseCompletion = null;
    try {
      courseCompletion = toCompletionPayload(await evaluateCourseCompletion(userId, courseId));
    } catch (completionError) {
      logger.error('Failed to evaluate course completion after assessment:', completionError);
    }

    return successResponse(res, { 
      submission: submission.getSummary(),
      autoGraded: assessment.isAutoGraded,
      showCorrectAnswers: assessment.showCorrectAnswers,
      courseCompletion,
    }, 'Assessment submitted successfully');
  } catch (error) {
    logger.error('Submit assessment error:', error);
    return errorResponse(res, error);
  }
};

// GET /assessments/:id/submissions - Get user submissions for assessment
export const getUserSubmissions = async (req, res) => {
  try {
    const { courseId, assessmentId } = req.params;
    const userId = req.user._id;

    const assessment = await Assessment.findById(assessmentId);
    if (!assessment) {
      return notFoundResponse(res, 'Assessment');
    }

    // Check if assessment belongs to the course
    if (assessment.courseId.toString() !== courseId) {
      return notFoundResponse(res, 'Assessment not found in this course');
    }

    const submissions = await AssessmentSubmission.findUserSubmissions(assessmentId, userId);

    return successResponse(res, { submissions }, 'Submissions retrieved successfully');
  } catch (error) {
    logger.error('Get user submissions error:', error);
    return errorResponse(res, error);
  }
};

// GET /assessments/my-assessments - Get all assessments for the current user (participant)
export const getMyAssessments = async (req, res) => {
  try {
    const { page, limit } = getPaginationParams(req.query);
    const { status, type, courseId, search } = req.query;
    const userId = req.user._id;

    // Build query for assessments the user has access to
    let assessmentQuery = { isPublished: true };
    
    if (type) assessmentQuery.type = type;
    if (search) {
      assessmentQuery.$or = [
        { title: { $regex: search, $options: 'i' } },
        { description: { $regex: search, $options: 'i' } },
        { tags: { $in: [new RegExp(search, 'i')] } },
      ];
    }

    // If courseId is specified, filter by course
    if (courseId) {
      assessmentQuery.courseId = courseId;
    }

    // Get assessments
    const assessments = await Assessment.find(assessmentQuery)
      .populate('courseId', 'title status')
      .populate('ownerId', 'name email')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);

    // Get user's submissions for these assessments
    const assessmentIds = assessments.map(assessment => assessment._id);
    const submissions = await AssessmentSubmission.find({
      userId,
      assessmentId: { $in: assessmentIds }
    });

    // Create a map of assessmentId to submissions
    const submissionMap = {};
    submissions.forEach(submission => {
      if (!submissionMap[submission.assessmentId.toString()]) {
        submissionMap[submission.assessmentId.toString()] = [];
      }
      submissionMap[submission.assessmentId.toString()].push(submission);
    });

    // Enhance assessments with user's submission data
    const assessmentsWithSubmissions = assessments.map(assessment => {
      const userSubmissions = submissionMap[assessment._id.toString()] || [];
      const latestSubmission = userSubmissions.length > 0 
        ? userSubmissions.sort((a, b) => new Date(b.submitTime) - new Date(a.submitTime))[0]
        : null;

      return {
        ...assessment.toObject(),
        userSubmissions: {
          totalAttempts: userSubmissions.length,
          latestSubmission: latestSubmission ? {
            _id: latestSubmission._id,
            status: latestSubmission.status,
            totalScore: latestSubmission.totalScore,
            percentage: latestSubmission.percentage,
            passed: latestSubmission.passed,
            submitTime: latestSubmission.submitTime,
            attemptNumber: latestSubmission.attemptNumber
          } : null,
          canRetake: userSubmissions.length < assessment.maxAttempts,
          remainingAttempts: Math.max(0, assessment.maxAttempts - userSubmissions.length)
        }
      };
    });

    // Filter by status if specified
    let filteredAssessments = assessmentsWithSubmissions;
    if (status) {
      if (status === 'completed') {
        filteredAssessments = assessmentsWithSubmissions.filter(a => 
          a.userSubmissions.latestSubmission && 
          a.userSubmissions.latestSubmission.status === 'COMPLETED'
        );
      } else if (status === 'in_progress') {
        filteredAssessments = assessmentsWithSubmissions.filter(a => 
          a.userSubmissions.latestSubmission && 
          a.userSubmissions.latestSubmission.status === 'IN_PROGRESS'
        );
      } else if (status === 'not_started') {
        filteredAssessments = assessmentsWithSubmissions.filter(a => 
          a.userSubmissions.totalAttempts === 0
        );
      } else if (status === 'passed') {
        filteredAssessments = assessmentsWithSubmissions.filter(a => 
          a.userSubmissions.latestSubmission && 
          a.userSubmissions.latestSubmission.passed === true
        );
      } else if (status === 'failed') {
        filteredAssessments = assessmentsWithSubmissions.filter(a => 
          a.userSubmissions.latestSubmission && 
          a.userSubmissions.latestSubmission.passed === false
        );
      }
    }

    // Get total count for pagination
    const total = await Assessment.countDocuments(assessmentQuery);

    const result = createPaginationResult(filteredAssessments, total, page, limit);
    return successResponse(res, result, 'Your assessments retrieved successfully');
  } catch (error) {
    logger.error('Get my assessments error:', error);
    return errorResponse(res, error);
  }
};

// GET /assessments/:id/results - Get all submissions for assessment (instructor/admin)
// GET /assessments/:id/results - Get assessment results (for participants: own results, for instructors: all results)
export const getAssessmentResults = async (req, res) => {
  try {
    const { courseId, assessmentId } = req.params;
    const { page, limit } = getPaginationParams(req.query);
    const userId = req.user._id;

    const assessment = await Assessment.findById(assessmentId);
    if (!assessment) {
      return notFoundResponse(res, 'Assessment');
    }

    // Check if assessment belongs to the course
    if (assessment.courseId.toString() !== courseId) {
      return notFoundResponse(res, 'Assessment not found in this course');
    }

    let query = { assessmentId };
    let message = 'Assessment results retrieved successfully';

    // Check user role and permissions
    if (req.user.role === 'PARTICIPANT') {
      // Participants can only view their own results
      query.userId = userId;
      message = 'Your assessment results retrieved successfully';
    } else if (req.user.role === 'INSTRUCTOR' || ['SUPER_ADMIN', 'ADMIN'].includes(req.user.role)) {
      // Instructors can view all results for their assessments, admins can view all
      if (req.user.role === 'INSTRUCTOR' && assessment.ownerId.toString() !== userId.toString()) {
        return forbiddenResponse(res, 'Only assessment owner or admin can view all results');
      }
      // For instructors/admins, query remains { assessmentId } to get all submissions
    } else {
      return forbiddenResponse(res, 'Access denied. Required roles: ADMIN, INSTRUCTOR, PARTICIPANT');
    }

    // Get total count
    const total = await AssessmentSubmission.countDocuments(query);

    // Get submissions with pagination
    const submissions = await AssessmentSubmission.find(query)
      .populate('userId', 'name email')
      .populate('gradedBy', 'name email')
      .sort({ submitTime: -1 })
      .skip((page - 1) * limit)
      .limit(limit);

    const result = createPaginationResult(submissions, total, page, limit);
    return successResponse(res, result, message);
  } catch (error) {
    logger.error('Get assessment results error:', error);
    return errorResponse(res, error);
  }
};
