// routes/parent.js
// MODIFIED: Updated to query the 'Conversation' collection for child's progress.

const express = require('express');
const router = express.Router();

const mongoose = require('mongoose');
const User = require('../models/user');
const { applyFamilySupportsUpdate, readFamilySupports, lockedBySchool } = require('../utils/familySupports');
const Conversation = require('../models/conversation'); // NEW: Import Conversation model
const CourseSession = require('../models/courseSession');
const { isParent, isAuthenticated } = require('../middleware/auth');
const { cleanupStaleSessions } = require('../services/sessionService');
const ScreenerSession = require('../models/screenerSession');
const { logRecordAccess } = require('../middleware/ferpaAccessLog');
const { resolveSkillDisplayNames } = require('../utils/skillDisplayNames');
const { shapeRecentSessions } = require('../utils/parentSessionList');
const { localizeSessionSummaries } = require('../utils/summaryTranslation');
const { normalizeParentLanguage } = require('../utils/parentConferencePrompt');

const { userHasRole, anyRole } = require('../utils/roleQuery');
const { skillPictureFor } = require('../utils/parentSkillPicture');
const { buildLearningReport } = require('../utils/parentReport');
const { buildChildProfile, readStreak } = require('../utils/parentChildProfile');
const { loadTestScores, buildChildExamList } = require('../utils/testPrepScores');
const { REPORT_FREQUENCIES } = require('../utils/reportFrequency');
const {
    normalizeStudentLinkCode,
    parentInviteExpiry,
    isParentInviteActive,
    explainStudentLinkFailure
} = require('../utils/linkCodes');
// Helper: verify parent has access to child
async function verifyParentChildAccess(parentId, childId) {
    const parent = await User.findById(parentId);
    if (!parent || !parent.children.some(child => child._id.toString() === childId)) return null;
    const child = await User.findById(childId).lean();
    return child;
}

// Helper to generate a unique short code
function generateUniqueLinkCode() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let result = '';
    for (let i = 0; i < 6; i++) {
        result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result;
}

// Route for parents to generate an invite code for their children
router.post('/generate-invite-code', isAuthenticated, isParent, async (req, res) => {
    const parentId = req.user._id;
    try {
        const parent = await User.findById(parentId);
        if (!parent) {
            return res.status(404).json({ message: "Parent not found." });
        }
        if (isParentInviteActive(parent.parentToChildInviteCode)) {
            return res.status(200).json({ success: true, message: "Active invite code already exists.", code: parent.parentToChildInviteCode.code, expiresAt: parent.parentToChildInviteCode.expiresAt });
        }
        let newCode;
        let codeExists = true;
        while (codeExists) {
            newCode = generateUniqueLinkCode();
            const existingUserWithCode = await User.findOne({ 'parentToChildInviteCode.code': newCode });
            if (!existingUserWithCode) {
                codeExists = false;
            }
        }
        const expiresAt = parentInviteExpiry();
        parent.parentToChildInviteCode = {
            code: newCode,
            expiresAt: expiresAt,
            childLinked: false
        };
        await parent.save();
        res.status(201).json({ success: true, message: "Invite code generated successfully!", code: newCode, expiresAt: expiresAt });
    } catch (error) {
        console.error("ERROR: Failed to generate invite code:", error);
        res.status(500).json({ message: "Could not generate invite code." });
    }
});

