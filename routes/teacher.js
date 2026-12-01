// routes/teacher.js
// MODIFIED: Updated to query the 'Conversation' collection for student conversation history.

const express = require('express');
const router = express.Router();
const User = require('../models/user');
const Conversation = require('../models/conversation'); // NEW: Import Conversation model
const { isTeacher, isAuthenticated } = require('../middleware/auth');
const { generateLiveSummary, detectStruggle, detectTopic } = require('../utils/activitySummarizer');
const { classifySkill } = require('../utils/parentSkillPicture');
const { cleanupStaleSessions } = require('../services/sessionService');
const { computeRiskScore, getInterventionTier, generateRecommendation } = require('../utils/interventionAlerts');

const ScreenerSession = require('../models/screenerSession');
const EnrollmentCode = require('../models/enrollmentCode');
const { applyClassDetails, classLook } = require('../utils/classDetails');
const Skill = require('../models/skill');
const { resolveSkillDisplayNames } = require('../utils/skillDisplayNames');
const { summarizeLedger } = require('../utils/pipeline/boardLedger');
const { normalizedMasteryScore } = require('../utils/masteryScore');
const LearningCard = require('../models/learningCard');
const { callLLMStream } = require('../utils/openaiClient');
const { createRosterAnonymizationContext } = require('../utils/piiAnonymizer');
const { getStudentIdsForTeacher } = require('../services/userService');
const { logRecordAccess } = require('../middleware/ferpaAccessLog');
const { checkConsent } = require('../utils/consentManager');
const { requireActiveConsent } = require('../middleware/consentGate');

const { anyRole, userHasRole } = require('../utils/roleQuery');
const { buildActivityIndex, applyActivity, getEffectiveWeeklyMinutes, workedThisWeek } = require('../utils/studentActivity');
const { summarizeSkillMastery, struggleReason, isDemonstratedMastery, isPlacedOut } = require('../utils/skillSummary');
const { mergeSettings, diffSettings, getEffectiveAISettings } = require('../utils/effectiveAISettings');
const { courseBucket } = require('../utils/courseBuckets');
const { canonicalSkillId } = require('../utils/skillCanonicalizer');
const { decodedMasteryMap } = require('../utils/masteryGuard');
const { currentSchoolYear, isValidSchoolYear, classSchoolYear } = require('../utils/schoolYear');
// ?scope=current (default) | archived | all — the year switcher's three views.
function rosterScope(req) {
  return ['current', 'archived', 'all'].includes(req.query.scope) ? req.query.scope : 'current';
}

/**
 * Is this student on the teacher's roster — assigned directly OR through a
 * class code? The ACCESS check for every per-student route (CLAUDE.md §12:
 * scope 'all', so an archived student is still the teacher's to act on).
 * A bare `{ _id, teacherId }` lookup refused every class-code student: on
 * prod one teacher's whole roster (73 of 73) was "not assigned to you".
 */
async function teacherHasStudent(teacherId, studentId) {
  if (!studentId) return false;
  const ids = await getStudentIdsForTeacher(teacherId);
  return ids.map(String).includes(String(studentId));
}

// Fetches students assigned to the logged-in teacher (via teacherId OR enrollment codes)
router.get('/students', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;

    // Lightweight mode: skip skillMastery (can be huge) for faster initial roster load
    // Full data is fetched on-demand when the teacher needs insights or skill details
    const isLightweight = req.query.fields === 'roster';

    // skillMastery is always READ (the summary needs it) but only SENT in
    // full mode — roster mode ships the compact skillSummary instead, which
    // is all the cards, tiles and alerts need.
    const projection = 'firstName lastName username email gradeLevel mathCourse level xp lastLogin createdAt totalActiveTutoringMinutes weeklyActiveTutoringMinutes weeklyActiveSeconds lastWeeklyReset iepPlan currentStreak skillMastery';

    const studentIds = await getStudentIdsForTeacher(teacherId, { scope: rosterScope(req) });
    const students = await User.find(
      { _id: { $in: studentIds }, ...anyRole('student') },
      projection
    ).lean();
    // Real per-week minutes + last-active from conversations; the stored
    // weekly counter is stale for anyone who stopped showing up.
    const now = Date.now();
    applyActivity(students, await buildActivityIndex(students.map(s => s._id), { now }), now);
    // Canonical ids, so a legacy key and its unified twin are ONE skill in
    // the counts (utils/masteryGuard decodedMasteryMap) and names resolve.
    const decoded = new Map(students.map(s => [String(s._id), Object.fromEntries(decodedMasteryMap(s))]));
    const skillNames = await resolveSkillDisplayNames(
      students.flatMap(s => Object.keys(decoded.get(String(s._id)) || {}))
    );
    for (const s of students) {
      s.skillSummary = summarizeSkillMastery(decoded.get(String(s._id)), skillNames, now);
      if (isLightweight) delete s.skillMastery;
    }
    res.json(students);
  } catch (err) {
    console.error('Error fetching students for teacher dashboard:', err);
    res.status(500).json({ message: 'Server error fetching student data.' });
  }
});

// Fetches a specific student's IEP
router.get('/students/:studentId/iep', isTeacher, requireActiveConsent(), logRecordAccess('iep_plan', 'academic_support'), async (req, res) => {
  try {
    const { studentId } = req.params;
    const teacherId = req.user._id;

    // Check both direct assignment AND enrollment code assignment
    const authorizedStudentIds = await getStudentIdsForTeacher(teacherId);
    if (!authorizedStudentIds.includes(studentId)) {
      return res.status(404).json({ message: 'Student not found or not assigned to this teacher.' });
    }

    const student = await User.findOne({
      _id: studentId,
      ...anyRole('student')
    }, 'firstName lastName username iepPlan').lean();

    if (!student) {
      return res.status(404).json({ message: 'Student not found or not assigned to this teacher.' });
    }

    res.json(student.iepPlan);
  } catch (err) {
    console.error('Error fetching student IEP:', err);
    res.status(500).json({ message: 'Server error fetching IEP data.' });
  }
});

// Updates a specific student's IEP
router.put('/students/:studentId/iep', isTeacher, async (req, res) => {
  try {
    const { studentId } = req.params;
    const teacherId = req.user._id;
    const updatedIepPlan = req.body;

    // Check both direct assignment AND enrollment code assignment
    const authorizedStudentIds = await getStudentIdsForTeacher(teacherId);
    if (!authorizedStudentIds.includes(studentId)) {
      return res.status(403).json({ message: 'Student not found or not assigned to this teacher.' });
    }

    const result = await User.findOneAndUpdate(
      { _id: studentId, ...anyRole('student') },
      { $set: { iepPlan: updatedIepPlan } },
      { new: true, runValidators: true }
    );

    if (!result) {
      return res.status(404).json({ message: 'Student not found.' });
    }

    res.json({ message: 'IEP plan updated successfully!', iepPlan: result.iepPlan });
  } catch (err) {
    console.error('Error updating student IEP:', err);
    res.status(500).json({ message: 'Server error updating IEP data.' });
  }
});

// Fetches a student's IEP goal progress history (timeline data)
router.get('/students/:studentId/iep/goal-history', isTeacher, requireActiveConsent(), logRecordAccess('iep_plan', 'academic_support'), async (req, res) => {
  try {
    const { studentId } = req.params;
    const teacherId = req.user._id;

    // Check both direct assignment AND enrollment code assignment
    const authorizedStudentIds = await getStudentIdsForTeacher(teacherId);
    if (!authorizedStudentIds.includes(studentId)) {
      return res.status(404).json({ message: 'Student not found or not assigned to this teacher.' });
    }

    const student = await User.findOne({
      _id: studentId,
      ...anyRole('student')
    }, 'firstName lastName iepPlan').lean();

    if (!student) {
      return res.status(404).json({ message: 'Student not found or not assigned to this teacher.' });
    }

    const goals = (student.iepPlan?.goals || []).map(goal => ({
      _id: goal._id,
      description: goal.description,
      currentProgress: goal.currentProgress || 0,
      status: goal.status || 'active',
      targetDate: goal.targetDate,
      measurementMethod: goal.measurementMethod,
      // Filter history to only progress changes (not manual edits) and sort chronologically
      timeline: (goal.history || [])
        .filter(h => h.field === 'currentProgress')
        .sort((a, b) => new Date(a.date) - new Date(b.date))
        .map(h => ({
          date: h.date,
          from: h.from,
          to: h.to,
          change: (h.to || 0) - (h.from || 0)
        }))
    }));

    res.json({
      studentName: `${student.firstName} ${student.lastName}`,
      goals
    });
  } catch (err) {
    console.error('Error fetching IEP goal history:', err);
    res.status(500).json({ message: 'Server error fetching goal history.' });
  }
});

// Get a specific assigned student's conversation history (Teacher only)
router.get(
  '/students/:studentId/conversations',
  isTeacher,
  logRecordAccess('conversation_history', 'teaching_instruction'),
  async (req, res) => {
    const { studentId } = req.params;
    const teacherId = req.user._id;

    try {
      // Authorization must cover both direct teacherId assignment AND enrollment-code
      // assignment. The narrower User.findOne({teacherId}) check previously used here
      // denied legitimate access to code-enrolled students and diverged from the
      // convention used by /iep and other teacher routes.
      const authorizedStudentIds = await getStudentIdsForTeacher(teacherId);
      if (!authorizedStudentIds.includes(String(studentId))) {
        return res.status(403).json({ message: "You are not authorized to view this student's history." });
      }

      // Consent gate: block on revoked/expired. Pending-with-legacy is allowed
      // per existing convention across other teacher read paths.
      const student = await User.findById(studentId, 'privacyConsent hasParentalConsent').lean();
      const consent = checkConsent(student);
      if (!consent.hasConsent && consent.status !== 'pending') {
        return res.status(403).json({
          message: 'Consent required to view transcripts.',
          consentStatus: { status: consent.status, pathway: consent.pathway }
        });
      }

      const conversations = await Conversation.find({ userId: studentId })
        .sort({ startDate: -1 })
        .select('summary activeMinutes startDate conversationName topic topicEmoji conversationType lastActivity')
        .lean();

      res.json(conversations || []);
    } catch (err) {
      console.error('Error fetching student conversations for teacher:', err);
      res.status(500).json({ message: 'Server error fetching conversation data.' });
    }
  }
);

// Get the full transcript (messages + metadata) for a single conversation.
// Separate endpoint from the history list so the default student-profile view
// stays cheap; the viewer only pulls the heavy messages array on demand.
router.get(
  '/students/:studentId/conversations/:conversationId',
  isTeacher,
  logRecordAccess('conversation_transcript', 'teaching_instruction'),
  async (req, res) => {
    const { studentId, conversationId } = req.params;
    const teacherId = req.user._id;

    try {
      const authorizedStudentIds = await getStudentIdsForTeacher(teacherId);
      if (!authorizedStudentIds.includes(String(studentId))) {
        return res.status(403).json({ message: "You are not authorized to view this student's history." });
      }

      const student = await User.findById(
        studentId,
        'firstName lastName username privacyConsent hasParentalConsent'
      ).lean();
      if (!student) {
        return res.status(404).json({ message: 'Student not found.' });
      }

      const consent = checkConsent(student);
      if (!consent.hasConsent && consent.status !== 'pending') {
        return res.status(403).json({
          message: 'Consent required to view transcripts.',
          consentStatus: { status: consent.status, pathway: consent.pathway }
        });
      }

      const conversation = await Conversation.findOne({
        _id: conversationId,
        userId: studentId,
      })
        .select(
          'messages startDate lastActivity activeMinutes conversationName customName topic topicEmoji conversationType summary liveSummary sessionMood reasoningTrace'
        )
        .lean();

      if (!conversation) {
        return res.status(404).json({ message: 'Conversation not found.' });
      }

      res.json({
        student: {
          _id: student._id,
          firstName: student.firstName,
          lastName: student.lastName,
          username: student.username,
        },
        conversation: {
          ...conversation,
          // reasoningTrace is not in the schema yet; normalize to [] so the
          // viewer can bind safely. Pipeline will populate this per spec §6
          // once the permission architecture lands.
          reasoningTrace: Array.isArray(conversation.reasoningTrace) ? conversation.reasoningTrace : [],
        },
      });
    } catch (err) {
      console.error('Error fetching conversation transcript for teacher:', err);
      res.status(500).json({ message: 'Server error fetching conversation transcript.' });
    }
  }
);

// ============================================
// LIVE ACTIVITY FEED ENDPOINTS
// ============================================

// Get live activity feed - active sessions for assigned students
router.get('/live-feed', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;

    // Clean up stale sessions in background
    cleanupStaleSessions(30).catch(err => {
      console.error('Background cleanup failed:', err);
    });

    // Get all students assigned to this teacher (via teacherId or enrollment codes)
    const studentIds = await getStudentIdsForTeacher(teacherId, { scope: 'current' });
    const students = await User.find(
      { _id: { $in: studentIds }, ...anyRole('student') },
      '_id firstName lastName username'
    ).lean();

    const filteredStudentIds = students.map(s => s._id);

    // Get active conversations for these students
    const activeConversations = await Conversation.find({
      userId: { $in: filteredStudentIds },
      isActive: true,
      lastActivity: { $gte: new Date(Date.now() - 30 * 60 * 1000) } // Active within last 30 min
    }).sort({ lastActivity: -1 }).lean();

    // Enrich with student info and generate summaries if needed
    const activityFeed = await Promise.all(activeConversations.map(async (convo) => {
      const student = students.find(s => s._id.toString() === convo.userId.toString());
      const studentName = student ? `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.username : 'Unknown';

      // Generate live summary if not recently updated (every 5 minutes).
      // Use an atomic findOneAndUpdate with a staleness condition to prevent
      // concurrent requests from both generating summaries for the same conversation.
      const SUMMARY_INTERVAL_MS = 5 * 60 * 1000;
      const staleThreshold = new Date(Date.now() - SUMMARY_INTERVAL_MS);

      let liveSummary = convo.liveSummary;

      if (convo.messages.length > 0 &&
          (!convo.lastSummaryUpdate || new Date(convo.lastSummaryUpdate) < staleThreshold)) {
        // Atomically claim the update by setting lastSummaryUpdate NOW.
        // Only succeeds if it's still stale (prevents race between concurrent requests).
        const claimed = await Conversation.findOneAndUpdate(
          {
            _id: convo._id,
            $or: [
              { lastSummaryUpdate: null },
              { lastSummaryUpdate: { $lt: staleThreshold } }
            ]
          },
          { $set: { lastSummaryUpdate: new Date() } }
        );

        if (claimed) {
          // We won the race — generate the summary
          liveSummary = await generateLiveSummary(convo, studentName);
          // The problem counters are the grading pipeline's (persist.js), not
          // a text re-count: the old `...calculateProblemStats()` spread here
          // wrote {attempted, correct}, names the schema doesn't have, so
          // Mongoose dropped it — and had it landed, a heuristic would have
          // overwritten verified verdicts.
          await Conversation.findByIdAndUpdate(convo._id, {
            liveSummary,
            currentTopic: detectTopic(convo.messages),
          });
        }
        // If claimed is null, another request already started the update — skip
      }

      // Detect struggles: verified wrong answers first, the student's words second.
      const struggleInfo = detectStruggle(convo.messages.slice(-10));

      return {
        conversationId: convo._id,
        studentId: student._id,
        studentName,
        startTime: convo.startDate,
        lastActivity: convo.lastActivity,
        duration: convo.activeMinutes,
        liveSummary: liveSummary || `${studentName} is in an active session`,
        currentTopic: convo.currentTopic,
        // Every attempt, retries and skips included — the raw count.
        problemsAttempted: convo.problemsAttempted || 0,
        problemsCorrect: convo.problemsCorrect || 0,
        // Each problem once, scored on the first try — the honest accuracy
        // (persist.js). This is what the feed shows as a percentage.
        firstTryAttempted: convo.firstTryAttempted || 0,
        firstTryCorrect: convo.firstTryCorrect || 0,
        isStruggling: struggleInfo.isStruggling,
        strugglingWith: struggleInfo.strugglingWith,
        severity: struggleInfo.severity,
        alerts: convo.alerts || []
      };
    }));

    res.json(activityFeed);
  } catch (error) {
    console.error('Error fetching live feed:', error);
    res.status(500).json({ message: 'Error fetching live activity feed' });
  }
});

// Get all activity (including completed sessions) with filtering
router.get('/activity-feed', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;
    const { studentId, topic, alertType, startDate, endDate, activeOnly } = req.query;

    // Clean up stale sessions in background
    cleanupStaleSessions(30).catch(err => {
      console.error('Background cleanup failed:', err);
    });

    // Get all students assigned to this teacher (via teacherId or enrollment codes)
    const studentIds = await getStudentIdsForTeacher(teacherId, { scope: 'current' });
    const students = await User.find(
      { _id: { $in: studentIds }, ...anyRole('student') },
      '_id firstName lastName username'
    ).lean();

    const filteredStudentIds = students.map(s => s._id);

    // Build query
    const query = { userId: { $in: filteredStudentIds } };

    if (studentId) query.userId = studentId;
    if (activeOnly === 'true') query.isActive = true;
    if (topic) query.currentTopic = new RegExp(topic, 'i');
    if (startDate || endDate) {
      query.startDate = {};
      if (startDate) query.startDate.$gte = new Date(startDate);
      if (endDate) query.startDate.$lte = new Date(endDate);
    }

    const conversations = await Conversation.find(query)
      .sort({ lastActivity: -1 })
      .limit(100)
      .lean();

    // Filter by alert type if specified
    let filteredConversations = conversations;
    if (alertType) {
      filteredConversations = conversations.filter(c =>
        c.alerts && c.alerts.some(a => a.type === alertType)
      );
    }

    // Enrich with student info
    const activityFeed = filteredConversations.map(convo => {
      const student = students.find(s => s._id.toString() === convo.userId.toString());
      const studentName = student ? `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.username : 'Unknown';

      return {
        conversationId: convo._id,
        studentId: convo.userId,
        studentName,
        startTime: convo.startDate,
        lastActivity: convo.lastActivity,
        duration: convo.activeMinutes,
        isActive: convo.isActive,
        summary: convo.summary || convo.liveSummary,
        currentTopic: convo.currentTopic,
        problemsAttempted: convo.problemsAttempted || 0,
        problemsCorrect: convo.problemsCorrect || 0,
        strugglingWith: convo.strugglingWith,
        alerts: convo.alerts || []
      };
    });

    res.json(activityFeed);
  } catch (error) {
    console.error('Error fetching activity feed:', error);
    res.status(500).json({ message: 'Error fetching activity feed' });
  }
});

// Acknowledge an alert
router.post('/alerts/:conversationId/:alertIndex/acknowledge', isTeacher, async (req, res) => {
  try {
    const { conversationId, alertIndex } = req.params;
    const teacherId = req.user._id;

    const conversation = await Conversation.findById(conversationId);
    if (!conversation) {
      return res.status(404).json({ message: 'Conversation not found' });
    }

    // Verify teacher has access to this student — by roster (direct
    // assignment OR class code), the same check the feed itself uses.
    if (!(await teacherHasStudent(teacherId, conversation.userId))) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    // Acknowledge the alert
    if (conversation.alerts && conversation.alerts[alertIndex]) {
      conversation.alerts[alertIndex].acknowledged = true;
      await conversation.save();
    }

    res.json({ message: 'Alert acknowledged' });
  } catch (error) {
    console.error('Error acknowledging alert:', error);
    res.status(500).json({ message: 'Error acknowledging alert' });
  }
});

// ============================================
// ASSESSMENT MANAGEMENT
// ============================================

/**
 * Reset a student's placement assessment
 * POST /api/teacher/students/:studentId/reset-assessment
 *
 * Allows teacher to reset a student's screener so they can retake it
 * Use cases: After summer break, significant skill regression, incorrect placement
 */
router.post('/students/:studentId/reset-assessment', isTeacher, async (req, res) => {
  try {
    const { studentId } = req.params;
    const teacherId = req.user._id;
    const { reason } = req.body; // Optional reason for audit trail

    // Verify teacher has access to this student. Roster membership, not
    // `teacherId` alone: a class-code roster has no teacherId on the student
    // doc, and one prod teacher's 73 students were ALL unreachable here.
    const student = (await teacherHasStudent(teacherId, studentId))
      ? await User.findOne({ _id: studentId, ...anyRole('student') })
      : null;
    if (!student) {
      return res.status(403).json({ message: 'Not authorized. Student not assigned to you.' });
    }

    // Store previous assessment data for audit trail
    const previousAssessment = {
      completedDate: student.assessmentDate,
      placement: student.initialPlacement,
      resetDate: new Date(),
      resetBy: teacherId,
      reason: reason || 'Teacher requested reset'
    };

    // Add to assessment history if it doesn't exist
    if (!student.learningProfile.assessmentHistory) {
      student.learningProfile.assessmentHistory = [];
    }
    student.learningProfile.assessmentHistory.push(previousAssessment);

    // Reset assessment flags — BOTH homes of each dual field
    // (utils/gradeLevel.js): clearing only the top-level ones left
    // learningProfile.assessmentCompleted true, so growth checks and the
    // student progress card still treated the student as assessed.
    student.assessmentCompleted = false;
    student.assessmentDate = null;
    student.initialPlacement = null;
    if (student.learningProfile) {
      student.learningProfile.assessmentCompleted = false;
      student.learningProfile.assessmentDate = null;
      student.learningProfile.initialPlacement = null;
    }

    // Clear skill mastery (optional - may want to keep some data)
    // student.skillMastery = new Map();

    await student.save();

    console.log(`[Teacher] Assessment reset for student ${studentId} by teacher ${teacherId}`);

    res.json({
      success: true,
      message: `Assessment reset successfully for ${student.firstName} ${student.lastName}`,
      studentName: `${student.firstName} ${student.lastName}`,
      previousAssessment
    });

  } catch (error) {
    console.error('Error resetting student assessment:', error);
    res.status(500).json({ message: 'Error resetting assessment' });
  }
});