// Route for parents to link to an existing student using studentToParentLinkCode
router.post('/link-to-student', isAuthenticated, isParent, async (req, res) => {
    const parentId = req.user._id;
    const { studentLinkCode } = req.body;
    if (!studentLinkCode || studentLinkCode.trim() === '') {
        return res.status(400).json({ message: "Student link code is required." });
    }
    try {
        const parent = await User.findById(parentId);
        if (!parent) {
            return res.status(404).json({ message: "Parent not found." });
        }
        // Accept "MATH-A1B2C3", "math-a1b2c3", or just "A1B2C3" — the dashboard
        // copy used to say "6-character code", so parents typed exactly six.
        const code = normalizeStudentLinkCode(studentLinkCode);
        const student = await User.findOne({ 'studentToParentLinkCode.code': code });
        // Say WHY it failed: a code that is not found, a code that is really
        // this parent's own invite code pasted into the wrong box, and a code
        // already spent all used to be "Invalid student link code".
        const failure = explainStudentLinkFailure({ rawCode: studentLinkCode, student, parent });
        if (failure) {
            return res.status(400).json({ success: false, reason: failure.reason, message: failure.message });
        }
        if (!userHasRole(student, 'student')) {
            return res.status(400).json({ success: false, reason: 'not_student', message: "This code is not from a student account." });
        }

        // Add parent to student's parentIds array (supports multiple parents)
        student.parentIds = student.parentIds || [];
        if (!student.parentIds.some(parentId => parentId.equals(parent._id))) {
            student.parentIds.push(parent._id);
        }

        // Add student to parent's children array
        parent.children = parent.children || [];
        if (!parent.children.some(childId => childId.equals(student._id))) {
            parent.children.push(student._id);
        }
        student.studentToParentLinkCode.parentLinked = true;

        // Grant parental consent since student is now linked to a parent (COPPA compliance)
        student.hasParentalConsent = true;

        await student.save();
        await parent.save();
        res.status(200).json({ success: true, message: `Successfully linked to student ${student.firstName} ${student.lastName}!` });
    } catch (error) {
        console.error("ERROR: Failed to link to student:", error);
        res.status(500).json({ message: "Could not link to student." });
    }
});

// Route for an EXISTING parent account to accept a student-initiated invite
// (the kid entered this parent's email → parent clicks the email link while
// logged in → lands on the dashboard with ?acceptInvite=<token>).
router.post('/accept-invite', isAuthenticated, isParent, async (req, res) => {
    const token = (req.body.token || '').trim();
    if (!token) {
        return res.status(400).json({ success: false, message: "Invite token is required." });
    }
    try {
        const parent = await User.findById(req.user._id);
        if (!parent) {
            return res.status(404).json({ success: false, message: "Parent not found." });
        }
        const student = await User.findOne({ 'parentInvite.token': token, ...anyRole('student') });
        if (!student) {
            return res.status(400).json({ success: false, message: "This invite link is invalid or has already been used." });
        }
        // Security: only the invited email may accept — prevents linking to an
        // arbitrary student by replaying/guessing a token.
        if (!student.parentInvite.email ||
            student.parentInvite.email.toLowerCase() !== (parent.email || '').toLowerCase()) {
            return res.status(403).json({ success: false, message: "This invite was sent to a different email address." });
        }

        parent.children = parent.children || [];
        if (!parent.children.some(childId => childId.equals(student._id))) {
            parent.children.push(student._id);
        }
        student.parentIds = student.parentIds || [];
        if (!student.parentIds.some(pid => pid.equals(parent._id))) {
            student.parentIds.push(parent._id);
        }
        student.hasParentalConsent = true;
        student.parentInvite = { email: null, token: null, sentAt: null }; // consume

        await parent.save();
        await student.save();
        res.status(200).json({ success: true, message: `You're now following ${student.firstName}'s progress!`, childName: student.firstName });
    } catch (error) {
        console.error("ERROR: Failed to accept parent invite:", error);
        res.status(500).json({ success: false, message: "Could not accept the invite." });
    }
});

// Route to get a parent's children
router.get('/children', isAuthenticated, isParent, async (req, res) => {
    const parentId = req.user._id;
    try {
        const parent = await User.findById(parentId).populate('children', 'firstName lastName username gradeLevel mathCourse totalActiveTutoringMinutes selectedAvatarId level role roles dateOfBirth hasParentalConsent privacyConsent.status privacyConsent.consentPathway privacyConsent.history');
        if (!parent) {
            return res.status(404).json({ message: "Parent not found." });
        }
        // A child under 13 cannot use the tutor until a parent approves. The
        // parent is looking at this list — say so here, where they can act on
        // it, instead of leaving it to an email they may never open. Only the
        // flag goes out; the consent record and date of birth stay here.
        const { evaluateOwnConsent } = require('../middleware/consentGate');
        res.json(parent.children.map((child) => {
            const { dateOfBirth, hasParentalConsent, privacyConsent, role, roles, ...rest } = child.toObject();
            const waiting = evaluateOwnConsent(child).code === 'CONSENT_REQUIRED_PARENT';
            return waiting
                ? { ...rest, needsParentConsent: true, parentEmailVerified: !!parent.emailVerified }
                : rest;
        }));
    } catch (error) {
        console.error("ERROR: Failed to fetch children:", error);
        res.status(500).json({ message: "Error fetching children." });
    }
});