/**
 * Get detailed skill mastery report for a student
 * GET /api/teacher/students/:studentId/skill-report
 *
 * Returns comprehensive breakdown of:
 * - Placement screener results (theta, percentile)
 * - Skill mastery by category
 * - Badge progress
 * - Recent activity
 */
router.get('/students/:studentId/skill-report', isTeacher, requireActiveConsent(), logRecordAccess('skill_mastery', 'teaching_instruction'), async (req, res) => {
  try {
    const { studentId } = req.params;
    const teacherId = req.user._id;

    // Verify teacher has access to this student (roster: direct OR class code)
    const student = (await teacherHasStudent(teacherId, studentId))
      ? await User.findOne({ _id: studentId, ...anyRole('student') }).lean()
      : null;
    if (!student) {
      return res.status(403).json({ message: 'Not authorized. Student not assigned to you.' });
    }

    // Parse theta from initialPlacement if available
    let theta = null;
    let percentile = null;
    if (student.initialPlacement) {
      const match = student.initialPlacement.match(/Theta:\s*([-\d.]+)\s*\((\d+)th percentile\)/);
      if (match) {
        theta = parseFloat(match[1]);
        percentile = parseInt(match[2]);
      }
    }

    // Organize skill mastery by status
    const masteredSkills = [];
    const learningSkills = [];
    const readySkills = [];

    if (student.skillMastery) {
      for (const [skillId, data] of Object.entries(student.skillMastery)) {
        const skillData = {
          skillId,
          status: data.status,
          masteryScore: data.masteryScore,
          date: data.masteredDate || data.learningStarted,
          notes: data.notes
        };

        switch (data.status) {
          case 'mastered':
            masteredSkills.push(skillData);
            break;
          case 'learning':
            learningSkills.push(skillData);
            break;
          case 'ready':
            readySkills.push(skillData);
            break;
        }
      }
    }

    // Get badge progress
    const badgeProgress = {
      total: student.masteryProgress?.earnedBadges?.length || 0,
      activeBadge: student.masteryProgress?.activeBadge || null,
      earnedBadges: student.masteryProgress?.earnedBadges || []
    };

    // Get recent conversations for activity summary
    const recentConversations = await Conversation.find({ userId: studentId })
      .sort({ startDate: -1 })
      .limit(5)
      .select('startDate activeMinutes problemsAttempted problemsCorrect currentTopic')
      .lean();

    const activitySummary = {
      totalSessions: await Conversation.countDocuments({ userId: studentId }),
      recentSessions: recentConversations.map(c => ({
        date: c.startDate,
        duration: c.activeMinutes,
        problemsAttempted: c.problemsAttempted || 0,
        problemsCorrect: c.problemsCorrect || 0,
        accuracy: c.problemsAttempted > 0 ? Math.round((c.problemsCorrect / c.problemsAttempted) * 100) : 0,
        topic: c.currentTopic
      }))
    };

    res.json({
      student: {
        id: student._id,
        name: `${student.firstName} ${student.lastName}`,
        username: student.username,
        gradeLevel: student.gradeLevel
      },
      placement: {
        completed: student.learningProfile?.assessmentCompleted || false,
        date: student.learningProfile?.assessmentDate,
        theta,
        percentile,
        initialPlacement: student.learningProfile?.initialPlacement
      },
      skillMastery: {
        mastered: masteredSkills,
        learning: learningSkills,
        ready: readySkills,
        totalMastered: masteredSkills.length,
        totalLearning: learningSkills.length
      },
      badges: badgeProgress,
      activity: activitySummary
    });

  } catch (error) {
    console.error('Error fetching skill report:', error);
    res.status(500).json({ message: 'Error fetching skill report' });
  }
});

/**
 * Get student's growth check history
 * GET /api/teacher/students/:studentId/growth-history
 *
 * Returns all growth check results for a student
 * Useful for tracking progress over time
 */
router.get('/students/:studentId/growth-history', isTeacher, requireActiveConsent(), logRecordAccess('assessment_results', 'teaching_instruction'), async (req, res) => {
  try {
    const { studentId } = req.params;
    const teacherId = req.user._id;

    // Verify teacher has access to this student (roster: direct OR class code)
    const student = (await teacherHasStudent(teacherId, studentId))
      ? await User.findOne({ _id: studentId, ...anyRole('student') }).lean()
      : null;
    if (!student) {
      return res.status(403).json({ message: 'Not authorized. Student not assigned to you.' });
    }

    const growthHistory = student.learningProfile?.growthCheckHistory || [];
    const currentTheta = student.learningProfile?.currentTheta || 0;

    // Calculate growth trajectory
    let totalGrowth = 0;
    let checksCompleted = growthHistory.length;
    if (checksCompleted > 0) {
      const firstTheta = growthHistory[0].previousTheta || 0;
      const latestTheta = growthHistory[checksCompleted - 1].newTheta || currentTheta;
      totalGrowth = latestTheta - firstTheta;
    }

    res.json({
      student: {
        id: student._id,
        name: `${student.firstName} ${student.lastName}`,
        username: student.username
      },
      currentTheta,
      totalGrowth: Math.round(totalGrowth * 100) / 100,
      checksCompleted,
      history: growthHistory.map(check => ({
        date: check.date,
        previousTheta: check.previousTheta,
        newTheta: check.newTheta,
        thetaChange: check.thetaChange,
        growthStatus: check.growthStatus,
        accuracy: check.accuracy,
        questionsAnswered: check.questionsAnswered
      }))
    });

  } catch (error) {
    console.error('Error fetching growth history:', error);
    res.status(500).json({ message: 'Error fetching growth history' });
  }
});

// ============================================
// CLASS AI SETTINGS
// ============================================

/**
 * Get teacher's class AI settings
 * GET /api/teacher/class-ai-settings
 *
 * Returns the teacher's preferences for how the AI should tutor their students
 */
router.get('/class-ai-settings', isTeacher, async (req, res) => {
  try {
    const teacher = await User.findById(req.user._id).select('classAISettings').lean();

    if (!teacher) {
      return res.status(404).json({ message: 'Teacher not found' });
    }

    // Return settings with defaults if not set
    const defaultSettings = {
      calculatorAccess: 'skill-based',
      calculatorNote: '',
      scaffoldingLevel: 3,
      scaffoldingNote: '',
      vocabularyPreferences: {
        orderOfOperations: 'GEMS',
        customVocabulary: [],
        vocabularyNote: ''
      },
      solutionApproaches: {
        equationSolving: 'any',
        fractionOperations: 'any',
        wordProblems: 'any',
        customApproaches: ''
      },
      manipulatives: {
        allowed: true,
        preferred: [],
        note: ''
      },
      currentTeaching: {
        topic: '',
        approach: '',
        pacing: '',
        additionalContext: ''
      },
      responseStyle: {
        encouragementLevel: 'moderate',
        errorCorrectionStyle: 'socratic',
        showWorkRequirement: 'always'
      }
    };

    const teacherDefaults = teacher.classAISettings || defaultSettings;
    // ?classId= → that class's EFFECTIVE settings (defaults + its override),
    // plus which keys it overrides so the UI can show "class-specific".
    if (req.query.classId) {
      const cls = await ownedClass(req.user._id, req.query.classId);
      if (!cls) return res.status(404).json({ message: 'Class not found' });
      const override = cls.aiSettings || {};
      return res.json({
        success: true,
        classId: cls._id,
        className: cls.className,
        settings: mergeSettings(teacherDefaults, override),
        override,
        hasOverride: Object.keys(override).length > 0,
      });
    }

    res.json({
      success: true,
      settings: teacherDefaults
    });

  } catch (error) {
    console.error('Error fetching class AI settings:', error);
    res.status(500).json({ message: 'Error fetching class AI settings' });
  }
});

/**
 * Update teacher's class AI settings
 * PUT /api/teacher/class-ai-settings
 *
 * Saves the teacher's preferences for how the AI should tutor their students
 */
router.put('/class-ai-settings', isTeacher, async (req, res) => {
  try {
    const settings = req.body;

    // ?classId= → store ONLY what differs from the teacher's defaults, so a
    // later change to the defaults still reaches every key this class kept.
    if (req.query.classId) {
      const cls = await ownedClass(req.user._id, req.query.classId);
      if (!cls) return res.status(404).json({ message: 'Class not found' });
      const teacher = await User.findById(req.user._id).select('classAISettings').lean();
      const override = diffSettings((teacher && teacher.classAISettings) || {}, settings || {}) || {};
      await EnrollmentCode.updateOne({ _id: cls._id }, Object.keys(override).length ? { $set: { aiSettings: override } } : { $unset: { aiSettings: 1 } });
      return res.json({ success: true, message: `Saved for ${cls.className}`, override, hasOverride: Object.keys(override).length > 0 });
    }

    // Add timestamp
    settings.lastUpdated = new Date();

    const result = await User.findByIdAndUpdate(
      req.user._id,
      { $set: { classAISettings: settings } },
      { new: true, runValidators: true }
    );

    if (!result) {
      return res.status(404).json({ message: 'Teacher not found' });
    }

    console.log(`[Teacher] Class AI settings updated by ${req.user._id}`);

    res.json({
      success: true,
      message: 'Class AI settings saved successfully',
      settings: result.classAISettings
    });

  } catch (error) {
    console.error('Error saving class AI settings:', error);
    res.status(500).json({ message: 'Error saving class AI settings' });
  }
});

/** DELETE /api/teacher/class-ai-settings/class/:classId — back to my defaults. */
router.delete('/class-ai-settings/class/:classId', isTeacher, async (req, res) => {
  try {
    const cls = await ownedClass(req.user._id, req.params.classId);
    if (!cls) return res.status(404).json({ message: 'Class not found' });
    await EnrollmentCode.updateOne({ _id: cls._id }, { $unset: { aiSettings: 1 } });
    res.json({ success: true, message: `${cls.className} now uses your default settings` });
  } catch (error) {
    console.error('Error resetting class AI settings:', error);
    res.status(500).json({ message: 'Error resetting class AI settings' });
  }
});

async function ownedClass(teacherId, classId) {
  if (!classId || !require('mongoose').Types.ObjectId.isValid(String(classId))) return null;
  return EnrollmentCode.findOne({ _id: classId, teacherId }, 'className aiSettings').lean();
}

/**
 * Get class AI settings for a student's teacher (used by AI during tutoring)
 * GET /api/teacher/class-ai-settings/for-student/:studentId
 *
 * Used internally when starting a tutoring session to fetch teacher preferences
 * SECURITY: Requires authentication to prevent enumeration of teacher-student relationships
 */