// Get a specific child's progress for parent dashboard
router.get('/child/:childId/progress', isAuthenticated, isParent, logRecordAccess('progress_data', 'parental_right_of_access', { getStudentId: req => req.params.childId }), async (req, res) => {
    const parentId = req.user._id;
    const { childId } = req.params;

    try {
        const parent = await User.findById(parentId);
        if (!parent || !parent.children.some(child => child._id.toString() === childId)) {
            return res.status(403).json({ message: "Forbidden: You are not authorized to view this child's progress." });
        }

        const child = await User.findById(childId).lean();
        if (!child) {
            return res.status(404).json({ message: "Child not found." });
        }

        // Clean up any stale sessions for this child (runs in background)
        // This ensures sessions that weren't properly ended get summaries
        cleanupStaleSessions(30).catch(err => {
            console.error('Background cleanup failed:', err);
        });

        // Determine if there is a truly active session.
        // isActive stays true for sidebar visibility even after logout, so we
        // also check that lastActivity is recent (within the last 30 minutes).
        const ACTIVE_SESSION_THRESHOLD = 30 * 60 * 1000; // 30 minutes
        const activeThreshold = new Date(Date.now() - ACTIVE_SESSION_THRESHOLD);

        const activeConversation = await Conversation.findOne({
            userId: childId,
            isActive: true,
            lastActivity: { $gte: activeThreshold }
        }).select('currentTopic problemsAttempted problemsCorrect strugglingWith alerts lastActivity liveSummary startDate activeMinutes').lean();

        // Fetch recent sessions that have summaries (regardless of isActive flag,
        // since isActive controls sidebar archiving, not session completion).
        // Exclude the truly-active session if one exists.
        const completedFilter = {
            userId: childId,
            summary: { $exists: true, $nin: [null, ''] }
        };
        if (activeConversation) {
            completedFilter._id = { $ne: activeConversation._id };
        }
        // Fetch a wider window than we list: empty sessions (no minutes, no
        // real summary) are collapsed into a count rather than shown, so six
        // rows would often leave the list half-empty.
        const completedSessions = await Conversation.find(completedFilter)
            .sort({ lastActivity: -1 })
            .limit(20)
            .select('summary lastActivity activeMinutes startDate problemsAttempted problemsCorrect currentTopic')
            .lean();

        // Live session first, then completed ones — cleaned for a parent to
        // read (plain math, no tutor first person). See utils/parentSessionList.js.
        const { sessions: recentSessions, hiddenShortSessions } = shapeRecentSessions({
            active: activeConversation,
            completed: completedSessions,
            firstName: child.firstName,
            limit: 6
        });
        // Summaries are written in English; show them in the parent's language
        // (cached per conversation; English stays on any failure or slow model).
        await localizeSessionSummaries(recentSessions, { language: req.user.parentLanguage, childFirstName: child.firstName });

        // NEW: Build live stats object
        const liveStats = activeConversation ? {
            isActive: true,
            currentTopic: activeConversation.currentTopic || 'General Math',
            problemsAttempted: activeConversation.problemsAttempted || 0,
            problemsCorrect: activeConversation.problemsCorrect || 0,
            accuracy: activeConversation.problemsAttempted > 0
                ? Math.round((activeConversation.problemsCorrect / activeConversation.problemsAttempted) * 100)
                : 0,
            strugglingWith: activeConversation.strugglingWith || null,
            hasAlerts: activeConversation.alerts && activeConversation.alerts.some(a => !a.acknowledged),
            alerts: activeConversation.alerts?.filter(a => !a.acknowledged) || [],
            lastActivity: activeConversation.lastActivity,
            liveSummary: activeConversation.liveSummary || null
        } : {
            isActive: false
        };

        // ENHANCED: Get weekly stats from conversations
        const oneWeekAgo = new Date();
        oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

        // Convert childId to ObjectId for aggregation (handles string from .lean())
        const childObjectId = new mongoose.Types.ObjectId(childId);

        const weeklyStats = await Conversation.aggregate([
            { $match: { userId: childObjectId, lastActivity: { $gte: oneWeekAgo } } },
            {
                $group: {
                    _id: null,
                    totalProblems: { $sum: { $ifNull: ['$problemsAttempted', 0] } },
                    totalCorrect: { $sum: { $ifNull: ['$problemsCorrect', 0] } },
                    totalMinutes: { $sum: { $ifNull: ['$activeMinutes', 0] } },
                    sessionCount: { $sum: 1 }
                }
            }
        ]);

        const stats = weeklyStats[0] || { totalProblems: 0, totalCorrect: 0, totalMinutes: 0, sessionCount: 0 };

        // Get badges earned this week
        const recentBadges = [];
        if (child.badges && Array.isArray(child.badges)) {
            for (const badge of child.badges) {
                if (badge.unlockedAt && new Date(badge.unlockedAt) >= oneWeekAgo) {
                    recentBadges.push({
                        key: badge.key,
                        badgeId: badge.badgeId,
                        unlockedAt: badge.unlockedAt
                    });
                }
            }
        }

        // One classification for every skill surface (utils/parentSkillPicture):
        // placement / never-practised "mastered" entries are counted as placed out,
        // not as mastered, and memory's needs-review is folded into the same count.
        const [picture, activeCourses] = await Promise.all([
            skillPictureFor(child),
            CourseSession.find({ userId: childId, status: { $in: ['active', 'paused'] } }).select('courseId courseName').lean(),
        ]);
        const studentCourseNames = activeCourses
            .filter(c => !/^parent-/.test(c.courseId || ''))
            .map(c => c.courseName);
        const skillsSummary = {
            practiced: picture.counts.practiced,
            mastered: picture.counts.practicedMastered,
            learning: picture.counts.learning,
            needsReview: picture.counts.needsReview,
            placedOut: picture.counts.placedOut,
            memoryTracked: picture.memory.tracked,
        };

        const progressData = {
            _id: child._id,
            firstName: child.firstName,
            lastName: child.lastName,
            selectedAvatarId: child.selectedAvatarId || null,
            level: child.level || 1,
            xp: child.xp || 0,
            gradeLevel: child.gradeLevel,
            mathCourse: child.mathCourse,
            // Labeled facts for the card line (school grade ≠ assessed level).
            profile: buildChildProfile(child, studentCourseNames),
            streak: readStreak(child),
            totalActiveTutoringMinutes: child.totalActiveTutoringMinutes || 0,
            // Weekly performance stats — the last 7 days of conversations, the same
            // rolling window and ground truth the teacher dashboard uses
            // (utils/studentActivity.js). The stored weekly counter is not read:
            // it lags until the child is next active.
            weeklyStats: {
                period: 'last-7-days',
                problemsAttempted: stats.totalProblems,
                problemsCorrect: stats.totalCorrect,
                // null, not 0, when nothing was graded — "0% accuracy" on zero
                // problems reads as failing every one.
                accuracy: stats.totalProblems > 0 ? Math.round((stats.totalCorrect / stats.totalProblems) * 100) : null,
                activeMinutes: stats.totalMinutes,
                sessionCount: stats.sessionCount
            },
            // Skills summary
            skillsSummary: skillsSummary,
            // Recent badges
            recentBadges: recentBadges,
            // Live activity
            liveStats: liveStats,
            recentSessions: recentSessions, // Already formatted with active session first
            hiddenShortSessions,
            iepPlan: child.iepPlan || null,
        };

        res.json(progressData);

    } catch (error) {
        console.error("ERROR: Failed to fetch child's progress:", error);
        res.status(500).json({ message: "Could not fetch child's progress." });
    }
});

// Get a child's growth check history for parent dashboard
router.get('/child/:childId/growth-history', isAuthenticated, isParent, logRecordAccess('assessment_results', 'parental_right_of_access', { getStudentId: req => req.params.childId }), async (req, res) => {
    const parentId = req.user._id;
    const { childId } = req.params;

    try {
        const parent = await User.findById(parentId);
        if (!parent || !parent.children.some(child => child._id.toString() === childId)) {
            return res.status(403).json({ message: "Forbidden: You are not authorized to view this child's data." });
        }

        const child = await User.findById(childId).lean();
        if (!child) {
            return res.status(404).json({ message: "Child not found." });
        }

        const growthHistory = child.learningProfile?.growthCheckHistory || [];
        const currentTheta = child.learningProfile?.currentTheta || 0;

        // Calculate growth trajectory
        let totalGrowth = 0;
        let checksCompleted = growthHistory.length;
        if (checksCompleted > 0) {
            const firstTheta = growthHistory[0].previousTheta || 0;
            const latestTheta = growthHistory[checksCompleted - 1].newTheta || currentTheta;
            totalGrowth = latestTheta - firstTheta;
        }

        // Format growth status into parent-friendly messages
        const statusMessages = {
            'significant-growth': 'Great Progress!',
            'some-growth': 'Nice Growth!',
            'stable': 'Holding Steady',
            'review-needed': 'Needs Practice'
        };

        res.json({
            childName: `${child.firstName} ${child.lastName}`,
            currentTheta,
            totalGrowth: Math.round(totalGrowth * 100) / 100,
            checksCompleted,
            history: growthHistory.map(check => ({
                date: check.date,
                thetaChange: check.thetaChange,
                growthStatus: check.growthStatus,
                growthMessage: statusMessages[check.growthStatus] || check.growthStatus,
                accuracy: check.accuracy,
                questionsAnswered: check.questionsAnswered
            }))
        });

    } catch (error) {
        console.error("ERROR: Failed to fetch child's growth history:", error);
        res.status(500).json({ message: "Could not fetch growth history." });
    }
});