router.get('/class-ai-settings/for-student/:studentId', isAuthenticated, async (req, res) => {
  try {
    const { studentId } = req.params;
    const requesterId = req.user._id.toString();

    // Security: only allow the student themselves, their teacher, or an admin.
    // userHasRole() is the canonical roles-held check (CLAUDE.md §12); the
    // hand-rolled `role === x || roles.includes(x)` it replaces also accepted a
    // stale `role` that roles[] no longer backs.
    const isSelf = requesterId === studentId;
    const isAdminUser = userHasRole(req.user, 'admin');
    if (!isSelf && !isAdminUser) {
      // Check if requester is the student's teacher
      const isTeacherUser = userHasRole(req.user, 'teacher');
      if (!isTeacherUser) {
        return res.status(403).json({ message: 'Not authorized to view these settings.' });
      }
    }

    // Get student's teacher
    const student = await User.findById(studentId).select('teacherId').lean();
    if (!student || !student.teacherId) {
      return res.json({ success: true, settings: null, message: 'Student has no assigned teacher' });
    }

    // The same settings the tutor uses: primary teacher + class override.
    const eff = await getEffectiveAISettings({ _id: student._id, teacherId: student.teacherId });
    if (!eff.teacherId) {
      return res.json({ success: true, settings: null, message: 'Teacher not found' });
    }

    res.json({
      success: true,
      teacherName: eff.teacherName,
      settings: eff.settings || null
    });

  } catch (error) {
    console.error('Error fetching class AI settings for student:', error);
    res.status(500).json({ message: 'Error fetching class AI settings' });
  }
});

// STUDENT ACCESS: Get calculator access setting for current student
router.get('/my-calculator-access', isAuthenticated, async (req, res) => {
  try {
    // Roles HELD, not the active dashboard. This is the second of the three
    // calculator-access endpoints (the other two are /api/calculator/access in
    // config/routes.js, fixed in #1540, and /api/student/my-calculator-access,
    // which was already correct behind isStudent). A student who also holds
    // parent read as a non-student here and was handed unrestricted access,
    // silently escaping their teacher's classAISettings (CLAUDE.md §12).
    // Genuine non-students still fall through: they have no teacherId, so the
    // next check returns 'always' for them anyway.
    if (!userHasRole(req.user, 'student')) {
      return res.json({
        success: true,
        calculatorAccess: 'always', // Teachers/parents always have access
        message: 'Non-student users have full calculator access'
      });
    }

    // Same teacher + class override as the tutor (utils/effectiveAISettings).
    res.json(await require('../utils/effectiveAISettings').calculatorAccessFor(req.user));
  } catch (error) {
    console.error('Error fetching calculator access:', error);
    res.status(500).json({
      success: false,
      calculatorAccess: 'skill-based', // Default on error
      message: 'Error fetching settings'
    });
  }
});

// =====================================================
// LEARNING CURVE: View student's skill progression over time
// =====================================================
router.get('/students/:studentId/learning-curve', isTeacher, requireActiveConsent(), logRecordAccess('progress_data', 'teaching_instruction'), async (req, res) => {
  try {
    const { studentId } = req.params;
    const teacherId = req.user._id;
    // Roster membership (direct OR class code), not teacherId alone.
    const student = (await teacherHasStudent(teacherId, studentId))
      ? await User.findOne({ _id: studentId, ...anyRole('student') }).lean()
      : null;
    if (!student) return res.status(403).json({ message: 'Not authorized.' });

    const skillsOverview = [];
    const skillNames = await resolveSkillDisplayNames(Object.keys(student.skillMastery || {}));
    for (const [skillId, skillData] of Object.entries(student.skillMastery || {})) {
      const practiceHistory = skillData.practiceHistory || [];
      const practiceCount = practiceHistory.length;
      if (practiceCount === 0) continue;

      const firstTheta = practiceHistory[0]?.theta || 0;
      const currentTheta = skillData.theta || 0;

      skillsOverview.push({
        skillId,
        displayName: skillNames[skillId],
        currentTheta,
        growth: currentTheta - firstTheta,
        practiceCount,
        masteryScore: skillData.masteryScore || 0,
        pillars: skillData.pillars || null,
        status: skillData.status || 'learning',
        lastPracticed: skillData.lastPracticed,
        curveData: practiceHistory.map(e => ({
          timestamp: e.timestamp,
          theta: e.theta || 0,
          standardError: e.standardError || 1.0,
          correct: e.correct,
          problemDifficulty: e.difficulty || 0
        }))
      });
    }

    skillsOverview.sort((a, b) => {
      const dateA = a.lastPracticed ? new Date(a.lastPracticed) : new Date(0);
      const dateB = b.lastPracticed ? new Date(b.lastPracticed) : new Date(0);
      return dateB - dateA;
    });

    res.json({
      success: true,
      student: { id: student._id, name: `${student.firstName} ${student.lastName}` },
      skills: skillsOverview,
      totalSkillsPracticed: skillsOverview.length
    });
  } catch (error) {
    console.error('Error fetching student learning curve:', error);
    res.status(500).json({ message: 'Error fetching learning curve data' });
  }
});

// CELERATION: Shelved — no real data to track (uncomment to re-enable)
// router.get('/students/:studentId/celeration', ...);

// =====================================================
// PLACEMENT RESULTS: View student's screener/placement details
// =====================================================
router.get('/students/:studentId/placement-results', isTeacher, requireActiveConsent(), logRecordAccess('assessment_results', 'teaching_instruction'), async (req, res) => {
  try {
    const { studentId } = req.params;
    const teacherId = req.user._id;
    // Roster membership (direct OR class code), not teacherId alone.
    const student = (await teacherHasStudent(teacherId, studentId))
      ? await User.findOne({ _id: studentId, ...anyRole('student') }).lean()
      : null;
    if (!student) return res.status(403).json({ message: 'Not authorized.' });

    // Parse theta from initialPlacement
    let theta = null, percentile = null;
    if (student.initialPlacement) {
      const match = student.initialPlacement.match(/Theta:\s*([-\d.]+)\s*\((\d+)th percentile\)/);
      if (match) { theta = parseFloat(match[1]); percentile = parseInt(match[2]); }
    }

    // Get screener sessions for this student
    const screenerSessions = await ScreenerSession.find({ userId: studentId })
      .sort({ startTime: -1 })
      .limit(5)
      .lean();

    const sessions = screenerSessions.map(s => ({
      id: s._id,
      type: s.mode || 'starting-point',
      startTime: s.startTime,
      endTime: s.endTime,
      duration: s.endTime && s.startTime ? s.endTime - s.startTime : null,
      questionsAnswered: s.questionCount || 0,
      finalTheta: s.theta,
      standardError: s.standardError,
      completed: !!s.endTime
    }));

    // Growth check history
    const growthHistory = student.learningProfile?.growthCheckHistory || [];

    res.json({
      success: true,
      student: { id: student._id, name: `${student.firstName} ${student.lastName}`, gradeLevel: student.gradeLevel, mathCourse: student.mathCourse },
      initialPlacement: {
        completed: student.learningProfile?.assessmentCompleted || false,
        date: student.learningProfile?.assessmentDate,
        theta,
        percentile,
        raw: student.initialPlacement
      },
      screenerSessions: sessions,
      growthHistory: growthHistory.map(g => ({
        date: g.date,
        theta: g.theta,
        previousTheta: g.previousTheta,
        growth: g.thetaChange,
        status: g.growthStatus,
        questionsAnswered: g.questionsAnswered
      }))
    });
  } catch (error) {
    console.error('Error fetching placement results:', error);
    res.status(500).json({ message: 'Error fetching placement results' });
  }
});

// ==============================
// CLASS MANAGEMENT
// ==============================

// GET /api/teacher/classes — list all classes (enrollment codes) owned by this teacher
router.get('/classes', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;

    const codes = await EnrollmentCode.find({ teacherId })
      .select('code className description gradeLevel mathCourse schoolYear period color image.updatedAt isActive archivedAt expiresAt maxUses useCount enrolledStudents createdAt')
      .sort({ createdAt: -1 })
      .lean();

    // For each class, compute enrolled count and active student count.
    // "Active" is the roster's definition — did WORK this week
    // (utils/studentActivity.js) — not "logged in", which counted a student
    // who opened the tutor and left.
    const studentIds = codes.flatMap(c => c.enrolledStudents.map(e => e.studentId)).filter(Boolean);
    const students = studentIds.length > 0
      ? await User.find({ _id: { $in: studentIds } })
          .select('_id lastLogin')
          .lean()
      : [];
    const activityNow = Date.now();
    applyActivity(students, await buildActivityIndex(students.map(s => s._id), { now: activityNow }), activityNow);
    const workedMap = {};
    for (const s of students) {
      workedMap[s._id.toString()] = workedThisWeek(s);
    }

    const classes = codes.map(c => ({
      _id: c._id,
      code: c.code,
      className: c.className,
      description: c.description,
      gradeLevel: c.gradeLevel,
      mathCourse: c.mathCourse,
      schoolYear: classSchoolYear(c),
      period: c.period || null,
      ...classLook(c),
      isActive: c.isActive,
      archivedAt: c.archivedAt || null,
      expiresAt: c.expiresAt,
      maxUses: c.maxUses,
      createdAt: c.createdAt,
      studentIds: c.enrolledStudents.map(e => e.studentId?.toString()).filter(Boolean),
      studentCount: c.enrolledStudents.length,
      activeCount: c.enrolledStudents.filter(e => workedMap[e.studentId?.toString()] === true).length
    }));

    res.json({ success: true, classes });
  } catch (err) {
    console.error('Error fetching teacher classes:', err);
    res.status(500).json({ message: 'Server error fetching classes.' });
  }
});

// GET /api/teacher/classes/:codeId/students — list students in a specific class
router.get('/classes/:codeId/students', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;
    const { codeId } = req.params;

    const code = await EnrollmentCode.findOne({ _id: codeId, teacherId }).lean();
    if (!code) {
      return res.status(404).json({ message: 'Class not found or not owned by you.' });
    }

    const studentIds = code.enrolledStudents.map(e => e.studentId);
    const students = await User.find({ _id: { $in: studentIds } })
      .select('firstName lastName username gradeLevel mathCourse level xp lastLogin totalActiveTutoringMinutes weeklyActiveTutoringMinutes weeklyActiveSeconds lastWeeklyReset currentStreak')
      .lean();
    const activityNow = Date.now();
    applyActivity(students, await buildActivityIndex(studentIds, { now: activityNow }), activityNow);

    // Merge enrollment info
    const enrollMap = {};
    for (const e of code.enrolledStudents) {
      enrollMap[e.studentId?.toString()] = {
        enrolledAt: e.enrolledAt,
        enrollmentMethod: e.enrollmentMethod
      };
    }

    const enriched = students.map(s => ({
      ...s,
      enrolledAt: enrollMap[s._id.toString()]?.enrolledAt,
      enrollmentMethod: enrollMap[s._id.toString()]?.enrollmentMethod
    }));

    res.json({
      success: true,
      class: {
        _id: code._id,
        code: code.code,
        className: code.className,
        gradeLevel: code.gradeLevel,
        mathCourse: code.mathCourse
      },
      students: enriched
    });
  } catch (err) {
    console.error('Error fetching class students:', err);
    res.status(500).json({ message: 'Server error fetching class students.' });
  }
});