// Practice-test results (PreACT / PSAT / SAT / ACT) for ONE linked child.
// Same numbers and Rushed / Unfinished rules as the teacher's Test Prep tab
// (utils/testPrepScores.js), scoped to this child only — no class data.
router.get('/child/:childId/test-prep', isAuthenticated, isParent, logRecordAccess('assessment_results', 'parental_right_of_access', { getStudentId: req => req.params.childId }), async (req, res) => {
    try {
        const child = await verifyParentChildAccess(req.user._id, req.params.childId);
        if (!child) return res.status(403).json({ success: false, message: 'Not authorized to view this child.' });
        const byStudent = await loadTestScores([child._id]);
        res.json({ success: true, exams: buildChildExamList(byStudent.get(String(child._id)) || []) });
    } catch (error) {
        console.error('Error fetching child test-prep results:', error);
        res.status(500).json({ success: false, message: 'Could not load practice-test results.' });
    }
});

// Get parent settings
router.get('/settings', isAuthenticated, isParent, async (req, res) => {
    const parentId = req.user._id;
    try {
        const parent = await User.findById(parentId).select('reportFrequency goalViewPreference parentTone parentLanguage email');
        if (!parent) {
            return res.status(404).json({ message: "Parent not found." });
        }
        res.json({
            reportFrequency: parent.reportFrequency || 'weekly',
            goalViewPreference: parent.goalViewPreference || 'progress',
            parentTone: parent.parentTone || '',
            parentLanguage: normalizeParentLanguage(parent.parentLanguage),
            // Where progress reports go (shown on the Email Reports card).
            email: parent.email || ''
        });
    } catch (error) {
        console.error("ERROR: Failed to fetch parent settings:", error);
        res.status(500).json({ message: "Could not fetch settings." });
    }
});

// Update parent settings
router.put('/settings', isAuthenticated, isParent, async (req, res) => {
    const parentId = req.user._id;
    const { reportFrequency, goalViewPreference, parentTone, parentLanguage } = req.body;

    try {
        const parent = await User.findById(parentId);
        if (!parent) {
            return res.status(404).json({ message: "Parent not found." });
        }

        // Update fields if provided
        if (reportFrequency && !REPORT_FREQUENCIES.includes(reportFrequency)) {
            return res.status(400).json({ message: "Invalid report frequency." });
        }
        if (reportFrequency) parent.reportFrequency = reportFrequency;
        if (goalViewPreference) parent.goalViewPreference = goalViewPreference;
        if (parentTone !== undefined) parent.parentTone = parentTone; // Allow empty string
        // Allowlisted: this value is read into the parent-chat system prompt,
        // so an arbitrary string is an injection vector. Unknown → English.
        if (parentLanguage) parent.parentLanguage = normalizeParentLanguage(parentLanguage);

        await parent.save();

        res.json({
            success: true,
            message: "Settings updated successfully!",
            settings: {
                reportFrequency: parent.reportFrequency,
                goalViewPreference: parent.goalViewPreference,
                parentTone: parent.parentTone,
                parentLanguage: parent.parentLanguage
            }
        });
    } catch (error) {
        console.error("ERROR: Failed to update parent settings:", error);
        res.status(500).json({ message: "Could not update settings." });
    }
});

// =====================================================
// PLACEMENT RESULTS: View child's screener/placement details
// =====================================================
router.get('/child/:childId/placement-results', isAuthenticated, isParent, logRecordAccess('assessment_results', 'parental_right_of_access', { getStudentId: req => req.params.childId }), async (req, res) => {
    try {
        const child = await verifyParentChildAccess(req.user._id, req.params.childId);
        if (!child) return res.status(403).json({ message: 'Not authorized to view this child.' });

        let theta = null, percentile = null;
        if (child.initialPlacement) {
            const match = child.initialPlacement.match(/Theta:\s*([-\d.]+)\s*\((\d+)th percentile\)/);
            if (match) { theta = parseFloat(match[1]); percentile = parseInt(match[2]); }
        }

        const screenerSessions = await ScreenerSession.find({ userId: child._id })
            .sort({ startTime: -1 }).limit(5).lean();

        const growthHistory = child.learningProfile?.growthCheckHistory || [];

        res.json({
            success: true,
            child: { id: child._id, name: `${child.firstName} ${child.lastName}`, gradeLevel: child.gradeLevel, mathCourse: child.mathCourse },
            initialPlacement: {
                completed: child.learningProfile?.assessmentCompleted || false,
                date: child.learningProfile?.assessmentDate,
                theta, percentile,
                raw: child.initialPlacement
            },
            screenerSessions: screenerSessions.map(s => ({
                type: s.mode || 'starting-point',
                startTime: s.startTime,
                endTime: s.endTime,
                questionsAnswered: s.questionCount || 0,
                finalTheta: s.theta,
                completed: !!s.endTime
            })),
            growthHistory: growthHistory.map(g => ({
                date: g.date,
                theta: g.theta,
                growth: g.thetaChange,
                status: g.growthStatus
            }))
        });
    } catch (error) {
        console.error('Error fetching child placement results:', error);
        res.status(500).json({ message: 'Error fetching placement results' });
    }
});

// =====================================================
// LEARNING CURVE: View child's skill progression over time
// =====================================================
router.get('/child/:childId/learning-curve', isAuthenticated, isParent, async (req, res) => {
    try {
        const child = await verifyParentChildAccess(req.user._id, req.params.childId);
        if (!child) return res.status(403).json({ message: 'Not authorized to view this child.' });

        const skillsOverview = [];
        const skillNames = await resolveSkillDisplayNames(Object.keys(child.skillMastery || {}));
        for (const [skillId, skillData] of Object.entries(child.skillMastery || {})) {
            const practiceCount = (skillData.practiceHistory || []).length;
            if (practiceCount === 0) continue;

            const firstTheta = skillData.practiceHistory[0]?.theta || 0;
            const currentTheta = skillData.theta || 0;

            skillsOverview.push({
                skillId,
                displayName: skillNames[skillId],
                currentTheta,
                growth: currentTheta - firstTheta,
                practiceCount,
                masteryScore: skillData.masteryScore || 0,
                status: skillData.status || 'learning',
                lastPracticed: skillData.lastPracticed
            });
        }

        skillsOverview.sort((a, b) => {
            const dateA = a.lastPracticed ? new Date(a.lastPracticed) : new Date(0);
            const dateB = b.lastPracticed ? new Date(b.lastPracticed) : new Date(0);
            return dateB - dateA;
        });

        res.json({
            success: true,
            child: { id: child._id, name: `${child.firstName} ${child.lastName}` },
            skills: skillsOverview,
            totalSkillsPracticed: skillsOverview.length
        });
    } catch (error) {
        console.error('Error fetching child learning curve:', error);
        res.status(500).json({ message: 'Error fetching learning curve data' });
    }
});