// POST /api/teacher/classes — create a new class (enrollment code)
router.post('/classes', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;
    const { className, gradeLevel, mathCourse, period } = req.body;
    // Every new class belongs to a school year (default: this one).
    const schoolYear = isValidSchoolYear(req.body.schoolYear) ? req.body.schoolYear : currentSchoolYear();

    if (!className || !className.trim()) {
      return res.status(400).json({ message: 'Class name is required.' });
    }

    if (className.trim().length > 100) {
      return res.status(400).json({ message: 'Class name must be 100 characters or less.' });
    }

    // Generate a unique enrollment code
    const prefix = className.trim().substring(0, 4).replace(/[^A-Z0-9]/gi, '').toUpperCase() || 'CLS';
    const code = await EnrollmentCode.generateUniqueCode(prefix);

    const enrollmentCode = new EnrollmentCode({
      code,
      teacherId,
      className: className.trim(),
      gradeLevel: gradeLevel?.trim() || undefined,
      mathCourse: mathCourse?.trim() || undefined,
      schoolYear,
      period: typeof period === 'string' && period.trim() ? period.trim().slice(0, 20) : undefined,
      isActive: true,
      createdBy: teacherId
    });

    await enrollmentCode.save();

    res.json({
      success: true,
      class: {
        _id: enrollmentCode._id,
        code: enrollmentCode.code,
        className: enrollmentCode.className,
        gradeLevel: enrollmentCode.gradeLevel,
        mathCourse: enrollmentCode.mathCourse,
        schoolYear: enrollmentCode.schoolYear,
        period: enrollmentCode.period || null,
        isActive: true,
        studentIds: [],
        studentCount: 0,
        activeCount: 0
      }
    });
  } catch (err) {
    console.error('Error creating class:', err);
    res.status(500).json({ message: 'Server error creating class.' });
  }
});

// PATCH /api/teacher/classes/:codeId — archive or restore a class ({ archived: true|false }), or
// rename it. Archiving closes the join code and takes the class off every live surface; nothing is
// deleted — the students keep their enrollment and history, and "Restore" brings it all back.
router.patch('/classes/:codeId', isTeacher, async (req, res) => {
  try {
    const cls = await EnrollmentCode.findOne({ _id: req.params.codeId, teacherId: req.user._id });
    if (!cls) return res.status(404).json({ message: 'Class not found.' });
    const { archived } = req.body || {};
    if (typeof archived === 'boolean') {
      cls.isActive = !archived;
      cls.archivedAt = archived ? new Date() : null;
    }
    applyClassDetails(cls, req.body || {});
    await cls.save();
    res.json({
      success: true,
      class: {
        _id: cls._id, code: cls.code, className: cls.className, period: cls.period || null,
        description: cls.description || null, gradeLevel: cls.gradeLevel || null, mathCourse: cls.mathCourse || null,
        ...classLook(cls),
        isActive: cls.isActive, archivedAt: cls.archivedAt || null, studentCount: cls.enrolledStudents.length,
      },
    });
  } catch (err) {
    console.error('Error updating class:', err);
    res.status(500).json({ message: 'Server error updating class.' });
  }
});

// DELETE /api/teacher/classes/:codeId — delete an EMPTY class. A class with students is never
// deleted from here: its enrollments are the students' record of where they were, so the answer
// is 409 "archive it instead" (and the dashboard only offers Delete on an empty class).
router.delete('/classes/:codeId', isTeacher, async (req, res) => {
  try {
    const cls = await EnrollmentCode.findOne({ _id: req.params.codeId, teacherId: req.user._id });
    if (!cls) return res.status(404).json({ message: 'Class not found.' });
    const n = cls.enrolledStudents.length;
    if (n > 0) {
      return res.status(409).json({
        message: `This class has ${n} student${n === 1 ? '' : 's'}. Archive it instead — the join code closes and the class leaves your lists, and the students keep their history.`,
        students: n,
      });
    }
    await cls.deleteOne();
    res.json({ success: true });
  } catch (err) {
    console.error('Error deleting class:', err);
    res.status(500).json({ message: 'Server error deleting class.' });
  }
});

// PUT /api/teacher/classes/:codeId/assign-student — add a student to a class
router.put('/classes/:codeId/assign-student', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;
    const { codeId } = req.params;
    const { studentId } = req.body;

    if (!studentId) {
      return res.status(400).json({ message: 'studentId is required.' });
    }

    // Verify the class belongs to this teacher
    const enrollmentCode = await EnrollmentCode.findOne({ _id: codeId, teacherId });
    if (!enrollmentCode) {
      return res.status(404).json({ message: 'Class not found or not owned by you.' });
    }

    // Verify the student belongs to this teacher (roster: direct OR class code)
    const student = (await teacherHasStudent(teacherId, studentId))
      ? await User.findOne({ _id: studentId, ...anyRole('student') })
      : null;
    if (!student) {
      return res.status(404).json({ message: 'Student not found or not assigned to you.' });
    }

    // Remove student from any other class owned by this teacher (one class at a time)
    await EnrollmentCode.updateMany(
      { teacherId, 'enrolledStudents.studentId': studentId },
      { $pull: { enrolledStudents: { studentId } } }
    );

    // Add student to the target class (idempotent — already pulled above)
    enrollmentCode.enrolledStudents.push({
      studentId,
      enrolledAt: new Date(),
      enrollmentMethod: 'admin-added'
    });
    await enrollmentCode.save();

    res.json({ success: true });
  } catch (err) {
    console.error('Error assigning student to class:', err);
    res.status(500).json({ message: 'Server error assigning student.' });
  }
});

// PUT /api/teacher/classes/:codeId/unassign-student — remove a student from a class
router.put('/classes/:codeId/unassign-student', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;
    const { codeId } = req.params;
    const { studentId } = req.body;

    if (!studentId) {
      return res.status(400).json({ message: 'studentId is required.' });
    }

    // Verify the class belongs to this teacher
    const enrollmentCode = await EnrollmentCode.findOne({ _id: codeId, teacherId });
    if (!enrollmentCode) {
      return res.status(404).json({ message: 'Class not found or not owned by you.' });
    }

    // Remove student from the class
    enrollmentCode.enrolledStudents = enrollmentCode.enrolledStudents.filter(
      e => e.studentId?.toString() !== studentId
    );
    await enrollmentCode.save();

    res.json({ success: true });
  } catch (err) {
    console.error('Error unassigning student from class:', err);
    res.status(500).json({ message: 'Server error unassigning student.' });
  }
});