// CELERATION: Shelved — no real data to track (uncomment to re-enable)
// router.get('/child/:childId/celeration', ...);

// =====================================================
// LEARNING REPORT: Unified parent-friendly learning report
// Aggregates BKT, FSRS, 4-pillar mastery, sessions, badges,
// and gamification data into a single actionable report.
// =====================================================
router.get('/child/:childId/learning-report', isAuthenticated, isParent, logRecordAccess('progress_data', 'parental_right_of_access', { getStudentId: req => req.params.childId }), async (req, res) => {
    try {
        const child = await verifyParentChildAccess(req.user._id, req.params.childId);
        if (!child) return res.status(403).json({ message: 'Not authorized to view this child.' });

        // The report speaks the PARENT's language (req.user is the parent's record).
        const report = await buildLearningReport(child, { language: req.user.parentLanguage });
        res.json(report);

    } catch (error) {
        console.error('Error generating learning report:', error);
        res.status(500).json({ message: 'Error generating learning report.' });
    }
});

// =====================================================
// LEARNING SUPPORTS
//
// Accommodations a parent asks for, stored separately from iepPlan, which is a
// school-authored legal record only a teacher may write. A school IEP always
// wins on conflict; these fill the gaps it leaves. See utils/promptHelpers.js
// for how precedence is applied to the tutor prompt.
// =====================================================


router.get('/child/:childId/supports', isAuthenticated, isParent,
    logRecordAccess('learning_profile', 'parental_right_of_access', { getStudentId: req => req.params.childId }),
    async (req, res) => {
        try {
            const child = await verifyParentChildAccess(req.user._id, req.params.childId);
            if (!child) return res.status(403).json({ message: 'Not authorized to view this child.' });

            const family = child.learningProfile?.familySupports || {};
            const iepAccom = child.iepPlan?.accommodations || {};

            // Report which switches the school already owns so the UI can lock
            // them rather than letting a parent think they changed something.
            const supports = readFamilySupports(family);
            const locked = lockedBySchool(child.iepPlan);

            res.json({
                success: true,
                childName: child.firstName,
                supports,
                lockedBySchool: locked,
                hasSchoolIep: Object.values(iepAccom).some(v => v === true),
                note: family.note || '',
                updatedAt: family.updatedAt || null
            });
        } catch (error) {
            console.error('Error fetching learning supports:', error);
            res.status(500).json({ message: 'Could not load learning supports.' });
        }
    });

router.put('/child/:childId/supports', isAuthenticated, isParent,
    logRecordAccess('learning_profile', 'parental_right_of_access', {
        getStudentId: req => req.params.childId,
        accessType: 'modify'   // a write, not a read — keep the audit trail honest
    }),
    async (req, res) => {
        try {
            const child = await verifyParentChildAccess(req.user._id, req.params.childId);
            if (!child) return res.status(403).json({ message: 'Not authorized to update this child.' });

            const student = await User.findById(req.params.childId);
            if (!student) return res.status(404).json({ message: 'Child not found.' });

            if (!student.learningProfile) student.learningProfile = {};
            if (!student.learningProfile.familySupports) student.learningProfile.familySupports = {};
            const target = student.learningProfile.familySupports;

            // Whitelisted update — see utils/familySupports.js. A parent
            // cannot reach iepPlan or anything else on the user document here.
            applyFamilySupportsUpdate(target, req.body, { updatedBy: req.user._id });

            student.markModified('learningProfile.familySupports');
            await student.save();

            const supports = readFamilySupports(target);

            res.json({ success: true, supports, note: target.note || '', updatedAt: target.updatedAt });
        } catch (error) {
            console.error('Error updating learning supports:', error);
            res.status(500).json({ message: 'Could not save learning supports.' });
        }
    });

module.exports = router;