// ============================================
// COURSE PROGRESS - Per-course skill mastery across all students
// GET /api/teacher/course-progress
// ============================================
router.get('/course-progress', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;

    // Get all students with their skill mastery
    // Same roster as every other panel (direct links AND class codes), current year.
    const rosterIds = await getStudentIdsForTeacher(teacherId, { scope: 'current' });
    const students = await User.find(
      { _id: { $in: rosterIds }, ...anyRole('student') },
      'firstName lastName username skillMastery mathCourse gradeLevel'
    ).lean();

    if (students.length === 0) {
      return res.json({ courses: [], studentCount: 0 });
    }

    // Catalog skills grouped into canonical courses (utils/courseBuckets.js):
    // the catalog carries 49 overlapping labels, which showed a high-school
    // roster 31 "courses". Ids canonicalized so legacy- and unified-keyed
    // mastery both land (see utils/masteryGuard decodedMasteryMap).
    const catalog = await Skill.find({ course: { $exists: true, $ne: null }, isActive: true }, 'skillId course').lean();
    const courseMap = {};
    for (const sk of catalog) {
      const bucket = courseBucket(sk.course);
      if (!bucket) continue;
      const c = courseMap[bucket.key] || (courseMap[bucket.key] = { course: bucket.label, key: bucket.key, order: bucket.order, skillIdSet: new Set() });
      c.skillIdSet.add(canonicalSkillId(sk.skillId));
    }
    for (const c of Object.values(courseMap)) c.totalSkills = c.skillIdSet.size;

    const courseProgress = {};
    for (const [key, c] of Object.entries(courseMap)) {
      courseProgress[key] = { course: c.course, key, order: c.order, totalSkills: c.totalSkills, students: [], totalMastered: 0, totalLearning: 0, enrolledCount: 0 };
    }

    // Mastery only counts when it was DEMONSTRATED. Prerequisite inference
    // marks whole grade bands "mastered" for a student who never touched them,
    // which is how a 10th grader appeared in eight elementary "courses" — and
    // placement did the same thing one rule over (utils/skillSummary.js:
    // one split, mastered vs placedOut, shared with the roster and the aide).
    students.forEach(student => {
      const mastery = decodedMasteryMap(student);
      const name = `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.username;
      const ownBucket = courseBucket(student.mathCourse);

      for (const [key, courseData] of Object.entries(courseMap)) {
        let mastered = 0;
        let placedOut = 0;
        let learning = 0;
        for (const [skillId, skillData] of mastery) {
          if (!skillData || !courseData.skillIdSet.has(skillId)) continue;
          if (skillData.status === 'mastered') {
            if (isDemonstratedMastery(skillData)) mastered++;
            else placedOut++;
          } else if (['learning', 'practicing', 're-fragile', 'needs-review'].includes(skillData.status)) {
            learning++;
          }
        }
        const isEnrolled = !!ownBucket && ownBucket.key === key;
        if (mastered > 0 || learning > 0 || isEnrolled) {
          const pct = courseData.totalSkills ? Math.round((mastered / courseData.totalSkills) * 100) : 0;
          courseProgress[key].students.push({ studentId: student._id, name, mastered, placedOut, learning, progressPct: pct });
          courseProgress[key].totalMastered += mastered;
          courseProgress[key].totalLearning += learning;
          if (isEnrolled) courseProgress[key].enrolledCount++;
        }
      }
    });

    // Convert to array, sort by enrolled student count descending
    const courses = Object.values(courseProgress)
      .filter(c => c.students.length > 0)
      .map(c => {
        const avgProgress = c.students.length > 0
          ? Math.round(c.students.reduce((s, st) => s + st.progressPct, 0) / c.students.length)
          : 0;
        return {
          course: c.course,
          key: c.key,
          order: c.order,
          totalSkills: c.totalSkills,
          enrolledCount: c.enrolledCount,
          activeStudents: c.students.length,
          avgProgress,
          totalMastered: c.totalMastered,
          totalLearning: c.totalLearning,
          students: c.students.sort((a, b) => b.progressPct - a.progressPct).slice(0, 20)
        };
      })
      // Students' own courses first, then where the activity is.
      .sort((a, b) => b.enrolledCount - a.enrolledCount || b.activeStudents - a.activeStudents || a.order - b.order);

    res.json({
      courses,
      studentCount: students.length
    });

  } catch (err) {
    console.error('Error fetching course progress:', err);
    res.status(500).json({ message: 'Server error fetching course progress.' });
  }
});

// ============================================
// CLASS SKILL GAPS - Aggregated view of skill mastery across all students
// GET /api/teacher/class-skill-gaps
// ============================================
router.get('/class-skill-gaps', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;

    // Get all students with their skill mastery data
    // Same roster as every other panel (direct links AND class codes), current year.
    const rosterIds = await getStudentIdsForTeacher(teacherId, { scope: 'current' });
    const students = await User.find(
      { _id: { $in: rosterIds }, ...anyRole('student') },
      'firstName lastName username skillMastery gradeLevel mathCourse'
    ).lean();

    if (students.length === 0) {
      return res.json({ gaps: [], studentCount: 0 });
    }

    // Aggregate skill data across all students
    const skillAggregation = {};

    const nowMs = Date.now();
    students.forEach(student => {
      // Canonical ids, so a legacy key and its unified twin are one skill.
      const mastery = decodedMasteryMap(student);
      for (const [skillId, data] of mastery) {
        if (!data) continue;
        // Inferred or placed-out mastery is not something the class DID —
        // counting it made every prerequisite of a placed student a "gap"
        // row of its own, and a placed skill read as "mastered, attempted".
        if (isPlacedOut(data)) continue;
        if (!skillAggregation[skillId]) {
          skillAggregation[skillId] = {
            skillId,
            mastered: 0,
            learning: 0,
            struggling: 0,
            notStarted: 0,
            attempted: 0,
            totalStudents: 0,
            avgMasteryScore: 0,
            totalMasteryScore: 0,
            scoreCount: 0,
            strugglingStudents: []
          };
        }
        const agg = skillAggregation[skillId];
        agg.totalStudents++;

        if (data.status === 'mastered') {
          agg.mastered++;
          agg.attempted++;
        } else if (data.status === 'learning' || data.status === 'practicing' || data.status === 're-fragile' || data.status === 'needs-review') {
          agg.learning++;
          agg.attempted++;
        } else if (data.status === 'ready' || data.status === 'locked') {
          agg.notStarted++;
        }

        // Struggling = the one evidence-based, recent rule (utils/skillSummary.js),
        // the same one Today's "Needs you" and the roster use.
        const reason = struggleReason(data, nowMs);
        if (reason) {
          agg.struggling++;
          const name = `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.username;
          agg.strugglingStudents.push({ name, areas: (data.strugglingAreas || []).filter(Boolean), reason: reason.kind });
        }

        if (typeof data.masteryScore === 'number') {
          agg.totalMasteryScore += normalizedMasteryScore(data.masteryScore);
          agg.scoreCount++;
        }
      }
    });

    // Calculate averages and sort by "most students struggling / not mastered"
    const skillIds = Object.keys(skillAggregation);

    // Fetch skill details from Skills collection
    const skillDetails = await Skill.find(
      { skillId: { $in: skillIds } },
      'skillId displayName category course teachingGuidance difficultyLevel standardsAlignment'
    ).lean();

    const skillMap = {};
    skillDetails.forEach(s => { skillMap[s.skillId] = s; });
    const gapNames = await resolveSkillDisplayNames(skillIds);

    const gaps = Object.values(skillAggregation)
      .filter(agg => agg.attempted > 0) // Only include skills that students have actually attempted
      .map(agg => {
      const detail = skillMap[agg.skillId] || {};
      agg.avgMasteryScore = agg.scoreCount > 0
        ? Math.round(agg.totalMasteryScore / agg.scoreCount)
        : 0;

      return {
        skillId: agg.skillId,
        displayName: gapNames[agg.skillId] || detail.displayName || agg.skillId,
        category: detail.category || 'unknown',
        course: detail.course || null,
        difficultyLevel: detail.difficultyLevel || null,
        standards: detail.standardsAlignment || [],
        teachingGuidance: detail.teachingGuidance || null,
        mastered: agg.mastered,
        learning: agg.learning,
        struggling: agg.struggling,
        notStarted: agg.notStarted,
        totalStudents: agg.attempted,
        avgMasteryScore: agg.avgMasteryScore,
        notMasteredCount: agg.attempted - agg.mastered,
        strugglingStudents: agg.strugglingStudents.slice(0, 5)
      };
    });

    // A class gap is something SEVERAL students share: most stuck first, then
    // most still learning, and one-student skills last (they are individual
    // to-dos, already on Today, not class-wide gaps).
    gaps.sort((a, b) =>
      ((b.totalStudents > 1) - (a.totalStudents > 1)) ||
      (b.struggling - a.struggling) ||
      (b.notMasteredCount - a.notMasteredCount) ||
      (b.totalStudents - a.totalStudents));

    res.json({
      gaps: gaps.slice(0, 50), // Top 50 skill gaps
      studentCount: students.length,
      totalSkillsTracked: gaps.length
    });

  } catch (err) {
    console.error('Error fetching class skill gaps:', err);
    res.status(500).json({ message: 'Server error fetching skill gaps.' });
  }
});

// ============================================
// AI TEACHING AIDE - Conversational thought partner for teachers
// A coaching partner trained in math pedagogy with deep knowledge
// of individual students and class-level insights.
// ============================================

/**
 * Build a rich class snapshot for the Teaching Aide.
 * Returns student-level profiles, class health metrics, and actionable insights.
 */
// Coarse band for an IEP goal's progress. The lesson planner needs to know a
// goal is early or nearly met; it does not need the exact percentage, which
// is an education-record value we would rather not send to a provider.
function goalProgressBand(pct) {
  const n = Number(pct);
  if (!Number.isFinite(n)) return 'in progress';
  if (n >= 100) return 'met';
  if (n >= 75) return 'nearly met';
  if (n >= 50) return 'progressing';
  if (n >= 25) return 'developing';
  return 'just started';
}

/**
 * Builds the class picture the teacher tools work from.
 *
 * `forModel: true` renders the text blocks for an AI prompt: each student is
 * labelled "[Student N]" instead of by name, and IEP goals are reduced to a
 * count plus progress bands rather than the goal text and exact percentage.
 * The returned `roster` maps each label back to the real name so the route
 * can rehydrate the reply. The `students` array always carries real names —
 * it feeds the teacher's own dashboard, which never leaves the app.
 */
async function buildClassSnapshot(teacherId, { forModel = false } = {}) {
  const studentIds = await getStudentIdsForTeacher(teacherId, { scope: 'current' });
  const students = await User.find(
    { _id: { $in: studentIds }, ...anyRole('student') },
    'firstName lastName gradeLevel mathCourse iepPlan skillMastery learningProfile lastLogin totalActiveTutoringMinutes weeklyActiveTutoringMinutes weeklyActiveSeconds lastWeeklyReset currentStreak level xp'
  ).lean();
  const activityNow = Date.now();
  applyActivity(students, await buildActivityIndex(students.map(s => s._id), { now: activityNow }), activityNow);

  if (students.length === 0) return { students: [], roster: [], summary: 'No students enrolled yet.', studentProfiles: '', classHealth: '', needsAttention: [], topPerformers: [], risingStars: [] };


  // Names come from the Skill catalog by canonical id, resolved once for all
  // students up front (the .map below is synchronous), never from the raw key.
  const allSkillNames = await resolveSkillDisplayNames(
    students.flatMap(s => (s.skillMastery ? Object.keys(s.skillMastery) : []))
  );

  // Build individual student profiles
  const profiles = students.map((s, index) => {
    const firstName = `${s.firstName || ''}`.trim();
    const placeholder = `[Student ${index + 1}]`;
    const name = forModel ? placeholder : (firstName || 'Unknown');
    const mastery = s.skillMastery ? Object.entries(s.skillMastery) : [];
    // Earned mastery only. Placement-test credit is reported apart, the way
    // the parent card does (utils/parentSkillPicture.classifySkill): the aide
    // told a teacher a student had "54 skills mastered" when the parent saw
    // "0 mastered · 54 placed out" for the same child (2026-11-03).
    const masteredCount = mastery.filter(([, d]) => d && d.status === 'mastered' && classifySkill(d) === 'practiced').length;
    const placedOutCount = mastery.filter(([, d]) => classifySkill(d) === 'placed').length;
    const learningCount = mastery.filter(([, d]) => d && ['learning', 'practicing', 're-fragile', 'needs-review'].includes(d.status) && classifySkill(d) === 'practiced').length;
    // One definition of "struggling" — evidence-based, recent (utils/skillSummary.js).
    const strugglingSkills = summarizeSkillMastery(s.skillMastery, allSkillNames, activityNow).struggling
      .map(sk => sk.name || sk.skillId)
      .slice(0, 3);

    // IEP info
    const acc = s.iepPlan?.accommodations || {};
    const activeAccommodations = Object.entries(acc)
      .filter(([k, v]) => v === true && k !== '_id')
      .map(([k]) => k.replace(/([A-Z])/g, ' $1').toLowerCase().trim());
    const iepGoals = s.iepPlan?.goals?.filter(g => g.status === 'active') || [];

    // Activity — the roster's one definition: did WORK in the last 7 days
    // (utils/studentActivity.js). The aide used to call "active" a 2-day
    // presence window while its own summary line said "Active this week".
    const isActive = workedThisWeek(s);
    const isInactive = !isActive;
    const weeklyMinutes = s.activity?.weeklyMinutes?.[0] ?? getEffectiveWeeklyMinutes(s);

    // Growth
    const theta = s.learningProfile?.currentTheta;
    const recentGrowth = s.learningProfile?.growthCheckHistory?.slice(-1)[0];
    const growthStatus = recentGrowth?.growthStatus || null;
    const confidence = s.learningProfile?.confidenceLevel;
    const anxiety = s.learningProfile?.mathAnxietyLevel;

    return {
      id: s._id,
      name,
      firstName,
      lastName: `${s.lastName || ''}`.trim(),
      placeholder,
      grade: s.gradeLevel,
      course: s.mathCourse,
      masteredCount,
      placedOutCount,
      learningCount,
      strugglingSkills,
      hasIEP: activeAccommodations.length > 0,
      accommodations: activeAccommodations,
      iepGoals: iepGoals.map(g => ({ description: g.description, progress: g.currentProgress })),
      isActive,
      isInactive,
      weeklyMinutes,
      streak: s.currentStreak || 0,
      theta: theta !== undefined ? Math.round(theta * 100) / 100 : null,
      growthStatus,
      confidence,
      anxiety,
      level: s.level || 1
    };
  });

  // Class health metrics
  const activeCount = profiles.filter(p => p.isActive).length;
  const inactiveCount = profiles.filter(p => p.isInactive).length;
  const iepStudents = profiles.filter(p => p.hasIEP);
  const thetaStudents = profiles.filter(p => p.theta !== null);
  const avgTheta = thetaStudents.length > 0 ? thetaStudents.reduce((sum, p) => sum + p.theta, 0) / thetaStudents.length : 0;
  const totalMastered = profiles.reduce((sum, p) => sum + p.masteredCount, 0);
  const avgMastered = Math.round(totalMastered / profiles.length);
  const gradeLevels = [...new Set(profiles.map(p => p.grade).filter(Boolean))];
  const courses = [...new Set(profiles.map(p => p.course).filter(Boolean))];

  // Identify students who need attention
  const needsAttention = profiles.filter(p =>
    p.isInactive || p.strugglingSkills.length > 0 || (p.anxiety !== undefined && p.anxiety >= 7)
  );
  const topPerformers = profiles.filter(p => p.masteredCount >= 5).sort((a, b) => b.masteredCount - a.masteredCount).slice(0, 5);
  const risingStars = profiles.filter(p => p.growthStatus === 'significant-growth' || p.growthStatus === 'some-growth');

  // Build student profiles text block
  let studentProfilesText = 'STUDENT ROSTER & PROFILES:\n';
  profiles.forEach(p => {
    let line = `• ${p.name}`;
    if (p.grade) line += ` (Grade ${p.grade})`;
    if (p.course) line += ` — ${p.course}`;
    line += `: ${p.masteredCount} skills mastered, ${p.learningCount} in progress`;
    if (p.placedOutCount > 0) line += `, ${p.placedOutCount} placed out by the placement test (not practiced)`;
    if (p.theta !== null) line += `, ability θ=${p.theta}`;
    if (p.streak > 2) line += `, ${p.streak}-day streak`;
    if (p.isInactive) line += ' [INACTIVE - no login this week]';
    if (p.strugglingSkills.length > 0) line += ` | Struggling with: ${p.strugglingSkills.join(', ')}`;
    if (p.hasIEP) {
      line += ` | IEP: ${p.accommodations.join(', ')}`;
      if (p.iepGoals.length > 0) {
        line += forModel
          ? ` | ${p.iepGoals.length} active IEP goal${p.iepGoals.length === 1 ? '' : 's'} (${p.iepGoals.map(g => goalProgressBand(g.progress)).join(', ')})`
          : ` | Goals: ${p.iepGoals.map(g => `${g.description} (${g.progress}%)`).join('; ')}`;
      }
    }
    if (p.growthStatus) line += ` | Recent growth: ${p.growthStatus.replace(/-/g, ' ')}`;
    if (p.anxiety !== undefined && p.anxiety >= 7) line += ' | HIGH MATH ANXIETY';
    if (p.confidence !== undefined && p.confidence <= 3) line += ' | Low confidence';
    studentProfilesText += line + '\n';
  });

  // Build class health text
  let classHealthText = `CLASS HEALTH SNAPSHOT:
- ${profiles.length} students total | Grade levels: ${gradeLevels.join(', ') || 'Mixed'} | Courses: ${courses.join(', ') || 'Various'}
- Active this week: ${activeCount}/${profiles.length} | Inactive (7+ days): ${inactiveCount}
- Class avg ability: θ=${Math.round(avgTheta * 100) / 100} | Avg skills mastered per student: ${avgMastered}
- Students with IEPs: ${iepStudents.length}${iepStudents.length > 0 ? ` (${iepStudents.map(s => s.name).join(', ')})` : ''}`;

  if (needsAttention.length > 0) {
    classHealthText += `\n\nNEEDS ATTENTION:\n`;
    needsAttention.forEach(p => {
      const reasons = [];
      if (p.isInactive) reasons.push('inactive');
      if (p.strugglingSkills.length > 0) reasons.push(`struggling with ${p.strugglingSkills.join(', ')}`);
      if (p.anxiety !== undefined && p.anxiety >= 7) reasons.push('high math anxiety');
      classHealthText += `- ${p.name}: ${reasons.join(', ')}\n`;
    });
  }

  if (topPerformers.length > 0) {
    classHealthText += `\nTOP PERFORMERS: ${topPerformers.map(p => `${p.name} (${p.masteredCount} mastered)`).join(', ')}`;
  }
  if (risingStars.length > 0) {
    classHealthText += `\nSHOWING GROWTH: ${risingStars.map(p => p.name).join(', ')}`;
  }

  return {
    students: profiles,
    roster: profiles.map(p => ({ placeholder: p.placeholder, firstName: p.firstName, lastName: p.lastName })),
    studentProfiles: studentProfilesText,
    classHealth: classHealthText,
    summary: `${profiles.length} students, ${activeCount} active, ${iepStudents.length} with IEPs`,
    needsAttention,
    topPerformers,
    risingStars
  };
}

// POST /api/teacher/lesson-planner
// ============================================
// The whole roster — names, grades, IEP accommodations — is read here and
// described to an AI provider, so this is a FERPA disclosure for every
// student on it, not just the ones the teacher asks about. The handler sets
// req.accessedStudentIds; the middleware logs one entry per student after the
// response completes.
const logRosterAccess = (recordType, interest) =>
  logRecordAccess(recordType, interest, { getStudentIds: (req) => req.accessedStudentIds });

router.post('/lesson-planner', isTeacher, logRosterAccess('iep_plan', 'teaching_instruction'), async (req, res) => {
  try {
    const teacherId = req.user._id;
    const { prompt, skillGaps, conversationHistory } = req.body;

    if (!prompt || typeof prompt !== 'string') {
      return res.status(400).json({ message: 'Prompt is required.' });
    }

    // Get teacher info and rich class snapshot in parallel. The snapshot is
    // rendered for the model: students are "[Student N]", IEP goals are
    // counts and bands. Real names go back in on the way out (see below).
    const [teacher, classSnapshot] = await Promise.all([
      User.findById(teacherId, 'firstName lastName classAISettings').lean(),
      buildClassSnapshot(teacherId, { forModel: true })
    ]);
    req.accessedStudentIds = classSnapshot.students.map(s => s.id);

    // Everything else in the prompt — the teacher's question, the prior turns
    // (which carry rehydrated names), and the client-supplied skill-gap lists
    // — is swept for roster names with the same placeholders, so "what should
    // I do about Maya?" leaves as "what should I do about [Student 3]?".
    const teacherNames = {};
    const teacherFull = `${teacher?.firstName || ''} ${teacher?.lastName || ''}`.trim();
    if (teacherFull) teacherNames[teacherFull] = '[Teacher]';
    if (teacher?.lastName) teacherNames[teacher.lastName] = '[Teacher]';
    const anonContext = createRosterAnonymizationContext(classSnapshot.roster, {
      additionalNames: teacherNames,
      names: { teacher: teacher?.firstName || 'the teacher' }
    });

    // Build skill gaps context
    let gapsContext = '';
    if (skillGaps && skillGaps.length > 0) {
      gapsContext = '\n\nCLASS SKILL GAPS (skills where students need the most help):\n';
      skillGaps.slice(0, 15).forEach(gap => {
        gapsContext += `- **${gap.displayName}**: ${gap.mastered}/${gap.totalStudents} mastered, ${gap.learning} learning, ${gap.notMasteredCount} not mastered`;
        if (gap.teachingGuidance) {
          if (gap.teachingGuidance.commonMistakes && gap.teachingGuidance.commonMistakes.length > 0) {
            gapsContext += ` | Common mistakes: ${gap.teachingGuidance.commonMistakes.slice(0, 3).join('; ')}`;
          }
          if (gap.teachingGuidance.suggestedApproaches && gap.teachingGuidance.suggestedApproaches.length > 0) {
            gapsContext += ` | Suggested approaches: ${gap.teachingGuidance.suggestedApproaches.slice(0, 2).join('; ')}`;
          }
        }
        if (gap.strugglingStudents && gap.strugglingStudents.length > 0) {
          gapsContext += ` | Students struggling: ${gap.strugglingStudents.map(s => s.name).join(', ')}`;
        }
        gapsContext += '\n';
      });
    }

    // Build AI settings context
    let settingsContext = '';
    const settings = teacher?.classAISettings;
    if (settings) {
      const parts = [];
      if (settings.currentTeaching?.topic) parts.push(`Currently teaching: ${settings.currentTeaching.topic}`);
      if (settings.currentTeaching?.approach) parts.push(`Preferred teaching approach: ${settings.currentTeaching.approach}`);
      if (settings.currentTeaching?.pacing) parts.push(`Pacing notes: ${settings.currentTeaching.pacing}`);
      if (settings.solutionApproaches) {
        const approaches = [];
        if (settings.solutionApproaches.wordProblems && settings.solutionApproaches.wordProblems !== 'any') approaches.push(`Word problems: ${settings.solutionApproaches.wordProblems}`);
        if (settings.solutionApproaches.equationSolving && settings.solutionApproaches.equationSolving !== 'any') approaches.push(`Equations: ${settings.solutionApproaches.equationSolving}`);
        if (settings.solutionApproaches.fractionOperations && settings.solutionApproaches.fractionOperations !== 'any') approaches.push(`Fractions: ${settings.solutionApproaches.fractionOperations}`);
        if (approaches.length > 0) parts.push(`Solution approaches: ${approaches.join(', ')}`);
      }
      if (settings.vocabularyPreferences?.orderOfOperations) parts.push(`Order of operations vocabulary: ${settings.vocabularyPreferences.orderOfOperations}`);
      if (settings.vocabularyPreferences?.customVocabulary?.length > 0) parts.push(`Custom vocabulary: ${settings.vocabularyPreferences.customVocabulary.join(', ')}`);
      if (settings.manipulatives?.preferred?.length > 0) parts.push(`Preferred manipulatives: ${settings.manipulatives.preferred.join(', ')}`);
      if (settings.responseStyle?.errorCorrectionStyle) parts.push(`Error correction style: ${settings.responseStyle.errorCorrectionStyle}`);
      if (settings.scaffoldingLevel) parts.push(`Scaffolding level: ${settings.scaffoldingLevel}/5`);
      if (parts.length > 0) settingsContext = '\n\nTEACHER PREFERENCES & CLASSROOM NORMS:\n' + parts.join('\n');
    }

    // Determine the current school quarter
    const month = new Date().getMonth(); // 0-indexed
    const quarter = month >= 7 && month <= 9 ? 'Q1 (Fall)' : month >= 10 || month === 0 ? 'Q2 (Winter)' : month >= 1 && month <= 3 ? 'Q3 (Spring)' : 'Q4 (Summer)';

    const systemPrompt = `You are an expert math instructional coach and teaching aide embedded in the MATHMATIX AI platform. You have deep expertise in mathematics pedagogy, evidence-based teaching strategies, and differentiated instruction. You know every student in this class and can provide specific, actionable guidance.

STUDENT LABELS: For privacy, students are identified by roster labels like [Student 1], [Student 2]. Refer to a student ONLY by their exact label, brackets included — the labels are replaced with real names before the teacher reads your reply. Never invent a name, never write "Student 1" without the brackets, and never ask the teacher who a label is.

You are like a brilliant co-teacher sitting in the room — you've watched every student work, you know their data, and you can have a real conversation with the teacher about what's happening and what to do next.

TODAY: ${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} | Academic Period: ${quarter}

${classSnapshot.classHealth}

${classSnapshot.studentProfiles}
${gapsContext}${settingsContext}

YOUR EXPERTISE & APPROACH:

**Math Pedagogy Knowledge:**
- CRA Progression (Concrete → Representational → Abstract): Know when students need manipulatives vs. visual models vs. symbolic work
- Common math misconceptions by topic: e.g., "multiplication always makes bigger," fraction ordering by denominator size, sign errors in integer operations, "distribute the exponent" errors
- Mathematical discourse moves: revoicing, pressing for reasoning ("Can you explain why?"), wait time, think-pair-share, number talks
- Formative assessment techniques: exit tickets, whiteboard checks, error analysis tasks, student-generated examples
- Research-backed strategies: interleaving practice, spaced retrieval, worked examples fading, compare-and-contrast tasks

**Differentiation & Intervention:**
- Tier 1/2/3 intervention framework: What to try before escalating
- Flexible grouping strategies based on actual student data (not just "high/medium/low")
- Scaffolding techniques: sentence frames, graphic organizers, anchor charts, partially worked examples
- Extension activities for advanced students that deepen understanding (not just more problems)
- IEP accommodation implementation: How to honor specific accommodations in lesson design

**Coaching Stance:**
- Ask clarifying questions when the teacher's intent is unclear — don't assume
- Offer 2-3 options when there are legitimate pedagogical trade-offs
- Push thinking: "Have you considered..." or "One thing I notice in the data is..."
- Be honest about what the data shows, even if it's hard news
- Celebrate bright spots — point out students who are growing

HOW TO RESPOND:
- When asked about a SPECIFIC STUDENT: Reference their actual data — skills mastered, current struggles, IEP needs, activity level, growth trajectory. Be specific.
- When asked for a CLASS SNAPSHOT: Give a holistic read — who's thriving, who needs help, what patterns you see, what the data says about instructional priorities.
- When asked about LESSON PLANNING: Design around the actual skill gaps and student needs. Name students when suggesting groups. Reference accommodations. Include timing estimates.
- When asked about a SKILL or TOPIC: Connect to the class data — who has mastered it, who's struggling, what misconceptions are likely, what the research says about teaching it.
- When asked about STRATEGIES or PEDAGOGY: Ground it in evidence, but make it practical. Give the teacher something they can use tomorrow.
- Be conversational and direct. No jargon without explanation. No generic advice — always tie back to THIS class and THESE students.
- Use markdown: #### headers, **bold** for student labels and key points, bullet lists, numbered steps for procedures.
- Keep responses focused and actionable. If the question is narrow, answer narrowly. If it's broad, provide structure but offer to go deeper.`;

    // Build messages array
    const messages = [{ role: 'system', content: systemPrompt }];

    // Add conversation history (last 10 exchanges max)
    if (conversationHistory && Array.isArray(conversationHistory)) {
      const recent = conversationHistory.slice(-20); // 10 pairs
      recent.forEach(msg => {
        if (msg.role === 'user' || msg.role === 'assistant') {
          messages.push({ role: msg.role, content: msg.content });
        }
      });
    }

    messages.push({ role: 'user', content: prompt });

    // Strip roster names from every message before it leaves the app. This is
    // unconditional — not gated on PII_STRIP_OUTBOUND — because the teacher
    // tools must be at least as protected as the tutor, and this prompt is
    // the one place the app deliberately lines up name + grade + IEP status.
    const outbound = messages.map(m => ({ ...m, content: anonContext.anonymize(m.content) }));

    // Stream the response
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    const stream = await callLLMStream('gpt-4o-mini', outbound, {
      max_tokens: 4000,
      temperature: 0.7,
      anonContext // tells the outbound chokepoint the caller owns rehydration
    });

    // Put the real names back as the reply streams. Placeholders can arrive
    // split across chunks ("[Stu" + "dent 3]"), so this buffers the tail.
    const rehydrator = anonContext.createStreamRehydrator();
    const emit = (text) => { if (text) res.write(`data: ${JSON.stringify({ text })}\n\n`); };
    for await (const chunk of stream) {
      const content = chunk.choices?.[0]?.delta?.content;
      if (content) emit(rehydrator.push(content));
    }
    emit(rehydrator.flush());

    res.write('data: [DONE]\n\n');
    res.end();

  } catch (err) {
    console.error('Error in lesson planner:', err);
    if (!res.headersSent) {
      res.status(500).json({ message: 'Error generating lesson plan.' });
    } else {
      res.write(`data: ${JSON.stringify({ error: 'Stream interrupted' })}\n\n`);
      res.end();
    }
  }
});

// GET /api/teacher/class-snapshot
// Returns class health data for dynamic frontend suggestion chips
// ============================================
router.get('/class-snapshot', isTeacher, logRosterAccess('iep_plan', 'teaching_instruction'), async (req, res) => {
  try {
    const snapshot = await buildClassSnapshot(req.user._id);
    req.accessedStudentIds = snapshot.students.map(s => s.id);
    res.json({
      studentCount: snapshot.students.length,
      needsAttention: snapshot.needsAttention.map(s => ({ name: s.name, reasons: [
        s.isInactive ? 'inactive' : null,
        s.strugglingSkills.length > 0 ? `struggling with ${s.strugglingSkills.join(', ')}` : null,
        s.anxiety !== undefined && s.anxiety >= 7 ? 'high math anxiety' : null
      ].filter(Boolean) })),
      topPerformers: snapshot.topPerformers.map(s => ({ name: s.name, mastered: s.masteredCount })),
      risingStars: snapshot.risingStars.map(s => s.name),
      iepStudents: snapshot.students.filter(s => s.hasIEP).map(s => s.name),
      inactiveStudents: snapshot.students.filter(s => s.isInactive).map(s => s.name)
    });
  } catch (err) {
    console.error('Error fetching class snapshot:', err);
    res.status(500).json({ message: 'Error fetching class snapshot.' });
  }
});

// ============================================
// INTERVENTION ALERTS
// ============================================

/**
 * GET /api/teacher/intervention-alerts
 * Returns students who need intervention, sorted by risk score descending.
 * Each alert includes tier, risk factors, and a plain-language recommendation.
 */
router.get('/intervention-alerts', isTeacher, async (req, res) => {
  try {
    const teacherId = req.user._id;
    const studentIds = await getStudentIdsForTeacher(teacherId, { scope: 'current' });
    const students = await User.find(
      { _id: { $in: studentIds }, ...anyRole('student') },
      'firstName lastName learningEngines lastInterventionAlert gradeLevel mathCourse'
    ).lean();

    const alerts = [];
    for (const student of students) {
      const { riskScore, factors, atRisk } = computeRiskScore(student);
      const tierInfo = getInterventionTier(riskScore);

      if (tierInfo.tier === 0) continue;

      const recommendation = generateRecommendation(factors, tierInfo);

      alerts.push({
        studentId: student._id,
        name: `${student.firstName || ''} ${student.lastName || ''}`.trim(),
        gradeLevel: student.gradeLevel,
        mathCourse: student.mathCourse,
        tier: tierInfo.tier,
        label: tierInfo.label,
        urgency: tierInfo.urgency,
        riskScore,
        factors,
        atRisk,
        recommendation,
        lastAlertAt: student.lastInterventionAlert?.timestamp || null,
      });
    }

    // Sort by risk score descending (most urgent first)
    alerts.sort((a, b) => b.riskScore - a.riskScore);

    res.json({
      success: true,
      totalStudents: students.length,
      alertCount: alerts.length,
      alerts,
    });
  } catch (err) {
    console.error('Error fetching intervention alerts:', err);
    res.status(500).json({ message: 'Error fetching intervention alerts.' });
  }
});

/**
 * POST /api/teacher/intervention-alerts/:studentId/acknowledge
 * Teacher acknowledges they've seen/acted on an alert.
 */
router.post('/intervention-alerts/:studentId/acknowledge', isTeacher, async (req, res) => {
  try {
    const { studentId } = req.params;
    const teacherId = req.user._id;

    // Verify access
    const studentIds = await getStudentIdsForTeacher(teacherId);
    if (!studentIds.some(id => id.toString() === studentId)) {
      return res.status(403).json({ message: 'Not authorized for this student.' });
    }

    // Clear the last alert so a new one can fire after cooldown
    await User.findByIdAndUpdate(studentId, {
      $set: { 'lastInterventionAlert.acknowledged': true }
    });

    res.json({ success: true, message: 'Alert acknowledged.' });
  } catch (err) {
    console.error('Error acknowledging intervention alert:', err);
    res.status(500).json({ message: 'Error acknowledging alert.' });
  }
});

// ── Live Workspace summary (spec §20) ────────────────────────────────
// What the student's board says: the problem in focus and its status, how
// much support each finished problem took (the §12 assistance ladder), and
// their recent notebook cards — reminders double as the "recent
// misconception" signal. A progress read, not a transcript feed: no step
// contents, no chat, no student quotes beyond card titles.
router.get('/students/:studentId/workspace-summary', isTeacher, requireActiveConsent(), logRecordAccess('workspace_summary', 'academic_progress'), async (req, res) => {
  try {
    const { studentId } = req.params;
    const teacherId = req.user._id;

    const authorizedStudentIds = await getStudentIdsForTeacher(teacherId);
    if (!authorizedStudentIds.includes(studentId)) {
      return res.status(404).json({ message: 'Student not found or not assigned to this teacher.' });
    }

    const student = await User.findOne(
      { _id: studentId, $or: [{ roles: 'student' }, { role: 'student' }] },
      'activeConversationId'
    ).lean();
    if (!student) {
      return res.status(404).json({ message: 'Student not found or not assigned to this teacher.' });
    }

    const [conversation, cards] = await Promise.all([
      student.activeConversationId
        ? Conversation.findById(student.activeConversationId).select('boardLedger lastActivity currentTopic').lean()
        : Promise.resolve(null),
      LearningCard.find({ userId: studentId, archived: false })
        .sort({ createdAt: -1 })
        .limit(10)
        .select('type title seenCount skillId createdAt')
        .lean(),
    ]);

    res.json({
      board: summarizeLedger(conversation?.boardLedger),
      lastActivity: conversation?.lastActivity || null,
      currentTopic: conversation?.currentTopic || null,
      learningCards: cards,
    });
  } catch (err) {
    console.error('Error fetching workspace summary:', err);
    res.status(500).json({ message: 'Server error fetching workspace summary.' });
  }
});

module.exports = router;