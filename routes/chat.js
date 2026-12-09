// routes/chat.js

const { practiceTestKeyForCourse } = require('../utils/practiceTests');
const { getEffectiveAISettings } = require('../utils/effectiveAISettings');
const { shouldCountTutoringTime } = require('../utils/tutoringTimeEligibility');
const express = require('express');
const router = express.Router();
const log = require('../utils/logger');
const logger = log.child({ service: 'chat-service' });
const { isAuthenticated } = require('../middleware/auth');
const { promptInjectionFilter, tutorVoiceId } = require('../middleware/promptInjection');
const { userHasRole } = require('../utils/roleQuery');
const { shouldCannedBlock } = require('../utils/contentFilter');

// Pipeline internals for the response: admins who ask with ?debug=1 only.
function debugPipelinePayload(req, pipelineResult) {
    return req?.query?.debug === '1' && userHasRole(req.user, 'admin') && pipelineResult?._pipeline
        ? { _pipeline: pipelineResult._pipeline }
        : {};
}
const { hasActiveBadge } = require('../utils/masteryGuard');
const { sendSafetyConcernAlert } = require('../utils/emailService');
const mongoose = require('mongoose');
const User = require('../models/user');
const Conversation = require('../models/conversation');
const { isSessionStale, touchSession } = require('../utils/sessionWindow');
const { getLoginSessionId, isForeignLoginSession, claimLoginSession } = require('../utils/loginSession');
const { resolveCourseConversation, courseEnteredThisLogin, isCourseConversation } = require('../utils/courseConversation');
const Curriculum = require('../models/curriculum');
const StudentUpload = require('../models/studentUpload');
const Skill = require('../models/skill');
const { generateSystemPrompt, buildSystemPrompt } = require('../utils/prompt');
const { callLLM, callLLMStream } = require("../utils/llmGateway");
// Outbound PII (PII_STRIP_OUTBOUND): every direct callLLM* on a student-facing
// path passes an anonContext so the choke point can strip the student's name,
// and every reply is rehydrated before it is streamed, persisted, or returned.
// Flag off → all three helpers are pass-throughs.
const { createAnonymizationContext, createStreamRehydrator, rehydrateResponse, outboundPiiStripEnabled } = require('../utils/piiAnonymizer');
const piiStripOn = () => outboundPiiStripEnabled();
const withAnonContext = (user, options) => ({ ...options, anonContext: createAnonymizationContext(user) });
const rehydrateFor = (user, text) =>
    (text && piiStripOn()) ? rehydrateResponse(text, user?.firstName || 'Student') : text;
const { createPerUserLock } = require("../utils/perUserLock");
const { createKeepalive } = require('../utils/sseKeepalive');
const TUTOR_CONFIG = require('../utils/tutorConfig');
const { generateParentTeacherPrompt } = require('../utils/parentConferencePrompt');
const BRAND_CONFIG = require('../utils/brand');
const axios = require('axios');
const { getTutorsToUnlock } = require('../utils/unlockTutors');
const { parseAIDrawingCommands } = require('../utils/aiDrawingTools');
const { parseVisualTeaching } = require('../utils/visualTeachingParser');
const { enforceVisualTeaching } = require('../utils/visualCommandEnforcer');
const { injectFewShotExamples } = require('../utils/visualCommandExamples');
const { detectAndFetchResource, detectResourceMention } = require('../utils/resourceDetector');
const { getActiveAssignments, renderTeacherResourceSection, pickAssignmentOffer } = require('../utils/teacherAssignments');
const { getStudentScope } = require('../utils/resourceVisibility');
const GradingResult = require('../models/gradingResult');
const { updateFluencyTracking, evaluateResponseTime, calculateAdaptiveTimeLimit } = require('../utils/adaptiveFluency');
const { processAIResponse } = require('../utils/chatBoardParser');
const ScreenerSession = require('../models/screenerSession');
const { needsAssessment } = require('../services/chatService');
const { computeNudges, NUDGE_TYPES } = require('../utils/userNudges');
const { buildSmartQueue } = require('../utils/smartReviewQueue');
const { studentLabel } = require('../utils/studentLabels');
const { detectGrowthCheckAcceptance, detectStartingPointAcceptance } = require('../utils/growthCheckIntent');
const { buildDebriefInstruction, fallbackDebriefText } = require('../utils/growthSummary');
const { normalizeWarmupResults, buildWarmupDebriefInstruction, fallbackWarmupDebriefText, missedProblemsBlock } = require('../utils/reviewWarmupDebrief');
const { buildCourseSystemPrompt, buildActPracticeGuidance, buildCourseGreetingInstruction, loadCourseContext, calculateOverallProgress } = require('../utils/coursePrompt');
// Performance optimizations
const contextCache = require('../utils/contextCache');
const { buildSystemPrompt: buildCompressedPrompt, determineTier, calculateXpBoostFactor } = require('../utils/promptCompressor');
const { processMathMessage, verifyAnswer } = require('../utils/mathSolver');
const { filterAnswerKeyResponse, WORKSHEET_GUARD_INSTRUCTION, CHECK_WORK_GUARD } = require('../utils/worksheetGuard');
const { checkReadingLevel, buildSimplificationPrompt } = require('../utils/readability');

// Tutoring pipeline (observe → diagnose → decide → generate → verify → persist)
const { runPipeline, verify: pipelineVerify } = require('../utils/pipeline');
const { sanitizeSourceRef } = require('../utils/pipeline/boardLedger');
const { observe: preClassifyMessage, MESSAGE_TYPES: OBSERVE_MSG_TYPES } = require('../utils/pipeline/observe');
const { initializeLessonPhase, transitionPhase, PHASES } = require('../utils/lessonPhaseManager');
const { evaluatePhaseAdvancement, updatePhaseTracker } = require('../utils/phaseEvidenceEvaluator');
const { selectWarmupSkill } = require('../utils/prerequisiteMapper');
const TutorPlan = require('../models/tutorPlan');
const { generateSessionOpener, generateReentryPrompt, shouldOverrideTopic, getRecentGreetings } = require('../utils/sessionOpener');

// File upload support (consolidated from chatWithFile.js)
const multer = require('multer');
const path = require('path');
const fs = require('fs').promises;
const fsSync = require('fs');
const sharp = require('sharp');
const pdfOcr = require('../utils/pdfOcr');
const { validateUpload, uploadRateLimiter } = require('../middleware/uploadSecurity');
const { applyWorksheetGuard, isCheckWorkIntent } = require('../utils/worksheetGuard');
const { UPLOAD_CONTEXT_REMINDER, WORKSHEET_REATTACH_REMINDER } = require('../utils/visualCapabilities');
const { isImageStillActive, buildImageDataUrl, downscaleToDataUrl, findWorksheetInMessages, referencesWorksheet } = require('../utils/activeWorksheetImage');
const { figureVisionBlocks } = require('../utils/pdfFigures');
const { rescueTurnMessages } = require('../utils/pipeline/turnRescue');
const { verifyStudentWork } = require('../utils/pipeline/checkWorkVerifier');

// When a student shares their work and asks to be checked, nudge the tutor to
// engage the ACTUAL steps — WITHOUT biasing toward finding an error. Telling a
// correct student they made a mistake is worse than missing one, so the default
// posture is "assume correct unless certain." Used when no independent verdict
// is available (PDF work, or the verifier came back uncertain). Never reveals
// the answer. `isCheckWorkIntent` lives in utils/worksheetGuard.js (imported
// below) so it can be unit-tested alongside the other worksheet/answer-key
// detectors.
const CHECK_WORK_GUIDANCE = "\n\n[CHECK MY WORK: The student shared their OWN worked solution and asked you to check it. Actually READ their steps and re-derive the math yourself before judging. If the image shows several problems, check EVERY problem they attempted, in order — not just the first one — and give feedback on each. Checking their work and telling them what is right or wrong is NOT giving answers. If it's correct, say so and name specifically what they did right — do NOT invent a mistake. Only point out an error if you are CERTAIN of the specific wrong step AND its corrected value; a correct negative result (e.g. 4−5=−1), an equivalent form (0.5=1/2), or multiple valid roots (x=2 or x=3) are NOT mistakes. If you're unsure whether something is wrong, ask a clarifying question rather than asserting an error. Do NOT ask them to re-explain the problem from scratch, do NOT solve problems they left blank, and do NOT simply give the answer.]";

// Build the check-work guidance from an independent verification verdict (see
// utils/pipeline/checkWorkVerifier). When the verdict is trustworthy we hand
// Maya ground truth so she affirms correct work instead of fabricating an error;
// otherwise we fall back to the conservative CHECK_WORK_GUIDANCE above.
//
// A multi-problem sheet gets the whole per-problem breakdown. The old single
// verdict ("guide the student to THAT step with ONE question") is what made a
// completed homework sheet come back as feedback on one problem.
function buildCheckWorkSuffix(verdict) {
    if (!verdict) return CHECK_WORK_GUIDANCE;
    const problems = Array.isArray(verdict.problems) ? verdict.problems : [];
    if (problems.length > 1) return buildSheetCheckSuffix(problems);
    if (verdict.verdict === 'uncertain') return CHECK_WORK_GUIDANCE;
    if (verdict.verdict === 'correct') {
        const right = verdict.whatIsRight ? ` Specifically correct: ${verdict.whatIsRight}` : '';
        return `\n\n[CHECK MY WORK — INDEPENDENTLY VERIFIED CORRECT: A separate check confirms the student's work is correct.${right} Affirm it warmly and name specifically what they did right. Do NOT invent or imply any mistake. You may offer an optional next step, but do not manufacture a problem.]`;
    }
    if (verdict.verdict === 'has_error') {
        const should = verdict.correctedValue ? ` (it should be ${verdict.correctedValue})` : '';
        return `\n\n[CHECK MY WORK — INDEPENDENTLY VERIFIED ERROR: A separate check found a specific error at this step: "${verdict.errorStep}"${should}. Guide the student to THAT step with ONE Socratic question. Do NOT reveal the corrected value outright — let them fix it. Affirm the steps that were correct.]`;
    }
    return CHECK_WORK_GUIDANCE;
}

function buildSheetCheckSuffix(problems) {
    const lines = problems.map(p => {
        const ans = p.studentAnswer ? ` (student wrote: ${p.studentAnswer})` : '';
        switch (p.status) {
            case 'correct':
                return `- #${p.label}: VERIFIED CORRECT${ans}.${p.whatIsRight ? ` What's right: ${p.whatIsRight}` : ''}`;
            case 'has_error': {
                const should = p.correctedValue ? ` (it should be ${p.correctedValue} — do NOT say this value)` : '';
                return `- #${p.label}: VERIFIED ERROR${ans} at the step "${p.errorStep}"${should}.${p.whatIsRight ? ` What's right: ${p.whatIsRight}` : ''}`;
            }
            case 'blank':
                return `- #${p.label}: BLANK — not attempted. Do NOT solve it; just note it's left to do.`;
            default: {
                // The read-then-grade pipeline says how it read the problem;
                // an unsure reading is confirmed with the student, not graded.
                const readAs = p.readAs ? ` I read the problem as "${p.readAs}".` : '';
                const ask = p.reading === 'unconfirmed' || (p.evidence || []).includes('reading:unconfirmed')
                    ? ' The handwriting may have been misread: quote exactly what you read for their answer and ask them to confirm THAT, before judging.'
                    : " The reading is clear but the check did not settle it. Say so plainly, name the ONE thing you would need to settle it (the figure's labels, a missing step, which theorem they used), and ask for that — not a bare \"did I read this right?\". Never assert an error.";
                return `- #${p.label}: COULD NOT VERIFY${ans}.${readAs}${ask}`;
            }
        }
    });
    const attempted = problems.filter(p => p.status !== 'blank');
    const correct = problems.filter(p => p.status === 'correct').length;
    return `\n\n[CHECK MY WORK — WHOLE SHEET, INDEPENDENTLY CHECKED: The student asked you to check their completed sheet. Give feedback on EVERY problem below, in this order — do not stop after the first one, and do NOT ask which problem they want to start with. Checking their work and saying what is right or wrong is NOT giving answers.
${lines.join('\n')}
Verified: ${correct} of ${attempted.length} attempted problems correct.
FORMAT: open with a one-line summary that gives the three counts — how many are correct, how many need another look, how many you could not check — and they must match the lines below. Then one short line per problem, labeled by its number, and EVERY line starts with its verdict so the student never has to infer it: ✅ "Correct" with a few specific words on what they did right (for a multi-part answer, name each value they found); 🔍 "Check this one" for a verified error — name the exact step and ask ONE pointed question that leads them to the fix; ❓ "Couldn't check" — say what you read and the one specific thing you need. Close by inviting them to rework the 🔍 problems and send them back. Keep each line to one or two sentences.
RULES: never state the corrected value or final answer for a 🔍 problem; never solve a blank problem; do NOT invent a mistake on a verified-correct problem.]`;
}

// Multer disk storage for file uploads (prevents server crashes vs memoryStorage)
const upload = multer({
    storage: multer.diskStorage({
        destination: '/tmp',
        filename: (req, file, cb) => {
            const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
            cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname));
        }
    }),
    limits: { fileSize: 10 * 1024 * 1024 } // 10MB per file
});

// Conditional multer middleware — only processes multipart/form-data requests.
// Regular JSON chat passes through untouched.
const conditionalUpload = (req, res, next) => {
    if (req.is('multipart/form-data')) {
        upload.any()(req, res, (err) => {
            if (err) {
                if (err.code === 'LIMIT_FILE_SIZE') {
                    return res.status(413).json({ message: 'File too large (max 10MB per file).' });
                }
                return res.status(400).json({ message: `Upload error: ${err.message}` });
            }
            next();
        });
    } else {
        next();
    }
};

// Conditional upload validation — only runs when files are present
const conditionalValidation = (req, res, next) => {
    if (req.files && req.files.length > 0) {
        validateUpload(req, res, next);
    } else {
        next();
    }
};

const PRIMARY_CHAT_MODEL = process.env.TUTOR_MODEL || 'gpt-4o-mini'; // the tutor model — same knob as pipeline/generate.js
const MAX_MESSAGE_LENGTH = 2000;

// Validate an IANA timezone string by asking Intl whether it can format
// against it. Rejects garbage strings like "MyTimezone" without an allowlist.
function isValidIanaTimezone(tz) {
    if (!tz || typeof tz !== 'string') return false;
    try {
        new Intl.DateTimeFormat('en-CA', { timeZone: tz });
        return true;
    } catch (_) {
        return false;
    }
}
const MAX_HISTORY_LENGTH_FOR_AI = 100; // Increased from 40 — GPT-4o-mini has 128K context, 40 was causing context loss

// Per-user request lock to prevent concurrent chat processing (race condition fix).
// If user A sends message 1 and message 2 before message 1 finishes saving,
// message 2 waits until message 1 completes to prevent data loss.
// Behavior is unchanged from the inline implementation this replaces: acquire
// chains onto the user's previous turn, and the periodic sweep evicts only
// entries idle for 10+ minutes rather than clearing the map (which would drop
// locks for in-flight requests). It now lives in utils/perUserLock.js so
// routes/courseChat.js shares it instead of keeping a copy that can drift — the
// copy there still had the unfixed `.clear()`.
const userChatLock = createPerUserLock();
function acquireUserLock(userId) {
    return userChatLock.acquire(userId);
}

/**
 * Extract a student's answer from their chat message.
 * Returns the answer value as a string, or null if the message doesn't look like an answer.
 * Handles: "7", "-3", "x = 7", "3/4", "the answer is 7", "I got 3.5", etc.
 */
function extractStudentAnswer(message) {
    const text = message.trim();

    // Skip long messages - answers are short
    if (text.length > 100) return null;

    // Pattern: "x = 7" or "y = -3.5" (variable assignment)
    const varAssignment = text.match(/^[a-z]\s*=\s*(-?\d+\.?\d*(?:\/\d+)?)/i);
    if (varAssignment) return varAssignment[1];

    // Pattern: just a number "-7", "3.5", "42"
    const justNumber = text.match(/^(-?\d+\.?\d*)$/);
    if (justNumber) return justNumber[1];

    // Pattern: a fraction "3/4" or "-1/2"
    const fraction = text.match(/^(-?\d+\s*\/\s*\d+)$/);
    if (fraction) return fraction[1].replace(/\s/g, '');

    // Pattern: number embedded in short answer phrase
    // "the answer is 7", "I got 3.5", "it's -2", "equals 7", "i think 5", "its 12"
    const answerPhrase = text.match(/(?:answer\s+is|i\s+got|it'?s|equals?|i\s+think)\s*(-?\d+\.?\d*(?:\s*\/\s*\d+)?)/i);
    if (answerPhrase) return answerPhrase[1].replace(/\s/g, '');

    return null;
}

/**
 * Detect problem context type from student message for transfer pillar tracking.
 * Returns a context category or null if undetectable.
 */
function detectProblemContext(message) {
    if (!message || typeof message !== 'string') return null;
    const lower = message.toLowerCase();
    if (/\b(word problem|story|scenario|real.?world|application)\b/.test(lower)) return 'word-problem';
    if (/\b(graph|plot|chart|coordinate|axis|slope)\b/.test(lower)) return 'graphical';
    if (/\b(draw|picture|diagram|model|visual)\b/.test(lower)) return 'visual';
    if (/\d+\s*[+\-*/÷×^=<>]\s*\d+/.test(message)) return 'numeric';
    if (/\b(explain|why|how|what does|prove|show that)\b/.test(lower)) return 'conceptual';
    return 'numeric'; // Default: most math interactions are numeric
}

// The main student turn. Extracted from the inline POST handler so that
// POST /api/student-moves (routes/studentMoves.js) can DELEGATE here and
// reuse the exact same per-user lock (acquireUserLock) + tutoring pipeline
// (runPipeline) instead of standing up a second, drift-prone copy. A tile
// gesture arrives normalized to a stated step (req.body.message) and rides
// this path identically to a typed message. No behavior change for /api/chat:
// the router mounts this with the same middleware chain below.
// See docs/BOARD_STUDENT_MOVES_INTEGRATION.md.
async function runStudentTurn(req, res) {
    const { message, role, childId, responseTime, isGreeting, mastery } = req.body;
    const userId = req.user?._id;

    // Allow empty message for greeting requests, growth-check debriefs, and
    // file uploads (student may upload without typing). The debrief is the
    // tutor talking, not the student — it carries no message by design.
    const hasFiles = req.files && req.files.length > 0;
    const isGrowthDebriefRequest = !!req.body?.growthCheckDebrief;
    const isWarmupDebriefRequest = !!req.body?.reviewWarmupDebrief;
    if (!isGreeting && !isGrowthDebriefRequest && !isWarmupDebriefRequest && !hasFiles && !message) {
        return res.status(400).json({ message: "Message is required." });
    }
    if (message && message.length > MAX_MESSAGE_LENGTH) return res.status(400).json({ message: `Message too long.` });

    // Log response time if provided (from ghost timer)
    if (responseTime) {
        const parsedResponseTime = Number(responseTime);
        if (!isNaN(parsedResponseTime)) {
            logger.info('Fluency response recorded', { userId, responseTime: parsedResponseTime });
        }
    }

    // Handle parent chat separately
    if (role === 'parent' && childId) {
        return handleParentChat(req, res, userId, childId, message);
    }

    // ========== GREETING MODE: AI initiates conversation ==========
    // When isGreeting is true, we build a context-rich "introduction" message
    // that the user doesn't see, but the AI responds to naturally
    if (isGreeting) {
        return handleGreetingRequest(req, res, userId);
    }

    // ========== GROWTH CHECK DEBRIEF: the tutor closes the loop ==========
    // The student just finished a Growth Check in the FloatingScreener and the
    // client is asking for the wrap-up. Not a student message — no lock, no
    // pipeline, no XP; just the tutor delivering the result they were promised
    // ("come back here when you're done").
    if (isGrowthDebriefRequest) {
        return handleGrowthCheckDebrief(req, res, userId);
    }

    // ========== REVIEW WARM-UP DEBRIEF: same shape, smaller moment ==========
    // The spaced-review warm-up runs in the FloatingReview widget, outside the
    // transcript, and used to end on a results card and silence from the tutor
    // who had just offered it. The client asks for the wrap-up on hand-back.
    if (isWarmupDebriefRequest) {
        return handleReviewWarmupDebrief(req, res, userId);
    }

    // Acquire per-user lock to prevent concurrent message processing
    // This ensures messages are saved sequentially, preventing data loss
    const releaseLock = await acquireUserLock(userId);

    try { // Lock-guarded block — finally releases lock at end

    // SAFETY FILTER: Block inappropriate content
    // Violence / self-harm words are deliberately NOT here. "I want to kill
    // myself" or "a kid brought a gun to school" is a disclosure, not off-topic
    // content — it must reach the pipeline, whose prompt answers with empathy
    // and emits <SAFETY_CONCERN>, which persist turns into sendSafetyConcernAlert.
    // A canned "that topic isn't appropriate" here swallowed the disclosure and
    // the alert never fired.
    // Keyword block — but a disclosure of harm ALWAYS reaches the tutor, whose
    // prompt answers with care and emits <SAFETY_CONCERN> → the safety alert.
    // See utils/contentFilter.js for why (abuse disclosures were swallowed).
    const messageClean = message.toLowerCase();
    const containsInappropriate = shouldCannedBlock(message);

    if (containsInappropriate) {
        logger.warn('Safety filter triggered', { userId, messagePreview: message.substring(0, 50) });
        return res.json({
            text: "I'm here to help you learn math in a safe, respectful way. That topic isn't appropriate for our tutoring session. Let's focus on math! What math topic would you like to work on?",
            // No stub XP fields — the client would render them as "0 / 200 XP".
            specialXpAwarded: "",
            voiceId: tutorVoiceId(req.user),
            newlyUnlockedTutors: [],
            drawingSequence: null,
            safetyFilter: true
        });
    }

    // PLACEMENT ASSESSMENT REQUEST DETECTION
    // Students cannot request placement assessments - only teachers/admins/parents can trigger them
    const placementKeywords = [
        /\b(placement|skills?)\s+(test|assessment|exam)\b/i,
        /\btake\s+(a|an|the)?\s*(placement|skills?|initial)?\s*(test|assessment)\b/i,
        /\bneed to take\b.*\b(placement)\s*(test|assessment)\b/i
    ];

    const isPlacementRequest = placementKeywords.some(pattern => pattern.test(messageClean));

    if (isPlacementRequest) {
        logger.info('Placement request detected (declined)', { userId, messagePreview: message.substring(0, 100) });
        const user = await User.findById(userId);

        if (user && user.assessmentCompleted) {
            // Already completed - can't retake
            return res.json({
                text: "You've already done your placement assessment! I'm using those results to give you the right level of problems. If your teacher or parent thinks you need a new assessment, they can request one for you. What would you like to work on?",
                // No XP fields: this reply awards nothing, and `userXp: 0` was
                // applied by the client as real progress — the header flashed
                // "0 / N XP" until the next turn (student audit, 2026-10-15).
                specialXpAwarded: "",
                voiceId: TUTOR_CONFIG[user.selectedTutorId || "default"].cartesiaVoiceId,
                newlyUnlockedTutors: [],
                drawingSequence: null,
                triggerAssessment: false
            });
        }
        // First-time user asking about placement - let normal flow handle it (welcome will offer it)
    }

    // Declared OUTSIDE the try so the catch below can reach it — it used to be
    // `let` inside the try, so any chat error made the catch itself throw
    // ReferenceError at `if (sseKeepalive)`, skipping the graceful SSE error
    // event entirely. (Found by no-undef the day the lint gap was closed.)
    let sseKeepalive = null;
    try {
        const user = await User.findById(userId);
        if (!user) return res.status(404).json({ message: "User not found." });

        // ── Auto-detect timezone ──
        // The browser sends Intl.DateTimeFormat().resolvedOptions().timeZone in
        // req.body.clientTimezone. Persist it on the user doc when it's a valid
        // IANA string and differs from what we have. The streak day-boundary
        // math reads user.timezone in the pipeline's persist stage.
        const clientTimezone = req.body?.clientTimezone;
        if (clientTimezone && typeof clientTimezone === 'string' && isValidIanaTimezone(clientTimezone)
            && user.timezone !== clientTimezone) {
            user.timezone = clientTimezone;
            // No explicit save — the pipeline saves user at the end of the turn.
        }

        // ── Conversation loading ──
        // Mastery mode (badge-earning) uses a separate conversation so regular
        // chat history stays clean. The `mastery` flag comes from the frontend.
        const isMasteryMode = mastery && hasActiveBadge(user);
        // Which sign-in is asking. Minted on first use and stable for the life
        // of the login (passport regenerates the express session on every
        // req.logIn), so it distinguishes "same student, back after a break"
        // from "same student, logged out and back in" — which the idle window
        // alone cannot do. See utils/loginSession.js.
        const loginSessionId = getLoginSessionId(req);
        let activeConversation;
        // True when this turn abandoned an existing conversation and started a
        // fresh one (idle past the session window, or it was closed out). The
        // browser needs to hear about it: a tab left open across the gap still
        // shows the old transcript and the old board, and would silently paint
        // this turn on top of work that belongs to a session that has ended.
        let sessionRolled = false;
        // The closure beat (owner, 2026-07-29): when a session rolls, the
        // student gets a small "last time" recap card instead of their work
        // silently vanishing. Built from the conversation being closed out.
        let sessionRecap = null;

        if (isMasteryMode) {
            // Load existing mastery conversation
            if (user.activeMasteryConversationId) {
                activeConversation = await Conversation.findById(user.activeMasteryConversationId);
            }
            if (!activeConversation || !activeConversation.isActive || !activeConversation.isMastery
                || isSessionStale(activeConversation)
                || isForeignLoginSession(activeConversation, loginSessionId)) {
                if (activeConversation) sessionRolled = true;
                const activeBadge = user.masteryProgress.activeBadge;
                activeConversation = new Conversation({
                    userId: user._id,
                    messages: [],
                    isMastery: true,
                    masteryBadgeId: activeBadge.badgeId,
                    masterySkillId: activeBadge.skillId,
                    conversationName: `${activeBadge.badgeName} - ${activeBadge.tier}`,
                    loginSessionId,
                });
                user.activeMasteryConversationId = activeConversation._id;
                await user.save();
            }
        } else {
            // Regular chat mode
            if (user.activeConversationId) {
                activeConversation = await Conversation.findById(user.activeConversationId);
            }
            // Create new conversation if: no conversation, inactive, a mastery
            // conversation, the last one went idle past the session window, OR
            // it belongs to a previous login (rule 2 — a new sign-in must not
            // resume the old transcript, however recently it was active).
            if (!activeConversation || !activeConversation.isActive || activeConversation.isMastery
                || isSessionStale(activeConversation)
                || isForeignLoginSession(activeConversation, loginSessionId)) {
                if (activeConversation) {
                    sessionRolled = true;
                    const { sessionRecapOf } = require('../utils/activeConversation');
                    sessionRecap = sessionRecapOf(activeConversation);
                }
                // IMPROVED: End the old session properly before creating a new one
                if (activeConversation && activeConversation.isActive && activeConversation.messages.length > 0) {
                    try {
                        const { generateSessionSummary: generateAISummary, detectTopic } = require('../utils/activitySummarizer');
                        activeConversation.currentTopic = activeConversation.currentTopic || detectTopic(activeConversation.messages);
                        const studentName = `${user.firstName} ${user.lastName}`;
                        try {
                            const aiSummary = await generateAISummary(activeConversation, studentName);
                            activeConversation.summary = aiSummary;
                        } catch (summaryError) {
                            activeConversation.summary = `${studentName} worked on ${activeConversation.currentTopic || 'mathematics'} for ${activeConversation.activeMinutes || 0} minutes.`;
                        }
                        activeConversation.isActive = false;
                        await activeConversation.save();
                        logger.info('Auto-ended previous session', { conversationId: activeConversation._id, userId: user._id });
                    } catch (endError) {
                        logger.error('Error auto-ending previous session', endError);
                        activeConversation.isActive = false;
                        activeConversation.summary = `Session ended - ${activeConversation.activeMinutes || 0} minutes`;
                        await activeConversation.save();
                    }
                }
                activeConversation = new Conversation({ userId: user._id, messages: [], isMastery: false, loginSessionId });
                user.activeConversationId = activeConversation._id;
                await user.save();
            }
        }

        // Adopt a conversation that predates the login marker (or was opened by
        // a path with no HTTP session, e.g. a voice socket). Claiming rather
        // than rolling means deploy day doesn't discard anyone's live session;
        // the NEXT login sees a marker that doesn't match and rolls properly.
        claimLoginSession(activeConversation, loginSessionId);

        // Mark the session as live NOW. Nothing on the main chat path was writing
        // this field — it only defaulted at creation — so it read as "last active
        // when the conversation was created". That broke two things at once: the
        // staleness check above would roll a busy session 30 minutes after it
        // started, and routes/parent.js already keys its "working right now"
        // indicator off a 30-minute lastActivity window that never moved.
        touchSession(activeConversation);

        // CRITICAL FIX: Validate user message before saving
        // File uploads may have no text message — use a default prompt
        const effectiveMessage = (!message || typeof message !== 'string' || message.trim() === '')
            ? (hasFiles ? 'Can you help me with this?' : null)
            : message;
        if (!effectiveMessage) {
            return res.status(400).json({ message: "Message content is required and cannot be empty." });
        }

        // ── GROWTH CHECK LAUNCH INTERCEPT ──
        // The greeting offers a Growth Check ("want to spend 5 minutes on a
        // quick growth check?"). Without this intercept the LLM happily
        // accepts and invents 2 freeform calculus questions in the chat
        // bubble — which is not a growth check. The real one is a 5-8
        // question IRT assessment served by the FloatingScreener (see
        // public/js/floating-screener.js).
        //
        // When the student explicitly accepts ("yes growth check",
        // "growth check", "let's do the growth check") AND is eligible,
        // we short-circuit the pipeline and tell the client to open the
        // structured assessment UI.
        if (!hasFiles && !isMasteryMode && detectGrowthCheckAcceptance(effectiveMessage)) {
            const eligible = user.assessmentCompleted
                && user.nextGrowthCheckDue
                && new Date(user.nextGrowthCheckDue) <= new Date();

            if (eligible) {
                const tutorReply = "Cool — opening the Growth Check now. Come back here when you're done and we'll pick up where we left off.";
                activeConversation.messages.push({ role: 'user', content: effectiveMessage });
                activeConversation.messages.push({ role: 'assistant', content: tutorReply });
                activeConversation.lastActivity = new Date();
                try {
                    await activeConversation.save();
                } catch (saveErr) {
                    logger.warn('Growth check intercept conversation save failed', { error: saveErr.message });
                }

                logger.info('Growth check acceptance intercepted', { userId });

                const xpForLevelStart = BRAND_CONFIG.cumulativeXpForLevel(user.level);
                const userXpInCurrentLevel = Math.max(0, (user.xp || 0) - xpForLevelStart);
                const tutorVoice = TUTOR_CONFIG[user.selectedTutorId || 'default']?.cartesiaVoiceId || TUTOR_CONFIG.default.cartesiaVoiceId;

                return res.json({
                    text: tutorReply,
                    userXp: userXpInCurrentLevel,
                    userTotalXp: user.xp || 0,
                    userLevel: user.level,
                    xpNeeded: BRAND_CONFIG.xpRequiredForLevel(user.level),
                    specialXpAwarded: "",
                    voiceId: tutorVoice,
                    newlyUnlockedTutors: [],
                    drawingSequence: null,
                    launchAssessment: 'growth-check',
                });
            }
            // Not eligible (no baseline, or just did one) — let the normal
            // pipeline handle it so the AI can explain why naturally.
        }

        // ── STARTING POINT LAUNCH INTERCEPT ──
        // Mirror of the Growth Check intercept above. The greeting (and the
        // mid-session struggle re-mention in utils/prompt.js) offer the
        // Starting Point — the full initial IRT placement assessment served by
        // the FloatingScreener. Without this intercept the LLM would try to
        // improvise placement questions in the chat bubble. When the student
        // explicitly accepts ("let's do the starting point", "take my
        // assessment") AND still needs one, short-circuit and tell the client
        // to open the structured UI — works on desktop and mobile alike,
        // without relying on the sidebar button.
        if (!hasFiles && !isMasteryMode && detectStartingPointAcceptance(effectiveMessage)) {
            const needsStartingPoint = !user.assessmentCompleted
                || (user.assessmentExpiresAt && new Date(user.assessmentExpiresAt) <= new Date());

            if (needsStartingPoint) {
                const tutorReply = "Awesome — opening your Starting Point now. It's not a test you can fail; just answer what you can and I'll take it from there.";
                activeConversation.messages.push({ role: 'user', content: effectiveMessage });
                activeConversation.messages.push({ role: 'assistant', content: tutorReply });
                activeConversation.lastActivity = new Date();
                try {
                    await activeConversation.save();
                } catch (saveErr) {
                    logger.warn('Starting Point intercept conversation save failed', { error: saveErr.message });
                }

                // Mark as offered so the AI doesn't keep re-pitching it.
                if (!user.startingPointOffered) {
                    User.findByIdAndUpdate(userId, {
                        startingPointOffered: true,
                        startingPointOfferedAt: new Date()
                    }).catch(err => logger.warn('Starting Point offered flag update failed', { error: err.message }));
                }

                logger.info('Starting Point acceptance intercepted', { userId });

                const xpForLevelStart = BRAND_CONFIG.cumulativeXpForLevel(user.level);
                const userXpInCurrentLevel = Math.max(0, (user.xp || 0) - xpForLevelStart);
                const tutorVoice = TUTOR_CONFIG[user.selectedTutorId || 'default']?.cartesiaVoiceId || TUTOR_CONFIG.default.cartesiaVoiceId;

                return res.json({
                    text: tutorReply,
                    userXp: userXpInCurrentLevel,
                    userTotalXp: user.xp || 0,
                    userLevel: user.level,
                    xpNeeded: BRAND_CONFIG.xpRequiredForLevel(user.level),
                    specialXpAwarded: "",
                    voiceId: tutorVoice,
                    newlyUnlockedTutors: [],
                    drawingSequence: null,
                    launchAssessment: 'starting-point',
                });
            }
            // Already has a current Starting Point — let the normal pipeline
            // handle it so the AI can respond naturally.
        }

        // ── FILE UPLOAD PROCESSING (consolidated from chatWithFile.js) ──
        // When files are uploaded via multipart/form-data, process them here
        // so all chat goes through one pipeline with one set of guards.
        const uploadedFiles = req.files || [];
        const hasUploadedFiles = uploadedFiles.length > 0;
        // Problem-region selection (spec §5.3–5.4): when the student selects a
        // region of a docked source, the crop arrives as this turn's file and
        // `sourceRef` names where it came from ({uploadId, region} normalized
        // 0–1). Only meaningful alongside an upload; sanitized before use and
        // stamped onto the problem the ledger poses this turn.
        let regionSourceRef = null;
        if (hasUploadedFiles && req.body.sourceRef) {
            try { regionSourceRef = sanitizeSourceRef(JSON.parse(req.body.sourceRef)); }
            catch (_) { regionSourceRef = null; }
        }
        let uploadImageContents = [];
        let uploadPdfTexts = [];
        // Vision blocks for the uploaded PDFs' figures, "[Figure N]"-labeled to
        // match the markers in their text.
        const uploadPdfFigureBlocks = [];
        let combinedMessage = effectiveMessage.trim();
        // Per-file worksheet-continuity payload, index-aligned with uploadedFiles,
        // folded onto the message's `attachments` below so the conversation doc is
        // a self-sufficient source of truth on later turns (no raced out-of-band
        // StudentUpload lookup). PDFs carry OCR text; images carry a downscaled
        // data-URL. Cap the persisted text so a huge worksheet can't bloat the doc.
        const WORKSHEET_ATTACHMENT_TEXT_CAP = 12000;
        const attachmentContinuity = [];

        if (hasUploadedFiles) {
            logger.info('Processing uploaded files', { userId, fileCount: uploadedFiles.length });

            try {
                const fileResults = await Promise.all(uploadedFiles.map(async (file) => {
                    logger.debug('Processing file', { filename: file.originalname, mimetype: file.mimetype });

                    if (file.mimetype === 'application/pdf') {
                        const fileBuffer = fsSync.readFileSync(file.path);
                        // withFigures: the worksheet's diagrams come back as
                        // images the tutor can see, not as CDN links that die
                        // with the Mathpix delete (utils/pdfFigures.js).
                        const { text: extractedText, figures } = await pdfOcr(fileBuffer, file.originalname, { withFigures: true });
                        if (extractedText && extractedText.trim()) {
                            logger.debug('PDF text extracted', { filename: file.originalname, charCount: extractedText.length, figures: figures.filter(Boolean).length });
                            return { type: 'pdf', filename: file.originalname, text: extractedText, figures };
                        }
                        return { type: 'pdf', filename: file.originalname, text: `[Could not extract text from ${file.originalname}]`, figures: [] };
                    } else {
                        let fileBuffer = fsSync.readFileSync(file.path);
                        try {
                            fileBuffer = await sharp(fileBuffer).rotate().withMetadata({}).toBuffer();
                        } catch (stripErr) {
                            logger.warn('EXIF strip failed', { error: stripErr.message });
                        }
                        const base64 = fileBuffer.toString('base64');
                        // Compact durable copy persisted on the message for cross-turn
                        // vision re-thread (survives ephemeral-disk loss). Best-effort.
                        const durableDataUrl = await downscaleToDataUrl(fileBuffer);
                        return {
                            type: 'image',
                            content: { type: "image_url", image_url: { url: `data:${file.mimetype};base64,${base64}`, detail: "high" } },
                            durableDataUrl
                        };
                    }
                }));

                fileResults.forEach((result, index) => {
                    if (result.type === 'pdf') {
                        uploadPdfTexts.push({ filename: result.filename, text: result.text });
                        uploadPdfFigureBlocks.push(...figureVisionBlocks(result.figures));
                        const text = (result.text || '').slice(0, WORKSHEET_ATTACHMENT_TEXT_CAP);
                        // Figures keep their slots ('' for a failed fetch) so
                        // index i stays "[Figure i+1]" on later turns.
                        const figures = (result.figures || []).map(f => f || '');
                        attachmentContinuity[index] = {
                            ...(text.trim() ? { extractedText: text } : {}),
                            ...(figures.some(Boolean) ? { figures } : {}),
                        };
                    } else {
                        uploadImageContents.push(result.content);
                        attachmentContinuity[index] = result.durableDataUrl ? { imageData: result.durableDataUrl } : {};
                    }
                });
            } catch (processingError) {
                logger.error('File processing error', { error: processingError.message });
                uploadedFiles.forEach(f => { if (f.path) try { fsSync.unlinkSync(f.path); } catch(e) {} });
                return res.status(500).json({
                    message: `Failed to process files: ${processingError.message}`,
                    error: 'FILE_PROCESSING_ERROR'
                });
            }

            // Append PDF text to the message
            if (uploadPdfTexts.length > 0) {
                const MAX_PDF_CHARS = 12000;
                const pdfContent = uploadPdfTexts.map(({ filename, text }) => {
                    if (text.length > MAX_PDF_CHARS) {
                        return `[Content from ${filename} — showing first ${MAX_PDF_CHARS} of ${text.length} characters]\n${text.substring(0, MAX_PDF_CHARS)}\n\n[... content truncated. Ask the student which section or problem they need help with if the relevant content may be in the truncated portion.]`;
                    }
                    return `[Content from ${filename}]\n${text}`;
                }).join('\n\n');
                combinedMessage = `${combinedMessage}\n\n${pdfContent}`;
            }

            logger.info('Files prepared for AI', { imageCount: uploadImageContents.length, pdfCount: uploadPdfTexts.length });
        }

        // Pre-generate a StudentUpload _id per uploaded file so we can record the
        // attachment on the user message NOW, then save the StudentUpload with that
        // same _id in the deferred/fire-and-forget block below. This lets the
        // transcript re-render the file on history reload (and click back to it)
        // via /api/student/uploads/:id/file — not just show it in the compose tray.
        const attachmentMeta = uploadedFiles.map((file, index) => ({
            uploadId: new mongoose.Types.ObjectId(),
            fileType: file.mimetype === 'application/pdf' ? 'pdf' : 'image',
            mimeType: file.mimetype,
            // Server-only continuity payload (stripped before reaching the client).
            ...(attachmentContinuity[index] || {})
        }));

        activeConversation.messages.push({
            role: 'user',
            content: combinedMessage,
            timestamp: new Date(),
            responseTime: responseTime || null,
            ...(attachmentMeta.length > 0 ? { attachments: attachmentMeta } : {})
        });

        const selectedTutorKey = user.selectedTutorId && TUTOR_CONFIG[user.selectedTutorId] ? user.selectedTutorId : "default";
        const currentTutor = TUTOR_CONFIG[selectedTutorKey];
        const studentProfileForPrompt = user.toObject();

        // PERFORMANCE OPTIMIZATION: Parallel fetch of all context data
        // These queries are independent and can run simultaneously
        const contextStartTime = Date.now();

        // Build parallel fetch promises
        const contextPromises = [];

        // A student can have more than one teacher. Resources UNION across all
        // of them (below); curriculum and classAISettings cannot — they are one
        // coherent set of teaching instructions each, and merging two teachers
        // produces contradictions rather than a stricter result. Both resolve to
        // the most recently joined teacher. See pickPrimaryTeacher for why that
        // beats a "strictest wins" merge.
        //
        // Resolved once and shared: the resource lookup needs the same scope,
        // and this is one query for all three.
        const scopePromise = user.teacherId
            ? getStudentScope(user).catch(err => {
                logger.error('Student scope error', { error: err.message });
                // Degrade to the pointer rather than dropping teacher context
                // entirely — a failed lookup should cost the second teacher's
                // materials, not the first teacher's settings.
                return { teacherIds: [user.teacherId], classIds: [], primaryTeacherId: user.teacherId };
            })
            : Promise.resolve({ teacherIds: [], classIds: [], primaryTeacherId: null });

        // 1. Curriculum context (with caching)
        if (user.teacherId) {
            contextPromises.push(
                scopePromise.then(scope => {
                    if (!scope.primaryTeacherId) return null;
                    return contextCache.getOrFetch('curriculum', scope.primaryTeacherId.toString(), async () => {
                        const curriculum = await Curriculum.getActiveCurriculum(scope.primaryTeacherId);
                        if (curriculum && curriculum.autoSyncWithAI) {
                            return curriculum.getAIContext();
                        }
                        return null;
                    });
                }).catch(err => { logger.error('Error fetching curriculum', { error: err.message }); return null; })
            );
        } else {
            contextPromises.push(Promise.resolve(null));
        }

        // 2. Teacher AI settings (with caching)
        if (user.teacherId) {
            contextPromises.push(
                scopePromise.then(scope => {
                    if (!scope.primaryTeacherId) return null;
                    // Teacher defaults + this student's class override (utils/effectiveAISettings).
                    const key = `${scope.primaryTeacherId}:${scope.primaryClassId || '-'}`;
                    return contextCache.getOrFetch('teacherSettings', key, async () => {
                        const eff = await getEffectiveAISettings(user, { scope });
                        return eff.settings || null;
                    });
                }).catch(err => { logger.error('Error fetching teacher settings', { error: err.message }); return null; })
            );
        } else {
            contextPromises.push(Promise.resolve(null));
        }

        // 3. Resource detection
        // The guard stays on user.teacherId: every path that enrolls a student
        // in a class also sets it, so a null there means no teachers at all and
        // there is nothing to look up. The SCOPE inside is the multi-teacher
        // part — it adds the teachers that pointer dropped.
        if (user.teacherId) {
            // Scoped to ALL this student's teachers and the classes they are
            // in: a matched resource has its extracted text injected into the
            // tutor's context, so an unscoped lookup would let a student pull a
            // resource shared with a different class just by naming it — while
            // scoping to user.teacherId alone would hide their second teacher's
            // materials from the tutor entirely.
            contextPromises.push(
                scopePromise
                    .then(scope => detectAndFetchResource(scope.teacherIds, message, scope.classIds))
                    .catch(err => { logger.error('Resource detection error', { error: err.message }); return null; })
            );
        } else {
            logger.debug('No teacherId — skipping resource detection', { userId: user._id });
            contextPromises.push(Promise.resolve(null));
        }

        // 4. Recent uploads
        contextPromises.push(
            StudentUpload.find({ userId: user._id })
                .sort({ uploadedAt: -1 })
                .limit(5)
                .select('originalFilename extractedText uploadedAt fileType')
                .lean()
                .catch(err => { logger.error('Error fetching uploads', { error: err.message }); return []; })
        );

        // 5. Recent grading/analysis results (Show Your Work)
        contextPromises.push(
            GradingResult.find({ userId: user._id })
                .sort({ createdAt: -1 })
                .limit(3)
                .select('problemCount correctCount problems overallFeedback whatWentWell practiceRecommendations createdAt')
                .lean()
                .catch(err => { logger.error('Error fetching grading results', { error: err.message }); return []; })
        );

        // 6. Error pattern tracking (aggregated across recent Show Your Work sessions)
        contextPromises.push(
            GradingResult.getErrorPatterns(user._id, 14)
                .catch(err => { logger.error('Error fetching error patterns', { error: err.message }); return null; })
        );

        // 7. Active worksheet — the doc pinned to THIS conversation, re-injected
        //    at full length every turn so "#3 on the quiz" resolves without the
        //    student re-typing it. On the upload turn we skip the query and use
        //    the freshly extracted text instead (the StudentUpload save is
        //    fire-and-forget and may not have landed yet).
        contextPromises.push(
            hasUploadedFiles
                ? Promise.resolve(null)
                : StudentUpload.findOne({
                        userId: user._id,
                        conversationId: activeConversation._id,
                        fileType: 'pdf',
                        extractedText: { $nin: [null, ''] },
                    })
                    .sort({ uploadedAt: -1 })
                    .select('originalFilename extractedText')
                    .lean()
                    .catch(err => { logger.error('Error fetching active worksheet', { error: err.message }); return null; })
        );

        // 7b. Active worksheet IMAGE — the most recent image uploaded in THIS
        //     conversation. Re-threaded as vision on follow-up turns (within a
        //     TTL) so the tutor keeps SEEING the work, not just a text gloss —
        //     this is what makes upload + "show your work" one conversation.
        //     Skipped on the upload turn itself (the fresh image is already in
        //     context). Only plaintext fields are selected (no decryption).
        contextPromises.push(
            hasUploadedFiles
                ? Promise.resolve(null)
                : StudentUpload.findOne({
                        userId: user._id,
                        conversationId: activeConversation._id,
                        fileType: 'image',
                    })
                    .sort({ uploadedAt: -1 })
                    .select('filePath mimeType uploadedAt fileType imageData')
                    .lean()
                    .catch(err => { logger.error('Error fetching active worksheet image', { error: err.message }); return null; })
        );

        // 9. Work the student's teachers pushed to the tutor (same scope, same
        //    visibility rule as the name-triggered lookup above).
        contextPromises.push(
            user.teacherId
                ? scopePromise
                    .then(scope => getActiveAssignments(user, { scope }))
                    .catch(err => { logger.error('Teacher assignment lookup error', { error: err.message }); return []; })
                : Promise.resolve([])
        );

        // 8. Math verification (runs in parallel with everything else)
        const mathResult = processMathMessage(message);

        // Execute all fetches in parallel
        let [curriculumContext, teacherAISettings, resourceContext, recentUploads, recentGradingResults, errorPatterns, activeWorksheetDoc, activeWorksheetImageDoc, teacherAssignments] = await Promise.all(contextPromises);

        // Log teacher settings if loaded
        if (teacherAISettings) {
            logger.debug('Teacher AI settings loaded', { userId: user._id, calculator: teacherAISettings.calculatorAccess || 'default', scaffolding: teacherAISettings.scaffoldingLevel || 3 });
        }

        // Log resource context resolution
        if (resourceContext) {
            const contentLen = resourceContext.content?.length || 0;
            logger.debug('Resource context resolved', { displayName: resourceContext.displayName, contentLength: contentLen, notFound: !!resourceContext.notFound });
            if (contentLen === 0) {
                logger.warn('Resource context has no content', { displayName: resourceContext.displayName });
            }
        } else {
            logger.debug('No resource context resolved', { messagePreview: message?.substring(0, 60) });
        }

        // FALLBACK: If no uploaded resource was found but the message mentions a resource
        // by name (e.g., "Module 8 Test PRACTICE (A)"), create a stub context so the AI
        // at least knows the student is referencing a specific teacher-assigned resource.
        if (!resourceContext) {
            const resourceMentions = detectResourceMention(message);
            if (resourceMentions.length > 0) {
                resourceContext = {
                    displayName: resourceMentions[0].trim(),
                    description: null,
                    content: null,
                    notFound: true
                };
                logger.debug('Resource mentioned but not in DB — injecting stub', { displayName: resourceContext.displayName });
            }
        }

        // What the free-chat tutor gets: the resource named this turn plus
        // anything a teacher pushed, rendered with category-aware instructions
        // (tests/quizzes → parallel practice only). Replaces a raw JSON dump.
        const teacherResourceSection = renderTeacherResourceSection(resourceContext, teacherAssignments || []);

        // Process uploads into context
        let uploadContext = null;
        if (hasUploadedFiles) {
            // Files uploaded in THIS request — build context from them
            const fileDescriptions = uploadedFiles.map(f => f.originalname).join(', ');
            uploadContext = {
                count: uploadedFiles.length,
                summary: `Student uploaded ${uploadedFiles.length} file(s): ${fileDescriptions}. You CAN see this content — reference it directly.`
            };
            logger.debug('Current upload context', { fileCount: uploadedFiles.length, files: fileDescriptions });
        } else if (recentUploads && recentUploads.length > 0) {
            const uploadsSummary = recentUploads.map((upload, idx) => {
                const daysAgo = Math.floor((Date.now() - new Date(upload.uploadedAt)) / (1000 * 60 * 60 * 24));
                const timeStr = daysAgo === 0 ? 'today' : daysAgo === 1 ? 'yesterday' : `${daysAgo} days ago`;
                const textExcerpt = upload.extractedText ?
                    upload.extractedText.substring(0, 1500) + (upload.extractedText.length > 1500 ? '...' : '') : '';
                return `${idx + 1}. "${upload.originalFilename}" (${upload.fileType}, uploaded ${timeStr})${textExcerpt ? `\n   Content excerpt: "${textExcerpt}"` : ''}`;
            }).join('\n');

            uploadContext = { count: recentUploads.length, summary: uploadsSummary };
            logger.debug('Injected recent uploads into AI context', { count: recentUploads.length });
        }

        // Reliable worksheet continuity, sourced from the conversation's OWN
        // messages — committed with the conversation on the upload turn and
        // reloaded every turn. Preferred over the out-of-band StudentUpload
        // lookups (activeWorksheetDoc / activeWorksheetImageDoc), which are
        // written fire-and-forget and can lose the race with a fast follow-up
        // turn (the "I can see it" → "type it out" bug). Those lookups remain a
        // fallback for conversations whose messages predate this field.
        const msgWorksheet = findWorksheetInMessages(activeConversation.messages);

        // Pin the active worksheet (full text) for every-turn injection. On the
        // upload turn the text is in memory (uploadPdfTexts); on later turns it
        // comes from the message-embedded copy (reliable) or, failing that, the
        // conversation-scoped StudentUpload. This is distinct from the truncated
        // cross-session "recent uploads" excerpt — it's the doc the student is
        // actively working from, kept salient so the tutor never asks them to
        // re-share a problem it already has.
        let activeWorksheet = null;
        let activeWorksheetSource = null;
        const WORKSHEET_MAX_CHARS = 12000;
        if (uploadPdfTexts.length > 0) {
            const w = uploadPdfTexts[uploadPdfTexts.length - 1];
            if (w && w.text && w.text.trim()) {
                activeWorksheet = { filename: w.filename, text: w.text };
                activeWorksheetSource = 'current-upload';
            }
        } else if (msgWorksheet.text) {
            activeWorksheet = { filename: (activeWorksheetDoc && activeWorksheetDoc.originalFilename) || 'your worksheet', text: msgWorksheet.text };
            activeWorksheetSource = 'message-pin';
        } else if (activeWorksheetDoc && activeWorksheetDoc.extractedText) {
            activeWorksheet = { filename: activeWorksheetDoc.originalFilename, text: activeWorksheetDoc.extractedText };
            activeWorksheetSource = 'studentupload-fallback';
        }
        if (activeWorksheet && activeWorksheet.text.length > WORKSHEET_MAX_CHARS) {
            activeWorksheet.text = activeWorksheet.text.slice(0, WORKSHEET_MAX_CHARS) + '\n[... worksheet truncated — ask which section if the relevant problem may be below]';
        }
        if (activeWorksheet) {
            logger.debug('Pinned active worksheet to prompt', { filename: activeWorksheet.filename, chars: activeWorksheet.text.length, source: activeWorksheetSource });
        }

        // Pin the active worksheet IMAGE for vision re-injection on follow-up
        // turns (within its TTL). Prefer the message-embedded downscaled copy
        // (reliable, race-free); fall back to the out-of-band StudentUpload doc
        // for older conversations. Gated by a flag so the per-turn vision cost
        // can be disabled. Best-effort — a missing copy yields null and we
        // silently fall back to text-only continuity.
        let activeWorksheetImageUrl = null;
        const worksheetVisionEnabled = process.env.UNIFIED_WORKSHEET_VISION !== 'false';
        // Vision continuity is opt-in PER TURN, not unconditional for the TTL
        // window. Re-threading on every turn rewrote plain answers ("yep",
        // "11") into look-at-this-image vision messages, and the tutor spent
        // four straight turns narrating a screenshot instead of processing the
        // student's answers (production, 2026-07-26). Only re-thread when the
        // current message is actually about the sheet; other turns keep the
        // cheap text-only continuity (activeWorksheet pin above).
        const turnReferencesSheet = referencesWorksheet(combinedMessage) || isCheckWorkIntent(combinedMessage);
        if (worksheetVisionEnabled && !hasUploadedFiles && !turnReferencesSheet
            && (msgWorksheet.imageDataUrl || activeWorksheetImageDoc)) {
            logger.debug('[worksheetVision] active image available but current turn does not reference it — text-only continuity');
        }
        if (worksheetVisionEnabled && !hasUploadedFiles && turnReferencesSheet) {
            if (msgWorksheet.imageDataUrl) {
                activeWorksheetImageUrl = msgWorksheet.imageDataUrl;
                logger.info('[worksheetVision] re-threading worksheet image from conversation message (reliable source)');
            } else {
                // Fallback for conversations whose messages predate the durable
                // per-message image copy. Explicit step-by-step logging so a live
                // test pinpoints exactly where re-threading fails.
                const active = isImageStillActive(activeWorksheetImageDoc);
                if (!activeWorksheetImageDoc) {
                    // Common case (most turns have no worksheet) — keep it quiet.
                    logger.debug('[worksheetVision] no active image doc for conversation');
                } else if (!active) {
                    logger.info('[worksheetVision] active image doc found but outside TTL — not re-threading', { uploadedAt: activeWorksheetImageDoc.uploadedAt });
                } else {
                    activeWorksheetImageUrl = await buildImageDataUrl(activeWorksheetImageDoc);
                    logger.info('[worksheetVision] active image doc in TTL', {
                        uploadedAt: activeWorksheetImageDoc.uploadedAt,
                        source: activeWorksheetImageDoc.imageData ? 'durable-db' : 'disk',
                        loaded: !!activeWorksheetImageUrl,
                    });
                    if (!activeWorksheetImageUrl) {
                        logger.warn('[worksheetVision] could not load active worksheet image (durable copy missing AND on-disk file unreadable)', { filePath: activeWorksheetImageDoc.filePath });
                    }
                }
            }
        } else if (worksheetVisionEnabled && hasUploadedFiles) {
            logger.debug('[worksheetVision] fresh upload this turn — image already in context, skipping re-thread');
        }
        // A PDF worksheet's figures ride the same gate: re-sent only on a turn
        // that is about the sheet ("my guy im doing question one").
        const activeWorksheetFigureBlocks = (worksheetVisionEnabled && !hasUploadedFiles && turnReferencesSheet)
            ? figureVisionBlocks(msgWorksheet.figureDataUrls)
            : [];

        // ── Independent "check my work" verification ──
        // The check-work upload flow produces NO deterministic grade (observe →
        // answer=null → verifier/solver never fire), so the tutor freehand-grades
        // the image with nothing cross-checking her — the source of false "you
        // made a mistake" on correct work. Run one structured vision check and
        // hand the verdict to the prompt as ground truth. Kicked off HERE (not at
        // the suffix site) so the vision call overlaps history/prompt building.
        // Fails safe to 'uncertain' → conservative guidance, never a fabricated error.
        let checkWorkVerdictPromise = null;
        const isCheckWork = isCheckWorkIntent(combinedMessage);
        const checkWorkImages = (hasUploadedFiles && uploadImageContents.length > 0)
            ? uploadImageContents
            : (activeWorksheetImageUrl ? [{ type: 'image_url', image_url: { url: activeWorksheetImageUrl, detail: 'high' } }] : []);
        if (isCheckWork && checkWorkImages.length > 0) {
            checkWorkVerdictPromise = verifyStudentWork({ imageContents: checkWorkImages, studentText: message })
                .catch(err => { logger.warn('[checkWorkVerify] failed', { error: err.message }); return null; });
        }

        // Log parallel fetch performance
        const contextFetchTime = Date.now() - contextStartTime;
        logger.debug('Parallel context fetch completed', { durationMs: contextFetchTime });

        // Log math detection result
        if (mathResult.hasMath) {
            logger.debug('Math problem detected', { type: mathResult.problem.type, hasAnswer: !!mathResult.solution?.answer });
        }

        // Build conversation history with summarization for long conversations
        const allMessages = activeConversation.messages;
        let formattedMessagesForLLM;

        if (allMessages.length > MAX_HISTORY_LENGTH_FOR_AI) {
            // Summarize older messages so the AI retains early context
            const olderMessages = allMessages.slice(0, -MAX_HISTORY_LENGTH_FOR_AI)
                .filter(msg => ['user', 'assistant'].includes(msg.role) && msg.content && msg.content.trim().length > 0);
            const recentMessages = allMessages.slice(-MAX_HISTORY_LENGTH_FOR_AI)
                .filter(msg => ['user', 'assistant'].includes(msg.role) && msg.content && msg.content.trim().length > 0)
                .map(msg => ({ role: msg.role, content: msg.content }));

            // Build a concise summary of older exchanges
            if (olderMessages.length > 0) {
                const topicsSeen = new Set();
                const keyPoints = [];
                for (const msg of olderMessages) {
                    if (msg.role === 'user') {
                        // Capture first 80 chars of each user message as a topic hint
                        const snippet = msg.content.substring(0, 80).replace(/\n/g, ' ').trim();
                        if (snippet && !topicsSeen.has(snippet.toLowerCase())) {
                            topicsSeen.add(snippet.toLowerCase());
                            keyPoints.push(snippet);
                        }
                    }
                }
                const summaryText = `[CONVERSATION CONTEXT: This is a long session (${allMessages.length} messages total). Earlier in this conversation, the student discussed these topics: ${keyPoints.slice(0, 15).join('; ')}. The ${recentMessages.length} most recent messages follow below. Maintain continuity with earlier topics if the student references them.]`;

                formattedMessagesForLLM = [
                    { role: 'user', content: summaryText },
                    { role: 'assistant', content: 'Got it — I remember our earlier conversation and will maintain continuity.' },
                    ...recentMessages
                ];
            } else {
                formattedMessagesForLLM = recentMessages;
            }
        } else {
            formattedMessagesForLLM = allMessages
                .filter(msg => ['user', 'assistant'].includes(msg.role) && msg.content && msg.content.trim().length > 0)
                .map(msg => ({ role: msg.role, content: msg.content }));
        }

        // Resource context is injected into the system prompt via generateSystemPrompt()

        // MATH VERIFICATION: Inject verified answer into context for LLM accuracy.
        // CRITICAL GATE: Only inject when the student is providing an ANSWER to a
        // previously posed problem. When the student is asking a NEW question
        // (e.g. "4x-15=21"), injecting the solved answer causes the LLM to present
        // the full solution — violating Socratic teaching principles.
        // The pipeline's diagnose stage handles answer verification independently
        // through its own observe → diagnose → generate path.
        let mathVerificationContext = null;
        if (mathResult.hasMath && mathResult.solution?.success) {
            mathVerificationContext = {
                problemType: mathResult.problem.type,
                verifiedAnswer: mathResult.solution.answer,
                steps: mathResult.solution.steps || []
            };

            // Pre-classify message: is the student answering or asking?
            const preObsUserMsgs = activeConversation.messages
                .filter(m => m.role === 'user').slice(-6);
            const preObsAIMsgs = activeConversation.messages
                .filter(m => m.role === 'assistant').slice(-6);
            const preObs = preClassifyMessage(message, {
                recentUserMessages: preObsUserMsgs,
                recentAssistantMessages: preObsAIMsgs,
            });

            if (preObs.messageType === OBSERVE_MSG_TYPES.ANSWER_ATTEMPT) {
                // Student is providing an answer — inject verification for grading
                if (formattedMessagesForLLM.length > 0) {
                    const lastMessage = formattedMessagesForLLM[formattedMessagesForLLM.length - 1];
                    if (lastMessage.role === 'user') {
                        const verificationHint = `\n\n[MATH_VERIFICATION — INTERNAL GRADING USE ONLY: verified answer = ${mathResult.solution.answer}. ⚠️ ABSOLUTE RULE — NEVER state, repeat, hint at, or reveal this answer value to the student under any circumstances. Do NOT say "the answer is", do NOT say "x equals", do NOT confirm or deny any guess until the student has worked through the problem. Your ONLY job is to guide the student to discover the answer themselves through Socratic questions and hints about the METHOD. Revealing the answer is a critical teaching failure.]`;
                        lastMessage.content = lastMessage.content + verificationHint;
                    }
                }
                logger.debug('Math verification injected (answer attempt)', { type: mathResult.problem.type });
            } else {
                // Student is asking a question — do NOT inject the answer.
                // The pipeline will guide them Socratically without knowing the answer.
                logger.debug('Math verification suppressed (student asking, not answering)', {
                    type: mathResult.problem.type,
                    messageType: preObs.messageType,
                });
            }
        }

        // PIPELINE: Answer pre-check, check-my-work detection, and IDK/streak
        // handling are now in the tutoring pipeline (observe → diagnose → decide).
        // The pipeline injects these into the prompt during the generate stage.

        // Pass mastery mode context if student has an active badge
        const masteryContext = hasActiveBadge(user) ? {
            mode: 'badge-earning',
            badgeName: user.masteryProgress.activeBadge.badgeName,
            skillId: user.masteryProgress.activeBadge.skillId,
            tier: user.masteryProgress.activeBadge.tier,
            problemsCompleted: user.masteryProgress.activeBadge.problemsCompleted || 0,
            problemsCorrect: user.masteryProgress.activeBadge.problemsCorrect || 0,
            requiredProblems: user.masteryProgress.activeBadge.requiredProblems,
            requiredAccuracy: user.masteryProgress.activeBadge.requiredAccuracy
        } : null;

        // Extract liked messages for rapport building
        const likedMessages = allMessages
            .filter(msg => msg.role === 'assistant' && msg.reaction)
            .map(msg => ({ content: msg.content.substring(0, 150), reaction: msg.reaction }));

        // Fluency context: shelved (no real data to drive adaptive difficulty)
        const fluencyContext = null;

        // Build conversation context if session has a specific topic/name
        let conversationContextForPrompt = null;
        if (activeConversation && (activeConversation.conversationName !== 'Math Session' || activeConversation.topic)) {
            conversationContextForPrompt = {
                conversationName: activeConversation.conversationName,
                topic: activeConversation.topic,
                topicEmoji: activeConversation.topicEmoji
            };
        }

        // ── PROACTIVE BASELINE GATE ──
        // A REQUIRED baseline (currently the full practice ACT for act-prep) must
        // be completed before ANY course teaching. The greeting gate in courseChat
        // only covers course ENTRY — a student already inside the course who just
        // types reaches THIS endpoint and would otherwise be taught without ever
        // taking the baseline (the entry card is a dismissible nudge). Enforcing it
        // here, on every course turn until it's done, is what makes "every enrollee
        // gets a baseline" actually hold, no matter how they landed in the chat.
        // Runs before the streaming headers below, so a plain JSON reply is safe;
        // the finally at the end of the handler releases the per-user lock. Skipped
        // for isGreeting (that path is already gated in routes/courseChat.js).
        //
        // ── WHICH TURNS ARE COURSE TURNS ──
        // Only turns written INTO the course's own conversation. The account's
        // activeCourseSessionId is durable intent (it survives logout), and the
        // greeting deliberately lands a new login in general chat — entering the
        // course is a click (owner, 2026-09-14). Keying course mode on the id
        // alone answered the very next typed message in course mode anyway: the
        // course lead guard then read "hey whats up?" as "start the lesson" and
        // the student got a second hello that ignored what they said and launched
        // module 1 (owner's test account, 2026-10-22). utils/courseConversation.js
        // isCourseConversation is the one test, shared with the client's course
        // progress bar, so the tutor is in the lesson exactly when the screen is.
        let activeCourseSessionDoc = null;
        let inCourseConversation = false;
        if (user.activeCourseSessionId) {
            try {
                const CourseSession = require('../models/courseSession');
                activeCourseSessionDoc = await CourseSession.findById(user.activeCourseSessionId);
                inCourseConversation = isCourseConversation(activeCourseSessionDoc, activeConversation);
                if (activeCourseSessionDoc && activeCourseSessionDoc.status === 'active' && !inCourseConversation) {
                    logger.debug('Course session active but this turn is in general chat — free tutoring', {
                        userId, courseId: activeCourseSessionDoc.courseId, conversationId: String(activeConversation._id)
                    });
                }
            } catch (courseLookupErr) {
                logger.warn('Could not load active course session (non-fatal)', { error: courseLookupErr.message });
            }
        }
        if (inCourseConversation && !isGreeting) {
            try {
                const gateSession = activeCourseSessionDoc;
                if (gateSession && gateSession.status === 'active') {
                    const { isRequiredBaselinePending } = require('../utils/courseDiagnostic');
                    const { pending, diagnostic } = await isRequiredBaselinePending(user, gateSession.courseId);
                    // `pending` now means "a diagnostic that is allowed to hold the
                    // tutor is still owed" — today only the ACT practice test, which is
                    // the one baseline runner verified working end to end. That
                    // narrowing used to live here as a hand-rolled `diagnostic?.type ===
                    // 'act-practice'` check while the greeting gate still blocked on
                    // `required`, so the two disagreed and every unlisted course
                    // (consumer-math, the grade-level courses, geometry, the parent
                    // guides) opened with teaching allowed but the greeting withheld.
                    // The rule lives in utils/courseDiagnostic.js now — one place.
                    if (pending) {
                        // Named for the course's own exam (ACT or SAT prep); the card's
                        // button text comes from the same diagnostic.
                        const gateDef = require('../utils/practiceTests').getTestDefByCourse(gateSession.courseId);
                        const gateTest = gateDef ? gateDef.testName : 'practice test';
                        const gateCta = (diagnostic && diagnostic.cta) || `Take the ${gateTest}`;
                        const gateText = `Before we dig into any lessons, let's lock in your baseline. Take the full ${gateTest} so I can see exactly where you're starting and aim your prep at what you actually need — tap **${gateCta}** below to begin. Once it's done, we'll build your plan around your results.`;
                        logger.info('Baseline gate: withholding course teaching until baseline complete', { userId, courseId: gateSession.courseId });
                        return res.json({
                            text: gateText,
                            baselineRequired: true,
                            diagnostic,
                            conversationId: (typeof activeConversation !== 'undefined' && activeConversation) ? String(activeConversation._id) : null
                        });
                    }
                }
            } catch (gateErr) {
                logger.warn('Baseline gate check failed (non-fatal)', { error: gateErr.message });
            }
        }

        // Enrich with active course session data (if this turn is IN the course —
        // see "WHICH TURNS ARE COURSE TURNS" above). This context is what switches
        // the prompt to course mode below, so it must not be set for a general-chat
        // turn. A student who is enrolled but chatting generally gets a one-line
        // mention instead, so the tutor can point them at the course if they ask.
        if (inCourseConversation) {
            try {
                const courseSession = activeCourseSessionDoc;
                if (courseSession && courseSession.status === 'active') {
                    const courseCtx = loadCourseContext(courseSession);
                    if (courseCtx) {
                        conversationContextForPrompt = conversationContextForPrompt || {};
                        conversationContextForPrompt.courseSession = {
                            courseId: courseSession.courseId,
                            courseName: courseSession.courseName,
                            currentModuleId: courseSession.currentModuleId,
                            currentModuleTitle: courseCtx.currentModule?.title || courseSession.currentModuleId,
                            overallProgress: courseSession.overallProgress,
                            modules: courseSession.modules,
                            scaffold: courseCtx.scaffoldData?.scaffold || null,
                            skills: courseCtx.scaffoldData?.skills || courseCtx.currentModule?.skills || [],
                            essentialQuestions: courseCtx.currentModule?.essentialQuestions || [],
                            aiInstructionModel: courseCtx.pathway.aiInstructionModel || null,
                            bootcamp: courseSession.bootcamp || null   // ACT missed-items review state
                        };
                        logger.debug('Course context loaded', { courseName: courseSession.courseName, moduleId: courseSession.currentModuleId });
                    }
                }
            } catch (courseErr) {
                logger.warn('Could not load course session context', { error: courseErr.message });
            }
        } else if (activeCourseSessionDoc && activeCourseSessionDoc.status === 'active') {
            conversationContextForPrompt = conversationContextForPrompt || {};
            conversationContextForPrompt.enrolledCourse = {
                courseId: activeCourseSessionDoc.courseId,
                courseName: activeCourseSessionDoc.courseName,
            };
        }

        // Carried over from the homepage preview: tell the tutor the problem is
        // already on the page. Without this the signed-in tutor asked a new
        // student to retype an equation sitting directly above its own reply.
        if (activeConversation.carriedFromPreview && !conversationContextForPrompt?.courseSession) {
            conversationContextForPrompt = conversationContextForPrompt || {};
            const previewTutorId = (activeConversation.messages.find(m => m.role === 'assistant' && m.tutorId) || {}).tutorId;
            conversationContextForPrompt.carriedPreview = {
                previousTutorName: (previewTutorId && TUTOR_CONFIG[previewTutorId] && TUTOR_CONFIG[previewTutorId].name) || null,
            };
        }

        // Inject few-shot examples for new conversations to teach visual command usage
        formattedMessagesForLLM = injectFewShotExamples(formattedMessagesForLLM);

        // Build grading context (only include if there are recent results)
        const gradingContext = recentGradingResults && recentGradingResults.length > 0 ? recentGradingResults : null;

        // Use dedicated course prompt when in course mode, generic prompt otherwise
        let systemPrompt;
        let cacheableSystemChars = 0;
        let courseScaffoldCtx = null; // Captured for step-context reminder below
        // True once the course prompt is actually in play. chat.html sends
        // course turns HERE (not /api/course-chat), so this is what tells the
        // pipeline the lesson — not the student — is choosing the topic.
        let courseModeActive = false;
        // A student asking to move on / test out (utils/courseMoveOn). Acted on
        // BEFORE the course prompt is built, so the tutor's reply this turn
        // already starts the next step or offers the test-out.
        let courseMoveOnNote = null;
        let courseTestOutOffer = null;
        let courseProgressFromMoveOn = null;
        // The course module's skill for THIS step. Without it the pipeline
        // attributes BKT/FSRS evidence to tutorPlan.currentTarget — i.e. course
        // practice credited whatever free chat was last focused on.
        let courseActiveSkill = null;

        if (!systemPrompt && conversationContextForPrompt?.courseSession && !masteryContext) {
            // COURSE MODE: Use the dedicated instructor-led prompt
            const courseSessionDoc = await require('../models/courseSession').findById(user.activeCourseSessionId);
            const courseCtx = courseSessionDoc ? loadCourseContext(courseSessionDoc) : null;
            if (courseCtx) {
                // ── "Move on" / "I already know this" (owner decision 2026-10-18) ──
                // Students asked both, again and again, and nothing in the course
                // heard them (course audit, 2026-10-18).
                try {
                    const moveOn = require('../utils/courseMoveOn');
                    const request = moveOn.classifyCourseRequest(message);
                    const onCheckpoint = moveOn.isCheckpointModule(courseCtx.currentModule, courseCtx.scaffoldData);
                    // Reviewing after a missed checkpoint and asking to retake:
                    // start a fresh attempt here, so the reply opens with
                    // Problem 1 and review practice never counts toward it
                    // (utils/checkpointOutcome).
                    const ckOutcome = require('../utils/checkpointOutcome');
                    if (onCheckpoint && ckOutcome.activeCheckpointReview(courseSessionDoc) && ckOutcome.isRetakeRequest(message)) {
                        ckOutcome.beginCheckpointRetake(courseSessionDoc);
                        await courseSessionDoc.save();
                        const lastMsg = activeConversation.messages[activeConversation.messages.length - 1];
                        if (lastMsg && lastMsg._id) {
                            await Conversation.updateOne(
                                { _id: activeConversation._id, 'messages._id': lastMsg._id },
                                { $set: { 'messages.$.scaffoldAdvanced': true } }
                            );
                        }
                        courseMoveOnNote = 'THE STUDENT IS RETAKING THE CHECKPOINT NOW. Wish them luck in one short line, then present Problem 1 exactly as written. This is a fresh attempt: earlier answers do not count.';
                    }
                    if (request && !onCheckpoint) {
                        const scaffold = courseCtx.scaffoldData?.scaffold || [];
                        const idx = courseSessionDoc.currentScaffoldIndex || 0;
                        const step = scaffold[idx];
                        if (request === 'test_out') {
                            const pw = moveOn.readPathway(courseSessionDoc.courseId);
                            const ck = pw && moveOn.findUnitCheckpoint(pw, courseSessionDoc.currentModuleId);
                            if (ck) {
                                courseTestOutOffer = { courseSessionId: String(courseSessionDoc._id), moduleId: ck.moduleId, title: ck.title };
                                courseMoveOnNote = `THE STUDENT SAYS THEY ALREADY KNOW THIS. Offer them the unit checkpoint ("${ck.title}") as a test-out — a button to start it appears under your message. Say it in one or two sentences: pass it and the unit counts as done; if not, they come right back here and nothing is lost. Do NOT quiz them yourself and do NOT start teaching something else.`;
                            }
                        } else if (request === 'skip' && step) {
                            if (moveOn.isPracticeStep(step)) {
                                courseMoveOnNote = 'THE STUDENT ASKED TO MOVE ON, but this is a practice step: two correct answers move it on. Say that in one short sentence, then give the next practice problem. If they think they already know the whole unit, mention they can say "test me" to take the unit checkpoint.';
                            } else if (idx < scaffold.length - 1) {
                                const { processScaffoldAdvance } = require('../utils/pipeline/coursePersist');
                                const advanced = processScaffoldAdvance(courseSessionDoc, courseCtx.scaffoldData, activeConversation, null, {});
                                if (advanced) {
                                    await courseSessionDoc.save();
                                    const lastMsg = activeConversation.messages[activeConversation.messages.length - 1];
                                    if (lastMsg && lastMsg._id) {
                                        await Conversation.updateOne(
                                            { _id: activeConversation._id, 'messages._id': lastMsg._id },
                                            { $set: { 'messages.$.scaffoldAdvanced': true } }
                                        );
                                    }
                                    courseProgressFromMoveOn = advanced;
                                    courseMoveOnNote = 'THE STUDENT ASKED TO MOVE ON, so the lesson has moved to the step shown above. Start that step now in one short, friendly line — do NOT go back to the previous step and do NOT ask whether they are sure.';
                                }
                            }
                        }
                    }
                } catch (moveOnErr) {
                    logger.warn('Course move-on handling failed (non-fatal)', { error: moveOnErr.message });
                }

                courseModeActive = true;
                systemPrompt = buildCourseSystemPrompt({
                    userProfile: studentProfileForPrompt,
                    tutorProfile: currentTutor,
                    courseSession: courseSessionDoc,
                    pathway: courseCtx.pathway,
                    scaffoldData: courseCtx.scaffoldData,
                    currentModule: courseCtx.currentModule,
                    resourceContext
                });
                if (courseMoveOnNote) {
                    systemPrompt += `\n\n====================================================================\nTHIS TURN\n====================================================================\n${courseMoveOnNote}`;
                }
                // Capture scaffold info for recency-boosted reminder
                const scaffold = courseCtx.scaffoldData?.scaffold || [];
                if (scaffold.length > 1) {
                    const stepIdx = courseSessionDoc.currentScaffoldIndex || 0;
                    courseScaffoldCtx = {
                        stepIdx,
                        totalSteps: scaffold.length,
                        stepTitle: scaffold[stepIdx]?.title,
                        // The step itself — the pipeline's evidence gate needs its
                        // type to know whether an advance must be earned.
                        step: scaffold[stepIdx] || null,
                        isParentCourse: courseCtx.pathway?.audience === 'parent',
                    };
                }
                // Same derivation /api/course-chat uses, so mastery evidence
                // lands on the module's skill for the current step instead of
                // the free-tutoring plan's target.
                const { deriveCourseActiveSkill } = require('../utils/pipeline/courseAdapter');
                courseActiveSkill = deriveCourseActiveSkill({
                    moduleData: courseCtx.scaffoldData,
                    currentPathwayModule: courseCtx.currentModule,
                    scaffoldIndex: courseSessionDoc.currentScaffoldIndex || 0,
                });
            } else {
                ({ prompt: systemPrompt, cacheableChars: cacheableSystemChars } =
                    buildSystemPrompt(studentProfileForPrompt, currentTutor, null, 'student', curriculumContext, uploadContext, masteryContext, likedMessages, fluencyContext, conversationContextForPrompt, teacherAISettings, gradingContext, errorPatterns, teacherResourceSection, message, formattedMessagesForLLM, activeWorksheet));
            }
        }

        if (!systemPrompt) {
            ({ prompt: systemPrompt, cacheableChars: cacheableSystemChars } =
                buildSystemPrompt(studentProfileForPrompt, currentTutor, null, 'student', curriculumContext, uploadContext, masteryContext, likedMessages, fluencyContext, conversationContextForPrompt, teacherAISettings, gradingContext, errorPatterns, teacherResourceSection, message, formattedMessagesForLLM, activeWorksheet));
        }

        // Guarantee the ACT-prep "use the REAL practice test" directive is present
        // on EVERY act-prep course turn — buildCourseSystemPrompt (which includes
        // it) is bypassed by the generateSystemPrompt fallback and mastery paths,
        // and without it the tutor denies the built-in test even exists ("your
        // teacher or the ACT platform would set that up"). Append here, at the one
        // point every path converges, guarded so it is never duplicated.
        {
            const courseIdForPrompt = conversationContextForPrompt?.courseSession?.courseId;
            if (require('../utils/practiceTests').isPrepCourse(courseIdForPrompt) && systemPrompt && !/LAUNCH_PRACTICE_ACT/.test(systemPrompt)) {
                systemPrompt += buildActPracticeGuidance({ courseId: courseIdForPrompt });
            }
        }

        // ── ACT bootcamp: present the current missed question ──
        // While in the review phase, inject the current miss so the tutor coaches
        // that one question (diagnose → reteach-if-needed → strategy → advance),
        // instead of a generic lesson. Appended at the finalizer so it survives
        // whichever builder produced systemPrompt. Advancement (<REVIEW_NEXT>) is
        // handled after the pipeline, below.
        // The miss the tutor is holding this turn — handed to the pipeline so
        // decide can put it in the ACTION DIRECTIVES (see applyActReviewDirective)
        // and so a <KEY_DISPUTE> can be recorded against the right item.
        let actReviewMiss = null;
        {
            const bc = conversationContextForPrompt?.courseSession?.bootcamp;
            if (bc && systemPrompt) {
                const { currentMiss, reviewPromptSection, reassessPromptSection } = require('../utils/actReview');
                if (bc.phase === 'review' && Array.isArray(bc.queue)) {
                    const miss = currentMiss(bc);
                    // ── Last-chance repair of a miss with no question text ──
                    // The queue stores `it.content || p.prompt || ''`, so a miss
                    // whose item never carried content AND whose bank lookup came
                    // up empty at /complete sits in the queue as a blank question
                    // forever. Try the bank once more here, where we have DB
                    // access: a problemId that resolves now (a transient failure,
                    // a since-reseeded item) turns a dead review turn into a
                    // normal one. Failure is not fatal — the prompt section and
                    // the directive both handle a blank question honestly now.
                    const { hasQuestionText } = require('../utils/actReview');
                    if (miss && !hasQuestionText(miss) && miss.problemId) {
                        try {
                            const Problem = require('../models/problem');
                            const { normalizeOptions } = require('../utils/mcOptions');
                            const doc = await Problem.findOne({ problemId: miss.problemId })
                                .select('problemId prompt options explanation answer svg figureAlt').lean();
                            if (doc && doc.prompt) {
                                miss.prompt = doc.prompt;
                                if (!miss.svg && doc.svg) { miss.svg = doc.svg; miss.figureAlt = doc.figureAlt || null; }
                                if (!(miss.options || []).length) miss.options = normalizeOptions(doc.options);
                                if (!miss.explanation) miss.explanation = doc.explanation || '';
                                logger.info('ACT review: recovered a missing question text from the bank', { problemId: miss.problemId, position: miss.position });
                            } else {
                                logger.warn('ACT review: queued miss has NO question text and the bank cannot supply it', { problemId: miss.problemId, position: miss.position });
                            }
                        } catch (pErr) {
                            logger.warn('ACT review: question-text recovery failed', { problemId: miss.problemId, error: pErr.message });
                        }
                    }
                    // A queue built before misses carried figureAlt has the
                    // picture but no description of it: fetch the description
                    // so the tutor can talk about the graph it is reviewing.
                    if (miss && miss.svg && !miss.figureAlt && miss.problemId) {
                        try {
                            const Problem = require('../models/problem');
                            const doc = await Problem.findOne({ problemId: miss.problemId }).select('figureAlt').lean();
                            if (doc && doc.figureAlt) miss.figureAlt = doc.figureAlt;
                        } catch (fErr) {
                            logger.warn('ACT review: figure description lookup failed', { problemId: miss.problemId, error: fErr.message });
                        }
                    }
                    if (miss) {
                        actReviewMiss = {
                            position: miss.position != null ? miss.position : null,
                            // The exam and the question as the student knew it
                            // ("Module 2, question 1" on the SAT).
                            testId: miss.testId || bc.testId || null,
                            qLabel: miss.qLabel || null,
                            problemId: miss.problemId || null,
                            // The skill being reviewed — the pipeline keys
                            // BKT/FSRS/mastery on it (see pipeline/index.js).
                            skillId: miss.skillId || null,
                            theirAnswer: miss.theirAnswer || null,
                            skipped: !!miss.skipped,
                            correctOption: miss.correctOption || null,
                            testSessionId: bc.testSessionId || null,
                            // Whether the tutor is actually holding the question.
                            // decide reads this: its ACT-review directive forbids
                            // asking the student for the question, which is only
                            // right when we have it.
                            hasPrompt: hasQuestionText(miss),
                            // The key in the forms a student would type it, so
                            // decide can see the turn the miss is SOLVED and
                            // have the tutor advance (see applyActReviewDirective).
                            key: require('../utils/actReview').keyForms(miss),
                            transferOwed: Array.isArray(miss.transferIds) && miss.transferIds.length > 0,
                        };
                        // Did the student just name the key, or name it on an
                        // earlier turn of this question? Remembered on the
                        // queue item, so "next question" two turns later still
                        // moves them on (reviewShouldAdvance).
                        actReviewMiss.namedNow = require('../utils/pipeline/decide').namesKey(message, actReviewMiss.key);
                        actReviewMiss.keyNamed = !!miss.keyNamed || actReviewMiss.namedNow;
                        if (actReviewMiss.namedNow && !miss.keyNamed && user.activeCourseSessionId) {
                            miss.keyNamed = true;
                            try {
                                await require('../models/courseSession').updateOne(
                                    { _id: user.activeCourseSessionId, 'bootcamp.phase': 'review' },
                                    { $set: { [`bootcamp.queue.${bc.index || 0}.keyNamed`]: true } }
                                );
                            } catch (kErr) {
                                logger.warn('ACT review: could not record the named key', { error: kErr.message });
                            }
                        }
                    }
                    // Transfer practice: the queue stores only problemIds, so the
                    // fresh items' text and answers are resolved HERE, server-side.
                    // They must never ride to the browser — these are problems the
                    // student has not attempted yet.
                    let transfer = [];
                    const tIds = (miss && Array.isArray(miss.transferIds)) ? miss.transferIds : [];
                    if (tIds.length) {
                        try {
                            const Problem = require('../models/problem');
                            const { normalizeOptions } = require('../utils/mcOptions');
                            const docs = await Problem.find({ problemId: { $in: tIds } })
                                .select('problemId prompt options correctOption answer explanation').lean();
                            const byId = {};
                            docs.forEach((d) => { byId[d.problemId] = d; });
                            transfer = tIds.map((id) => byId[id]).filter(Boolean).map((d) => ({
                                prompt: d.prompt,
                                options: normalizeOptions(d.options),
                                correctOption: d.correctOption,
                                answerValue: d.answer && d.answer.value,
                                explanation: d.explanation,
                            }));
                        } catch (tErr) {
                            logger.warn('ACT transfer lookup failed (review continues without practice)', { error: tErr.message });
                        }
                    }
                    const section = reviewPromptSection(miss, bc.index || 0, bc.queue.length, transfer);
                    if (section) systemPrompt += section;
                } else if (bc.phase === 'reassess') {
                    systemPrompt += reassessPromptSection(bc);
                }
            }
        }

        // ── Inject step-context reminder into last user message ──
        // System prompt fades in long conversations. Appending a brief
        // reminder to the last user message keeps the scaffold tag
        // instruction in the AI's attention window.
        // BUT: if the student is clearly asking about something different
        // (homework, a specific problem they brought), relax the lock
        // so the tutor addresses their actual question.
        // ACT BOOTCAMP OVERRIDES THE SCAFFOLD. When the student is working their
        // own missed questions, a curriculum step anchor is not just redundant —
        // it CONTRADICTS the review section above, and it lands in the last user
        // message (the highest-attention slot) while the missed question sits
        // back in the system prompt. So the tutor was being told "coach missed
        // question #12" and "teach STEP 3/11: Ratios" in the same turn, and the
        // step anchor won: it read as though the tutor had never been shown the
        // question the student actually missed (owner report, 2026-07-29).
        // courseSession.bootcamp is documented as REPLACING the gradual-release
        // scaffold for act-prep; honor that here.
        const actBootcampActive = !!(conversationContextForPrompt?.courseSession?.bootcamp?.phase);
        if (actBootcampActive) {
            courseScaffoldCtx = null;
        }

        // Declared HERE, ahead of the course step reminder that reads it. It used
        // to sit below that block: every course-chat turn with an active lesson
        // step and no file attached threw "Cannot access 'hasRecentUpload' before
        // initialization" and 500'd (AP Calculus AB, 2026-10-16).
        //
        // Determine if student has recent uploads (used below for worksheet guard
        // injection AND passed to the pipeline's observe stage). Scoped to THIS
        // conversation: recentUploads is a user-wide query (kept that way for the
        // cross-session uploads summary), but classification signals like
        // CHECK_MY_WORK / isWorksheetFollowUp must not flip on for a full day in
        // every unrelated conversation because of one upload somewhere else.
        const hasRecentUpload = recentUploads && recentUploads.length > 0 &&
            recentUploads.some(u => {
                const daysAgo = Math.floor((Date.now() - new Date(u.uploadedAt)) / (1000 * 60 * 60 * 24));
                return daysAgo <= 1 &&
                    u.conversationId && String(u.conversationId) === String(activeConversation._id);
            });

        if (courseScaffoldCtx?.stepTitle && formattedMessagesForLLM.length > 0) {
            const lastMsg = formattedMessagesForLLM[formattedMessagesForLLM.length - 1];
            if (lastMsg?.role === 'user') {
                const msgLower = (typeof lastMsg.content === 'string' ? lastMsg.content : message).toLowerCase();
                const isStudentBringingOwnProblem = hasUploadedFiles || hasRecentUpload ||
                    /\b(help me with|my (homework|problem|question|worksheet|assignment)|can you solve|I have a|the problem (is|says|asks))\b/i.test(msgLower);
                if (isStudentBringingOwnProblem) {
                    lastMsg.content += `\n\n[The student is asking about their own problem, NOT the course module. PAUSE the course lesson and help with their specific question first. You can return to the lesson afterward.]`;
                } else {
                    // Position anchor only — do NOT ask for a <SCAFFOLD_ADVANCE>
                    // tag. The backend step evaluator owns progression (see
                    // stepEvaluator.js), and sidecar.js already tells the model
                    // not to emit that tag; asking for it here contradicted that
                    // and made the lesson's forward motion depend on model
                    // compliance instead of the student's demonstrated work.
                    lastMsg.content += `\n\n[STEP ${courseScaffoldCtx.stepIdx + 1}/${courseScaffoldCtx.totalSteps}: "${courseScaffoldCtx.stepTitle}" — teach THIS step. Do not skip ahead to later steps; when the student has it, finish the step cleanly and the system advances you.]`;
                }
            }
        }


        // Resolve the independent check-work verdict (kicked off earlier) and
        // build guidance that reflects it: verified-correct work is affirmed, not
        // second-guessed; a verified error is pointed to specifically; anything
        // uncertain falls back to conservative "assume correct unless certain."
        const checkWorkVerdict = checkWorkVerdictPromise ? await checkWorkVerdictPromise : null;
        if (checkWorkVerdict) {
            logger.info('[checkWorkVerify] verdict', {
                verdict: checkWorkVerdict.verdict,
                confidence: checkWorkVerdict.confidence,
                hasError: !!checkWorkVerdict.errorStep,
                pipeline: checkWorkVerdict.pipeline || null,
                problemCount: (checkWorkVerdict.problems || []).length,
                sources: (checkWorkVerdict.problems || []).map(p => `${p.status}:${p.source || '-'}`).join(','),
                errorCount: (checkWorkVerdict.problems || []).filter(p => p.status === 'has_error').length,
            });
        }
        const checkWorkSuffix = isCheckWork ? buildCheckWorkSuffix(checkWorkVerdict) : '';

        // ── File upload: vision message formatting + worksheet guard ──
        // When files are uploaded in THIS request, build multimodal content
        // for the last user message so the LLM sees the images.
        if (hasUploadedFiles && formattedMessagesForLLM.length > 0) {
            const lastMsg = formattedMessagesForLLM[formattedMessagesForLLM.length - 1];
            if (lastMsg?.role === 'user') {
                const checkSuffix = checkWorkSuffix;
                const guardedText = applyWorksheetGuard(typeof lastMsg.content === 'string' ? lastMsg.content : combinedMessage, { checkWork: isCheckWork });
                if (uploadImageContents.length > 0 || uploadPdfFigureBlocks.length > 0) {
                    // Multimodal: text + images (and PDF figures) for vision API
                    lastMsg.content = [
                        { type: "text", text: `${UPLOAD_CONTEXT_REMINDER}\n\n${guardedText}${checkSuffix}` },
                        ...uploadImageContents,
                        ...uploadPdfFigureBlocks
                    ];
                } else {
                    // PDF-only: just use the guarded text
                    lastMsg.content = `${UPLOAD_CONTEXT_REMINDER}\n\n${guardedText}${checkSuffix}`;
                }
            }
        } else if ((activeWorksheetImageUrl || activeWorksheetFigureBlocks.length > 0) && formattedMessagesForLLM.length > 0) {
            // Follow-up turn with an active worksheet IMAGE — re-thread it as
            // vision so the tutor still SEES the work ("am I on track?",
            // "check #7") instead of only remembering a text gloss. Mirrors the
            // fresh-upload branch above; the worksheet guard still applies so a
            // partially-worked sheet doesn't leak answers.
            const lastMsg = formattedMessagesForLLM[formattedMessagesForLLM.length - 1];
            if (lastMsg?.role === 'user') {
                const checkSuffix = checkWorkSuffix;
                const baseText = typeof lastMsg.content === 'string' ? lastMsg.content : combinedMessage;
                const guardedText = applyWorksheetGuard(baseText, { checkWork: isCheckWork });
                // Use the FOLLOW-UP reminder (not UPLOAD_CONTEXT_REMINDER): the
                // student didn't attach anything this turn, and the image is
                // re-attached BELOW. The fresh-upload wording ("uploaded with
                // this message", image "above") reads as false here and makes
                // the model deflect with "I can't see your work right now."
                lastMsg.content = [
                    { type: "text", text: `${WORKSHEET_REATTACH_REMINDER}\n\n${guardedText}${checkSuffix}` },
                    ...(activeWorksheetImageUrl ? [{ type: "image_url", image_url: { url: activeWorksheetImageUrl, detail: "high" } }] : []),
                    ...activeWorksheetFigureBlocks
                ];
                logger.debug('Re-threaded active worksheet image into follow-up turn');
            }
        } else if ((hasRecentUpload || hasUploadedFiles) && formattedMessagesForLLM.length > 0) {
            // Follow-up messages after a recent upload — inject worksheet guard
            const lastMsg = formattedMessagesForLLM[formattedMessagesForLLM.length - 1];
            if (lastMsg?.role === 'user' && typeof lastMsg.content === 'string') {
                lastMsg.content += isCheckWork
                    ? `\n\n${CHECK_WORK_GUARD}${checkWorkSuffix}`
                    : `\n\n${WORKSHEET_GUARD_INSTRUCTION}`;
            }
        }

        // Check if client wants streaming (via query parameter)
        const useStreaming = req.query.stream === 'true';

        // =====================================================
        // TUTORING PIPELINE
        // observe → diagnose → decide → generate → verify → persist
        // =====================================================
        const aiStartTime = Date.now();
        let clientDisconnected = false;

        // Set up streaming if requested
        if (useStreaming) {
            logger.debug('Streaming mode activated', { userId });
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no'); // Prevent proxy/ISP buffering (Nginx, Spectrum, etc.)
            res.flushHeaders();
            // Heartbeat through the silent stretch while we wait on the LLM.
            // Without this, proxies between Express and the browser
            // (Cloudflare, Render's edge, corporate routers) silently drop
            // connections that go ~15-60s without any bytes — the server
            // eventually writes the response, but the socket is already
            // dead and the client's "thinking…" indicator spins forever.
            sseKeepalive = createKeepalive(res);
            sseKeepalive.start();
            // Announce a session rollover BEFORE the reply streams, so a tab
            // left open across the idle gap clears the previous session's
            // transcript and board up front instead of after the answer has
            // finished painting on top of it. Same fact also rides `complete`
            // (responseData.sessionRolled) for the non-streaming path.
            if (sessionRolled) {
                res.write(`data: ${JSON.stringify({ type: 'session_rolled', data: { conversationId: String(activeConversation._id), recap: sessionRecap } })}\n\n`);
            }
            req.on('close', () => {
                clientDisconnected = true;
                if (sseKeepalive) sseKeepalive.stop();
            });
        }

        // ── Re-entry detection & topic override ──
        // Load TutorPlan once — reused by the pipeline via ctx.tutorPlan to
        // avoid a second DB query inside loadOrCreatePlan.
        let reentryDirective = null;
        let topicOverride = null;
        let preloadedTutorPlan = null;
        try {
            preloadedTutorPlan = await TutorPlan.findOne({ userId: user._id });

            // Re-entry: welcome back after idle gap (>10 min)
            // Detect gap from the LAST message regardless of role — conversations
            // typically end with the AI's response, not the user's.
            const msgs = activeConversation.messages || [];
            if (msgs.length >= 1) {
                const lastMsg = msgs[msgs.length - 1];
                const lastTimestamp = lastMsg.timestamp || lastMsg.createdAt;
                if (lastTimestamp) {
                    const gapMs = Date.now() - new Date(lastTimestamp).getTime();
                    if (gapMs > 10 * 60 * 1000) {
                        if (courseModeActive) {
                            // A course lesson has a direction. "Welcome back —
                            // what would you like to work on?" is the wrong
                            // question here: the module already answers it, and
                            // asking stalls the lesson at 0% (owner report,
                            // 2026-07-29). Re-entry re-orients, then resumes.
                            reentryDirective = `RETURNING STUDENT, MID-COURSE: they've been away for ${Math.round(gapMs / 60000)} minutes and are inside a structured lesson. Welcome them back in ONE short clause, name where the lesson left off, and then CONTINUE THE MODULE — pose the next step yourself. Do NOT ask what they want to work on, do NOT offer a topic menu, and do NOT invite them to change subject.`;
                        } else {
                            try {
                                if (preloadedTutorPlan) {
                                    const reentry = generateReentryPrompt({
                                        tutorPlan: preloadedTutorPlan,
                                        conversation: activeConversation,
                                    });
                                    reentryDirective = reentry.directives.join('\n');
                                }
                            } catch (reentryErr) {
                                // generateReentryPrompt failed — use fallback below
                            }
                            // Fallback when tutorPlan is missing or generateReentryPrompt failed
                            if (!reentryDirective) {
                                const lastTopic = activeConversation.currentTopic || activeConversation.conversationName;
                                reentryDirective = lastTopic && lastTopic !== 'Math Session'
                                    ? `RETURNING STUDENT: They've been away for ${Math.round(gapMs / 60000)} minutes. Last session topic: "${lastTopic}". Greet them warmly, briefly reference what you worked on before, and ask if they want to continue that topic or start something new. Do NOT jump straight into the old problem.`
                                    : `RETURNING STUDENT: They've been away for ${Math.round(gapMs / 60000)} minutes. Greet them warmly and ask what they'd like to work on today. Do NOT assume they want to continue the previous conversation.`;
                            }
                        }
                        logger.info('Re-entry detected', { userId: user._id, gapMinutes: Math.round(gapMs / 60000) });
                    }
                }
            }

            if (preloadedTutorPlan) {
                // Topic override: homework/specific requests win over plan
                if (preloadedTutorPlan.currentTarget?.skillId) {
                    const overrideResult = shouldOverrideTopic(message, preloadedTutorPlan);
                    if (overrideResult.override) {
                        topicOverride = overrideResult;
                        logger.info('Topic override applied', { userId: user._id, reason: overrideResult.reason });
                    }
                }
            }
        } catch (err) {
            // Non-fatal — pipeline continues normally
        }

        if (reentryDirective) {
            systemPrompt += `\n\n${reentryDirective}`;
        }

        // Topic override: inject a directive, don't bypass the plan.
        // A real tutor pauses the plan to help with homework, then returns.
        // The plan target stays resolved (still useful context) but the AI
        // prioritizes the student's immediate request.
        if (topicOverride?.override) {
            systemPrompt += `\n\nSTUDENT OVERRIDE: ${topicOverride.reason}. Prioritize the student's request for this interaction.` +
                (topicOverride.returnToPlan ? ' After addressing their request, you can naturally guide back to the plan.' : '');
        }

        // ── Phase State Initialization (Gradual Release in general chat) ──
        // When the student has an active skill (badge context) but no phase
        // state on the conversation yet, initialize one so the pipeline's
        // decide stage can enforce concept checks and phase transitions.
        if (masteryContext?.skillId && !activeConversation.phaseState) {
            try {
                const warmupData = selectWarmupSkill(masteryContext.skillId, user.toObject());
                activeConversation.phaseState = initializeLessonPhase(masteryContext.skillId, warmupData);
                activeConversation.markModified?.('phaseState');
                logger.info('Lesson phase initialized', { skillId: masteryContext.skillId, phase: activeConversation.phaseState.currentPhase });
            } catch (phaseErr) {
                logger.warn('Phase initialization failed (non-fatal)', { error: phaseErr.message });
            }
        }

        // ── INTRO Phase Choice Detection (Mastery Mode) ──
        // In INTRO phase, detect whether the student wants to test out or
        // get a full lesson before the pipeline runs.
        const phaseState = activeConversation.phaseState || null;
        if (isMasteryMode && phaseState?.currentPhase === PHASES.INTRO) {
            const messageLower = message.toLowerCase();
            const wantsTest =
                messageLower.includes('test') ||
                messageLower.includes('ready') ||
                messageLower.includes('skip') ||
                messageLower.includes('know this') ||
                messageLower.includes('prove') ||
                /\b2\b/.test(messageLower);
            const wantsLesson =
                messageLower.includes('teach') ||
                messageLower.includes('step') ||
                messageLower.includes('help') ||
                messageLower.includes('show') ||
                messageLower.includes('guide') ||
                /\b1\b/.test(messageLower);

            phaseState.studentChoice = (wantsTest && !wantsLesson) ? 'test' : 'lesson';
            logger.info('Student intro choice', { choice: phaseState.studentChoice });

            // INTRO is special: student choice determines next phase directly
            const nextPhase = phaseState.studentChoice === 'test' ? PHASES.MASTERY_CHECK : PHASES.WARMUP;
            transitionPhase(phaseState, nextPhase, `Student chose: ${phaseState.studentChoice}`);
            logger.info('Phase transition', { from: PHASES.INTRO, to: nextPhase });
            activeConversation.markModified?.('phaseState');
        }

        // Run the 6-stage pipeline with direct-LLM fallback
        let pipelineResult;
        try {
            // Map mastery badge to pipeline's activeSkill format. A badge
            // session is explicitly about one skill, so it wins; otherwise a
            // course turn carries its module step's skill (null in free chat,
            // where the plan target is the correct attribution).
            const activeSkill = masteryContext ? {
                skillId: masteryContext.skillId,
                displayName: masteryContext.badgeName || masteryContext.skillId,
                teachingGuidance: null, // Pulled from skill library by decide stage if needed
            } : (courseActiveSkill || null);

            pipelineResult = await runPipeline(combinedMessage, {
                user,
                conversation: activeConversation,
                systemPrompt,
                // Length of the system prompt's byte-stable prefix — the Claude
                // adapter turns this into a cache breakpoint. Only set on the
                // buildSystemPrompt paths; course/mastery prompts leave it 0.
                cacheableSystemChars,
                formattedMessages: formattedMessagesForLLM,
                activeSkill,
                tutorPlan: preloadedTutorPlan, // Pre-loaded — avoids duplicate DB query
                phaseState: activeConversation.phaseState || null,
                hasRecentUpload: hasRecentUpload || hasUploadedFiles,
                stream: useStreaming,
                res: useStreaming ? res : null,
                aiProcessingStartTime: aiStartTime,
                sourceRef: regionSourceRef,
                // The course outline owns the topic on these turns: suppresses
                // the free-tutoring plan layer and flips the student's-lead
                // guard from "ask what they want" to "launch the module step".
                isCourseMode: courseModeActive,
                // The course is offering its own unit test-out this turn, so the
                // pipeline must not ALSO launch a single-skill challenge card.
                courseTestOutOffered: !!courseTestOutOffer,
                // Evidence gate: a practice step may only advance on demonstrated
                // work, not on the model's say-so alone (utils/pipeline/stepEvaluator).
                courseStep: courseScaffoldCtx?.step || null,
                isParentCourse: courseScaffoldCtx?.isParentCourse === true,
                // Per-problem check-work results: lets verify tell a sheet-wide
                // check (feedback on every problem) from an answer key.
                checkWork: isCheckWork ? { problems: checkWorkVerdict?.problems || [] } : null,
                actReviewMiss,
            });
        } catch (pipelineError) {
            // Pipeline failed — fall back to direct LLM call so student always gets a response
            logger.error('Pipeline fallback triggered', { error: pipelineError.message });

            const fallbackMessages = [
                { role: 'system', content: systemPrompt },
                ...formattedMessagesForLLM,
            ];

            let fallbackText;
            try {
                const completion = await callLLM(PRIMARY_CHAT_MODEL, fallbackMessages, withAnonContext(user, {
                    temperature: 0.5,
                    max_tokens: 1200,
                }));
                fallbackText = rehydrateFor(user, completion.choices[0]?.message?.content?.trim())
                    || "I'm sorry, I had a hiccup! Could you say that again?";
            } catch (llmError) {
                logger.error('Pipeline fallback LLM also failed', { error: llmError.message });
                fallbackText = "I'm having trouble thinking right now. Could you try sending that again in a moment?";
            }

            // Run verify on fallback response (anti-cheat + LaTeX normalization)
            try {
                const fallbackVerified = await pipelineVerify(fallbackText, {
                    userId: user._id?.toString(),
                    userMessage: message,
                    iepReadingLevel: user.iepPlan?.readingLevel || null,
                    firstName: user.firstName,
                    isStreaming: false,
                });
                fallbackText = fallbackVerified.text;
                if (fallbackVerified.flags.length > 0) {
                    logger.info('Pipeline fallback verify flags', { flags: fallbackVerified.flags });
                }
            } catch (verifyErr) {
                logger.error('Pipeline fallback verify failed (using unverified)', { error: verifyErr.message });
            }

            // Minimal conversation save so the message isn't lost
            try {
                activeConversation.messages.push({ role: 'user', content: message });
                activeConversation.messages.push({ role: 'assistant', content: fallbackText });
                activeConversation.lastActivity = new Date();
                await activeConversation.save();
            } catch (saveErr) {
                logger.error('Pipeline fallback conversation save failed', { error: saveErr.message });
                await rescueTurnMessages(activeConversation, { responseText: fallbackText, cause: saveErr, userId: user._id });
            }

            pipelineResult = {
                text: fallbackText,
                xpBreakdown: { tier1: 0, tier2: 0, tier2Type: null, tier3: 0, tier3Behavior: null, total: 0 },
                visualCommands: null,
                boardCommands: [],
                xpCommands: [],
                visualTabCommands: [],
                drawingSequence: null,
                boardContext: null,
                iepGoalUpdates: [],
                problemResult: null,
                sessionStats: null,
                tutorsUnlocked: null,
                avatarBuilderUnlocked: false,
                leveledUp: false,
                gamification: null,
                aiTimeUsed: null,
                freeWeeklySecondsRemaining: null,
                _pipeline: { fallback: true, error: pipelineError.message },
            };
        }

        let aiResponseText = pipelineResult.text;

        // NOTE: Anti-cheat, reading level, visual commands, tag extraction,
        // XP, skill tracking, IEP goals, and conversation save are all
        // handled inside the pipeline's verify + persist stages.
        // When fallback is active, only the conversation save above runs.

        // ── Fire-and-forget post-pipeline tasks ──

        // Smart auto-naming (update session name if still generic)
        const { smartAutoName } = require('../services/chatService');
        smartAutoName(activeConversation._id).catch(err =>
            logger.error('Smart auto-name failed', err)
        );

        // Save uploaded files to student's resource library (fire-and-forget)
        if (hasUploadedFiles) {
            (async () => {
                const uploadsDir = path.join(__dirname, '../uploads');
                try { await fs.mkdir(uploadsDir, { recursive: true }); } catch(e) {}

                for (let index = 0; index < uploadedFiles.length; index++) {
                    const file = uploadedFiles[index];
                    try {
                        const timestamp = Date.now();
                        const sanitizedName = file.originalname.replace(/[^a-zA-Z0-9.-]/g, '_');
                        const storedFilename = `${userId}_${timestamp}_${sanitizedName}`;
                        const filePath = path.join(uploadsDir, storedFilename);

                        const fileBuffer = await fs.readFile(file.path);
                        await fs.writeFile(filePath, fileBuffer);

                        const fileType = file.mimetype === 'application/pdf' ? 'pdf' : 'image';
                        let extractedText = '';
                        if (fileType === 'pdf') {
                            const pdfMatch = uploadPdfTexts.find(p => p.filename === file.originalname);
                            extractedText = pdfMatch?.text || '';
                        }

                        // Durable downscaled copy for cross-turn vision re-thread
                        // (survives ephemeral-disk loss). Best-effort.
                        const imageData = fileType === 'image' ? await downscaleToDataUrl(fileBuffer) : null;

                        const studentUpload = new StudentUpload({
                            // Reuse the _id we stamped onto the user message's
                            // attachments above so the transcript reference resolves.
                            _id: attachmentMeta[index].uploadId,
                            userId: user._id,
                            originalFilename: file.originalname,
                            storedFilename,
                            filePath,
                            fileType,
                            mimeType: file.mimetype,
                            fileSize: file.size,
                            extractedText: extractedText.substring(0, 10000),
                            imageData,
                            conversationId: activeConversation._id
                        });
                        await studentUpload.save();
                        logger.info('Upload saved', { uploadId: studentUpload._id, filename: file.originalname });

                        // Generate thumbnail in the background — best-effort,
                        // failure here doesn't affect the upload itself.
                        if (studentUpload.fileType === 'image') {
                            studentUpload.generateThumbnail()
                                .then(thumbPath => {
                                    if (thumbPath) {
                                        return studentUpload.save();
                                    }
                                })
                                .catch(err => logger.warn('Thumbnail generation failed', {
                                    uploadId: studentUpload._id,
                                    error: err.message
                                }));
                        }
                    } catch (saveError) {
                        logger.error('Error saving uploaded file', { filename: file.originalname, error: saveError.message });
                    }
                }

                // Clean up temp files after saving
                for (const file of uploadedFiles) {
                    if (file.path) {
                        try { fsSync.unlinkSync(file.path); } catch(e) {}
                    }
                }
            })().catch(err => logger.error('Upload persistence error', { error: err.message }));
        }

        // Quest + weekly challenge progress is owned by the pipeline:
        // utils/pipeline/persist.js → emitGamificationEvent. The previous
        // fire-and-forget updateQuestProgress here ran AFTER persist and
        // double-incremented quest progress on every problem-answered turn.

        // Course scaffold progression (engine shared with /api/course-chat)
        let courseProgressUpdate = pipelineResult.courseProgressUpdate;
        // Student-facing lesson progress (step label + the five phase buckets).
        // Returned on every course turn so LessonTracker repaints live instead
        // of only on page load.
        let lessonProgressUpdate = null;

        // Compact rail payload — lets the missed-number rail repaint on the very
        // turn <REVIEW_NEXT> fires instead of waiting for a page-load rehydrate.
        let actBootcampState = null;
        // ONE bootcamp payload shape, shared with the page-load path
        // (GET /api/course-sessions/... → clientSafeBootcamp). This used to be a
        // second, thinner shape carrying only {position,status,category} per
        // item, and the panel repaints from whichever arrived last: the student
        // saw the missed question on the card at page load and it VANISHED the
        // moment they sent their first message, because _missPreviewHtml bails
        // on a queue entry with no `prompt`. From then on the question existed
        // only in the chat stream — which is why a miss whose text failed to
        // load had no second surface to fall back on.
        // clientSafeBootcamp is what keeps the answer key out of the browser;
        // it is the only shape allowed to leave the server.
        const { clientSafeBootcamp } = require('../utils/actReview');
        const compactBootcamp = (bc) => (bc && bc.phase ? clientSafeBootcamp(bc) : null);

        // ── Key dispute: the tutor's own derivation disagreed with the stored key ──
        // Recorded for the bank audit (GET /api/admin/item-disputes), never
        // auto-actioned: a dispute is a candidate for human review, not a
        // verdict. Non-fatal — the student's reply is already on its way.
        if (pipelineResult.keyDispute) {
            try {
                const ItemKeyDispute = require('../models/itemKeyDispute');
                if (actReviewMiss && actReviewMiss.problemId) {
                    await ItemKeyDispute.create({
                        problemId: actReviewMiss.problemId,
                        testSessionId: actReviewMiss.testSessionId || null,
                        position: actReviewMiss.position,
                        userId,
                        conversationId: activeConversation._id,
                        studentAnswer: actReviewMiss.theirAnswer || null,
                        storedKey: actReviewMiss.correctOption || null,
                        tutorAnswer: pipelineResult.keyDispute.claimed || null,
                        source: 'act-review',
                    });
                    logger.warn('Item key disputed by the tutor', { problemId: actReviewMiss.problemId, tutorAnswer: pipelineResult.keyDispute.claimed });
                } else {
                    logger.warn('Tutor emitted KEY_DISPUTE outside an ACT review (no item to attach it to)', { userId, claimed: pipelineResult.keyDispute.claimed });
                }
            } catch (disputeErr) {
                logger.warn('Could not record item key dispute (non-fatal)', { error: disputeErr.message });
            }
        }

        // ── ACT bootcamp: advance the missed-items review ──
        // The tutor emits <REVIEW_NEXT> when the student has the current miss.
        // Advance the queue pointer here, on /api/chat (the path that teaches) —
        // NOT in courseAdapter, whose absence here is exactly why the old scaffold
        // never advanced. When the queue is worked down, flip to reassess so the
        // client offers a fresh (no-repeat) re-test.
        // The tag is not the only key: a student who has named the stored
        // answer advances whether or not the model remembered it.
        const reviewForced = !pipelineResult.reviewNext
            && require('../utils/pipeline/decide').reviewShouldAdvance(actReviewMiss, message, pipelineResult);
        if (reviewForced) logger.info('ACT review: advancing without <REVIEW_NEXT> — the student named the key', { userId });
        if ((pipelineResult.reviewNext || reviewForced) && user.activeCourseSessionId &&
            conversationContextForPrompt?.courseSession?.bootcamp?.phase === 'review') {
            try {
                const CourseSessionModel = require('../models/courseSession');
                const { advanceReview } = require('../utils/actReview');
                const csDoc = await CourseSessionModel.findById(user.activeCourseSessionId);
                const bc = csDoc && csDoc.bootcamp;
                if (bc && bc.phase === 'review' && Array.isArray(bc.queue)) {
                    const cur = bc.queue[bc.index || 0];
                    if (cur) cur.status = 'reviewed';
                    const { index, done, total } = advanceReview(bc);
                    bc.index = index;
                    if (done) {
                        bc.phase = 'reassess';
                        courseProgressUpdate = { event: 'review_complete', reviewedCount: total, readyToReassess: true };
                    } else {
                        courseProgressUpdate = { event: 'review_advanced', index, total };
                    }
                    csDoc.bootcamp = bc;
                    csDoc.markModified('bootcamp');
                    await csDoc.save();
                    actBootcampState = compactBootcamp(bc);
                    logger.info('ACT review advanced', { userId, index: bc.index, done, total });
                }
            } catch (advErr) {
                logger.warn('ACT review advance error (non-fatal)', { error: advErr.message });
            }
        }
        if (!actBootcampState) {
            actBootcampState = compactBootcamp(conversationContextForPrompt?.courseSession?.bootcamp);
        }

        // ── Course progression (shared engine) ──
        // Runs on EVERY course turn, not only when the model remembers a tag.
        // This endpoint is where chat.html sends all course messages, so this is
        // the path that has to advance the lesson; it used to carry an inline
        // copy gated on <SCAFFOLD_ADVANCE> and a student could work a whole
        // sitting with the bar frozen at 0% (owner report, 2026-07-29).
        // advanceCourseProgress is the same evidence-gated evaluator
        // /api/course-chat uses (stepEvaluator + MIN_CORRECT_FOR_ADVANCE), and
        // it also returns the student-facing progressUpdate payload.
        if (courseModeActive && user.activeCourseSessionId) {
            try {
                const CourseSessionModel = require('../models/courseSession');
                const csDoc = await CourseSessionModel.findById(user.activeCourseSessionId);
                // ACT prep is the test→review→re-test loop, NOT the scaffold:
                // its scaffold steps are never shown (the step anchor is nulled
                // above, the greeting is branched, the tracker renders the loop
                // view). Running the evidence-gated scaffold evaluator on
                // bootcamp turns advanced the module bar through content the
                // student never saw — and flipping the module to in_progress
                // permanently disarmed planStartModule's round-2+ retargeting.
                if (csDoc && csDoc.status === 'active' && !require('../utils/practiceTests').isPrepCourse(csDoc.courseId)) {
                    const courseCtx = loadCourseContext(csDoc);
                    if (courseCtx) {
                        const { advanceCourseProgress } = require('../utils/pipeline/courseAdapter');
                        const moduleData = courseCtx.scaffoldData;
                        const wasCorrect = pipelineResult.problemResult === 'correct' ? true
                            : pipelineResult.problemResult === 'incorrect' ? false
                            : null;

                        // A course turn means the module is underway — flip it out
                        // of 'available' immediately so the roster stops reading
                        // "0 of N modules" while the student is mid-lesson.
                        const activeMod = csDoc.modules.find(m => m.moduleId === csDoc.currentModuleId);
                        if (activeMod && activeMod.status === 'available') {
                            activeMod.status = 'in_progress';
                            activeMod.startedAt = activeMod.startedAt || new Date();
                            csDoc.markModified('modules');
                        }

                        const progression = await advanceCourseProgress({
                            courseSession: csDoc,
                            moduleData,
                            conversation: activeConversation,
                            wasCorrect,
                            // Explicit model signals stay honored as a fast path
                            // (verify extracts them; never regex the stripped
                            // text) — but they are no longer REQUIRED, which is
                            // what left progress frozen at 0%.
                            explicitAdvance: pipelineResult.scaffoldAdvance === true,
                            explicitModuleComplete: pipelineResult.moduleComplete === true,
                            isParentCourse: courseCtx.pathway?.audience === 'parent',
                            isCheckpoint: moduleData?.type === 'assessment'
                                || !!moduleData?.diagnosticMode
                                || !!courseCtx.currentModule?.isCheckpoint,
                        });

                        if (progression.courseProgressUpdate) {
                            courseProgressUpdate = progression.courseProgressUpdate;
                        }
                        lessonProgressUpdate = progression.progressUpdate || null;
                        if (csDoc.isModified()) await csDoc.save();

                        // Persist the advance marker. processScaffoldAdvance stamps
                        // `scaffoldAdvanced` on the in-memory last message, but the
                        // pipeline saved this conversation BEFORE progression runs
                        // and nothing saved it after — so the marker was lost on
                        // every advance (no stored message has ever carried it).
                        // Every "since the last advance" window in the evaluator
                        // then spanned the whole conversation: the practice gate
                        // counted every correct answer ever, and teaching steps'
                        // turn counts never reset (course audit, 2026-10-18).
                        const advEvent = progression.courseProgressUpdate && progression.courseProgressUpdate.event;
                        // A missed checkpoint closes that attempt too: the review
                        // that follows must not count toward the retake.
                        if (advEvent === 'scaffold_advance' || advEvent === 'module_complete' || advEvent === 'checkpoint_failed') {
                            const lastMsg = activeConversation.messages[activeConversation.messages.length - 1];
                            if (lastMsg && lastMsg._id) {
                                await Conversation.updateOne(
                                    { _id: activeConversation._id, 'messages._id': lastMsg._id },
                                    { $set: { 'messages.$.scaffoldAdvanced': true } }
                                );
                            }
                        }
                    }
                }
            } catch (courseErr) {
                logger.error('Course scaffold progression error', { error: courseErr.message });
            }
        }

        // ── Build IEP features for frontend ──
        const accom = user.iepPlan?.accommodations;
        const iepFeatures = accom ? {
            autoReadAloud: accom.audioReadAloud || false,
            showCalculator: accom.calculatorAllowed || false,
            useHighContrast: accom.largePrintHighContrast || false,
            extendedTimeMultiplier: accom.extendedTime ? 1.5 : 1.0,
            mathAnxietySupport: accom.mathAnxietySupport || false,
            chunkedAssignments: accom.chunkedAssignments || false,
            reducedDistraction: accom.reducedDistraction || false,
            breaksAsNeeded: accom.breaksAsNeeded || false,
            digitalMultiplicationChart: accom.digitalMultiplicationChart || false,
            customAccommodations: accom.custom || [],
            readingLevel: user.iepPlan?.readingLevel || null,
            preferredScaffolds: user.iepPlan?.preferredScaffolds || [],
        } : null;

        // ── Build response from pipeline result ──
        const xpForCurrentLevelStart = BRAND_CONFIG.cumulativeXpForLevel(user.level);
        const userXpInCurrentLevel = Math.max(0, user.xp - xpForCurrentLevelStart);

        const responseData = {
            text: aiResponseText,
            // ACT-prep tutor confirmed the student wants the real practice test:
            // tell the client to open the timed runner (script.js → openActTest).
            // Set from the pipeline (verify extracts <LAUNCH_PRACTICE_ACT>); the
            // tag itself is already stripped from aiResponseText.
            launchPracticeAct: pipelineResult.launchPracticeAct || false,
            // WHICH practice test: the active prep course's exam ('act' | 'sat' | 'psat' | 'preact').
            launchPracticeTest: pipelineResult.launchPracticeAct
                ? practiceTestKeyForCourse(
                    conversationContextForPrompt?.courseSession?.courseId,
                    // A bootcamp seeded from a PSAT/PreACT retests on that test.
                    conversationContextForPrompt?.courseSession?.bootcamp?.testId)
                : null,
            // Tells the browser this turn belongs to a NEW session, so it can
            // drop the previous one's transcript and board before painting.
            sessionRolled,
            sessionRecap,
            conversationId: String(activeConversation._id),
            userXp: userXpInCurrentLevel,
            userTotalXp: user.xp || 0,
            userLevel: user.level,
            xpNeeded: BRAND_CONFIG.xpRequiredForLevel(user.level),
            voiceId: currentTutor.cartesiaVoiceId,
            newlyUnlockedTutors: pipelineResult.tutorsUnlocked,
            avatarBuilderUnlocked: pipelineResult.avatarBuilderUnlocked || false,
            drawingSequence: pipelineResult.drawingSequence,
            visualCommands: pipelineResult.visualCommands,
            boardCommands: pipelineResult.boardCommands || [],
            // Fix B: signals the client to open an in-chat challenge card so the
            // student can prove out of the skill they're working on.
            launchChallenge: pipelineResult.launchChallenge || null,
            // Uploads that arrived on THIS turn, in servable form. The Living
            // Workspace docks them as Source Cards (spec §5.1: files live on
            // the board, not in a buried attachment tray). The full source list
            // for a conversation is derived from messages[].attachments on
            // history load; this is the live-turn delta.
            sourceUploads: attachmentMeta.length > 0
                ? attachmentMeta.map(a => ({ uploadId: String(a.uploadId), fileType: a.fileType, mimeType: a.mimeType }))
                : [],
            // The in-focus problem's source link (spec §5.4), straight from the
            // ledger the pipeline just updated — the client paints the "from my
            // worksheet" chip from this. Null when the problem isn't linked.
            boardSource: activeConversation.boardLedger?.current?.sourceRef || null,
            // Notebook cards minted this turn (AHA moments, activated
            // reminders) — the client celebrates them (spec §7).
            learningCards: pipelineResult.learningCards || [],
            // Tutor-proposed idea for the notebook (§7.6) — student confirms.
            ideaSuggestion: pipelineResult.ideaSuggestion || null,
            // Tutor pointing at a board line (§8) — client highlights it.
            boardPoint: pipelineResult.boardPoint || null,
            xpCommands: pipelineResult.xpCommands || [],
            visualTabCommands: pipelineResult.visualTabCommands || [],
            boardContext: pipelineResult.boardContext,
            iepFeatures,
            iepGoalUpdates: pipelineResult.iepGoalUpdates?.length > 0 ? pipelineResult.iepGoalUpdates : null,
            problemResult: pipelineResult.problemResult,
            // Right after a miss on the same problem — the client stamps the
            // reply "Comeback!" (the Bounce Back quest counts these too).
            comeback: pipelineResult.comeback || false,
            currentSkillId: pipelineResult.activeSkillId || masteryContext?.skillId || null,
            // errorAnnotation removed from student response — the misconception
            // detector is too inconsistent to surface a clinical label to
            // students. Diagnosis still runs server-side for tutor strategy
            // and teacher-facing analytics.
            isParallelExample: pipelineResult.isParallelExample || false,
            sessionStats: pipelineResult.sessionStats,
            xpLadder: {
                ...pipelineResult.xpBreakdown,
                leveledUp: pipelineResult.leveledUp,
            },
            coins: user.wallet?.coins ?? 0,
            coinsAwarded: pipelineResult.coinsAwarded || 0,
            aiTimeUsed: pipelineResult.aiTimeUsed,
            freeWeeklySecondsRemaining: pipelineResult.freeWeeklySecondsRemaining,
            courseProgress: courseProgressUpdate || courseProgressFromMoveOn || null,
            progressUpdate: lessonProgressUpdate || null,
            actBootcamp: actBootcampState,
            // Unit test-out offered this turn (utils/courseMoveOn): a button under
            // the tutor's reply that starts the unit checkpoint.
            inlineCta: courseTestOutOffer ? {
                type: 'launch-unit-test-out',
                label: `Take the ${courseTestOutOffer.title}`,
                emoji: '🎯',
                courseSessionId: courseTestOutOffer.courseSessionId,
                title: courseTestOutOffer.title,
            } : undefined,
            suggestions: pipelineResult.suggestions || null,
            gamification: pipelineResult.gamification || null,
            nextActions: pipelineResult.nextActions || [],
            reviewSummary: pipelineResult.reviewSummary || null,
            // Mastery mode: badge celebration data
            currentPhase: activeConversation.phaseState?.currentPhase || null,
            masteryCompleted: pipelineResult.masteryCompleted || false,
            masterySuccess: pipelineResult.masterySuccess || false,
            badgeAwarded: pipelineResult.badgeAwarded || null,
            // Pipeline internals (tutor-quality grades, mood/fatigue, knowledge
            // estimates, plan target) went to EVERY student's browser on every
            // turn, and nothing client-side reads them (QA handoff 2026-10-14
            // §4). Staff can still ask for them explicitly.
            ...debugPipelinePayload(req, pipelineResult),
        };

        // ── Student-move delegation payload ──
        // When this turn was delegated from POST /api/student-moves, surface the
        // server-authoritative tile verdict alongside the tutor's reaction so the
        // board updates and the coaching land in ONE round-trip. Absent for a
        // normal /api/chat turn (req.studentMove is undefined) → zero impact.
        if (req.studentMove) {
            responseData.verifiedMove = req.studentMove.verifiedMove;
            responseData.normalized = req.studentMove.normalized;
        }

        if (useStreaming) {
            if (sseKeepalive) sseKeepalive.stop();
            if (!clientDisconnected) {
                try {
                    res.write(`data: ${JSON.stringify({ type: 'complete', data: responseData })}\n\n`);
                    res.end();
                } catch (writeErr) {
                    logger.error('Failed to send stream completion event', { error: writeErr.message });
                }
            }
        } else {
            res.json(responseData);
        }

    } catch (error) {
        logger.error('Chat route failed', error);
        if (sseKeepalive) sseKeepalive.stop();
        // Prevent "headers already sent" crash during streaming mode
        if (res.headersSent) {
            try {
                res.write(`data: ${JSON.stringify({ type: 'error', message: 'Something went wrong. Please try again.' })}\n\n`);
                res.end();
            } catch (writeErr) {
                logger.error('Failed to send error event on stream', { error: writeErr.message });
            }
        } else {
            res.status(500).json({ message: "An internal server error occurred." });
        }
    }

    } finally {
        // Clean up temp files if not already handled (error path)
        if (req.files && req.files.length > 0) {
            req.files.forEach(file => {
                if (file.path) {
                    try { fsSync.unlinkSync(file.path); } catch(e) {}
                }
            });
        }
        // Always release the per-user lock so the next message can proceed
        releaseLock();
    }
}

// Mount the extracted handler on the chat router with its original middleware
// chain — /api/chat behaves exactly as before.
router.post('/', isAuthenticated, promptInjectionFilter, conditionalUpload, conditionalValidation, runStudentTurn);

// Handle parent-teacher conference chat
async function handleParentChat(req, res, parentId, childId, message) {
    try {
        // Verify parent has access to this child
        const parent = await User.findById(parentId);
        if (!parent || !parent.children || !parent.children.some(c => c._id.toString() === childId)) {
            return res.status(403).json({ message: "You don't have access to this child's information." });
        }

        // Fetch child's complete information
        const child = await User.findById(childId).lean();
        if (!child) {
            return res.status(404).json({ message: "Child not found." });
        }

        // Get child's recent conversations for context
        const recentSessions = await Conversation.find({ userId: childId })
            .sort({ lastActivity: -1 })
            .limit(10)
            .select('summary currentTopic strugglingWith problemsAttempted problemsCorrect activeMinutes lastActivity')
            .lean();

        // Get child's curriculum context if they have a teacher
        let curriculumContext = null;
        if (child.teacherId) {
            try {
                const curriculum = await Curriculum.getActiveCurriculum(child.teacherId);
                if (curriculum && curriculum.autoSyncWithAI) {
                    curriculumContext = curriculum.getAIContext();
                }
            } catch (error) {
                logger.error('Error fetching curriculum context', error);
            }
        }

        // Get or create parent conversation for this child
        let parentConversation = await Conversation.findOne({
            userId: parentId,
            'metadata.childId': childId
        });

        if (!parentConversation) {
            parentConversation = new Conversation({
                userId: parentId,
                messages: [],
                metadata: { childId: childId, conversationType: 'parent-teacher' }
            });
        }

        if (!message || typeof message !== 'string' || message.trim() === '') {
            return res.status(400).json({ error: 'Message content is required.' });
        }
        parentConversation.messages.push({ role: 'user', content: message.trim() });

        // Get the tutor personality the student uses
        const selectedTutorKey = child.selectedTutorId && TUTOR_CONFIG[child.selectedTutorId]
            ? child.selectedTutorId
            : "default";
        const currentTutor = TUTOR_CONFIG[selectedTutorKey];

        // Build system prompt for parent-teacher conference
        const systemPrompt = generateParentTeacherPrompt(child, recentSessions, curriculumContext, parent, currentTutor);

        const recentMessages = parentConversation.messages.slice(-MAX_HISTORY_LENGTH_FOR_AI);
        const formattedMessages = recentMessages
            .filter(msg => ['user', 'assistant'].includes(msg.role) && msg.content)
            .map(msg => ({ role: msg.role, content: msg.content }));

        const messagesForAI = [{ role: 'system', content: systemPrompt }, ...formattedMessages];

        // The system prompt travels as messagesForAI[0]. It used to ALSO be passed
        // as options.system, which reads load-bearing but never was: openaiClient
        // has no such option, and anthropicClient's buildBody derives system purely
        // from splitSystemAndMessages(messages). The danger of leaving it was that
        // the next reader deletes the "duplicate" — and picks the working one.
        // The request scope only knows the parent (req.user). This prompt is
        // about the CHILD — first name ~25 times, grade, course, IEP — with the
        // parent's name beside it, so build the context that hides both and
        // restores each to its own placeholder in the reply.
        const parentFirst = `${parent.firstName || ''}`.trim();
        const parentLast = `${parent.lastName || ''}`.trim();
        const parentNames = {};
        if (parentFirst && parentLast) parentNames[`${parentFirst} ${parentLast}`] = '[Parent]';
        if (parentLast.length > 1) parentNames[parentLast] = '[Parent]';
        if (parentFirst.length > 1) parentNames[parentFirst] = '[Parent]';
        const parentChatAnonContext = createAnonymizationContext(child, {
            additionalNames: parentNames,
            names: parentFirst ? { parent: parentFirst } : {}
        });

        const completion = await callLLM(PRIMARY_CHAT_MODEL, messagesForAI, {
            temperature: 0.7,
            max_tokens: 800,
            anonContext: parentChatAnonContext
        });

        let aiResponseText = completion.choices[0]?.message?.content?.trim() || "I apologize, I'm having trouble responding right now.";

        parentConversation.messages.push({ role: 'assistant', content: aiResponseText });
        parentConversation.lastActivity = new Date();
        await parentConversation.save();

        res.json({
            text: aiResponseText,
            // No XP fields (parent chat awards nothing; zeros read as progress).
            specialXpAwarded: "",
            voiceId: currentTutor.cartesiaVoiceId,
            tutorName: currentTutor.name,
            tutorImage: currentTutor.image,
            newlyUnlockedTutors: [],
            drawingSequence: null
        });

    } catch (error) {
        logger.error('Parent chat failed', error);
        res.status(500).json({ message: "An internal server error occurred." });
    }
}

// Deduct XP for premium hint levels (level 2+)
// Frontend calls this BEFORE sending the hint request through chat
// Track session time - receives heartbeat updates from frontend
// Accumulates precise seconds and derives minutes for display
// Optimized: uses req.user from Passport (no extra findById) and atomic $inc updates
// PATCH /api/chat/reaction
// Persist an emoji reaction on a message in the user's active conversation.
// (Frontend: public/js/script.js addReaction → was 404ing, no route existed.)
router.patch('/reaction', isAuthenticated, async (req, res) => {
    const { messageIndex, reaction } = req.body;
    if (typeof messageIndex !== 'number' || messageIndex < 0) {
        return res.status(400).json({ success: false, message: 'Valid messageIndex is required.' });
    }
    try {
        const convoId = req.user.activeConversationId;
        if (!convoId) {
            return res.status(404).json({ success: false, message: 'No active conversation.' });
        }
        // Scope by userId so a user can only react on their own conversation.
        const convo = await Conversation.findOne({ _id: convoId, userId: req.user._id });
        if (!convo || !Array.isArray(convo.messages) || messageIndex >= convo.messages.length) {
            return res.status(404).json({ success: false, message: 'Message not found.' });
        }
        convo.messages[messageIndex].reaction = reaction || null;
        await convo.save();
        res.json({ success: true });
    } catch (error) {
        console.error('Error saving reaction:', error);
        res.status(500).json({ success: false, message: 'Could not save reaction.' });
    }
});

router.post('/track-time', isAuthenticated, async (req, res) => {
    try {
        const { activeSeconds } = req.body;
        const userId = req.user?._id;

        if (!userId) return res.status(401).json({ message: "Not authenticated." });
        if (activeSeconds === undefined || activeSeconds < 0) {
            return res.status(400).json({ message: "Valid activeSeconds is required" });
        }

        // Dashboards load the same SessionManager; only a student studying
        // accrues tutoring time (utils/tutoringTimeEligibility.js).
        if (!shouldCountTutoringTime(req)) {
            return res.status(200).json({ message: "Not tutoring time (not counted)", counted: false });
        }

        // Don't track if less than 1 second
        if (activeSeconds < 1) {
            return res.status(200).json({ message: "Time tracked (below minimum)" });
        }

        // Use req.user (already loaded by Passport deserializeUser) instead of re-querying
        const user = req.user;

        // WEEKLY RESET: Check if we need to reset weekly counters
        const now = new Date();
        const lastReset = user.lastWeeklyReset ? new Date(user.lastWeeklyReset) : new Date(0);
        const daysSinceReset = (now - lastReset) / (1000 * 60 * 60 * 24);
        const needsWeeklyReset = daysSinceReset >= 7;

        // Initialize base seconds from minutes if tracking fields haven't been set yet
        const baseTotalSeconds = user.totalActiveSeconds || (user.totalActiveTutoringMinutes || 0) * 60;
        const baseWeeklySeconds = user.weeklyActiveSeconds || (user.weeklyActiveTutoringMinutes || 0) * 60;

        // Build atomic update for user
        let userUpdate;
        if (needsWeeklyReset) {
            logger.info('Weekly time tracking reset', { userId, weeklyActiveMin: user.weeklyActiveTutoringMinutes || 0, weeklyAIMin: Math.floor((user.weeklyAISeconds || 0) / 60) });
            // NOTE: weeklyAISeconds is deliberately NOT reset here. The free-AI
            // quota is MONTHLY (anchored on lastAIQuotaReset, owned by
            // middleware/usageGate.js); this 7-day reset only covers the weekly
            // engagement counters. Zeroing weeklyAISeconds here (the old weekly-
            // quota behavior) silently refilled a student's 30 free minutes every
            // week — tutor responses kept firing after "No AI time left".
            const newTotalSeconds = baseTotalSeconds + activeSeconds;
            userUpdate = {
                $set: {
                    totalActiveSeconds: newTotalSeconds,
                    totalActiveTutoringMinutes: Math.floor(newTotalSeconds / 60),
                    weeklyActiveSeconds: activeSeconds,
                    weeklyActiveTutoringMinutes: Math.floor(activeSeconds / 60),
                    lastWeeklyReset: now
                }
            };
        } else {
            const newTotalSeconds = baseTotalSeconds + activeSeconds;
            const newWeeklySeconds = baseWeeklySeconds + activeSeconds;
            userUpdate = {
                $set: {
                    totalActiveSeconds: newTotalSeconds,
                    totalActiveTutoringMinutes: Math.floor(newTotalSeconds / 60),
                    weeklyActiveSeconds: newWeeklySeconds,
                    weeklyActiveTutoringMinutes: Math.floor(newWeeklySeconds / 60)
                }
            };
        }

        // Build conversation update (atomic $inc, no find+save needed)
        const conversationUpdatePromise = user.activeConversationId
            ? Conversation.findOneAndUpdate(
                { _id: user.activeConversationId, isActive: true },
                {
                    $inc: { activeSeconds: activeSeconds },
                    $set: { lastActivity: now }
                },
                { new: true }
            ).then(conv => {
                // Derive activeMinutes from updated activeSeconds
                if (conv) {
                    return Conversation.updateOne(
                        { _id: conv._id },
                        { $set: { activeMinutes: Math.floor(conv.activeSeconds / 60) } }
                    );
                }
            })
            : Promise.resolve();

        // Run user and conversation updates in parallel
        const [updatedUser] = await Promise.all([
            User.findByIdAndUpdate(userId, userUpdate, { new: true, select: 'totalActiveTutoringMinutes weeklyActiveTutoringMinutes totalActiveSeconds weeklyActiveSeconds' }),
            conversationUpdatePromise
        ]);

        res.status(200).json({
            message: "Time tracked successfully",
            totalMinutes: updatedUser.totalActiveTutoringMinutes,
            weeklyMinutes: updatedUser.weeklyActiveTutoringMinutes,
            totalSeconds: updatedUser.totalActiveSeconds,
            weeklySeconds: updatedUser.weeklyActiveSeconds
        });

    } catch (error) {
        logger.error('Track time failed', error);
        res.status(500).json({ message: "Failed to track time" });
    }
});

/**
 * GET /api/chat/last-session
 * Fetch the last conversation session with context for personalized greeting
 */
router.get('/last-session', isAuthenticated, async (req, res) => {
    try {
        const userId = req.user._id;

        // Find the most recent COMPLETED conversation (not active, has meaningful content)
        const lastConversation = await Conversation.findOne({
            userId: userId,
            isActive: false, // Only completed sessions
            $or: [
                { summary: { $exists: true, $nin: [null, ''] } },
                { currentTopic: { $exists: true, $nin: [null, ''] } },
                { strugglingWith: { $exists: true, $nin: [null, ''] } }
            ]
        })
        .sort({ lastActivity: -1 })
        .limit(1)
        .select('summary currentTopic strugglingWith lastActivity problemsAttempted problemsCorrect lastProblemState')
        .lean();

        if (!lastConversation) {
            return res.json({ hasLastSession: false });
        }

        // Calculate how long ago the session was
        const hoursAgo = Math.floor((Date.now() - new Date(lastConversation.lastActivity).getTime()) / (1000 * 60 * 60));

        res.json({
            hasLastSession: true,
            summary: lastConversation.summary,
            currentTopic: lastConversation.currentTopic,
            strugglingWith: lastConversation.strugglingWith,
            problemsAttempted: lastConversation.problemsAttempted || 0,
            problemsCorrect: lastConversation.problemsCorrect || 0,
            hoursAgo: hoursAgo,
            lastProblemState: lastConversation.lastProblemState || null,
        });

    } catch (error) {
        logger.error('Fetch last session failed', error);
        res.status(500).json({ message: "Failed to fetch last session" });
    }
});

/**
 * GET /api/chat/resume-context
 * Get context for "Continue where you left off" banner
 * Checks active sessions first, then falls back to recent completed sessions
 */
router.get('/resume-context', isAuthenticated, async (req, res) => {
    try {
        const userId = req.user._id;
        const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

        // First, check for active sessions with meaningful content
        let session = await Conversation.findOne({
            userId,
            isActive: true,
            lastActivity: { $gte: sevenDaysAgo },
            'messages.1': { $exists: true } // At least 2 messages
        })
        .sort({ lastActivity: -1 })
        .select('_id topic topicEmoji conversationName customName currentTopic strugglingWith lastActivity messages problemsAttempted problemsCorrect conversationType')
        .lean();

        // If no active session, check for recent completed sessions
        if (!session) {
            session = await Conversation.findOne({
                userId,
                isActive: false,
                lastActivity: { $gte: sevenDaysAgo },
                'messages.1': { $exists: true }
            })
            .sort({ lastActivity: -1 })
            .select('_id topic topicEmoji conversationName customName currentTopic strugglingWith lastActivity messages problemsAttempted problemsCorrect conversationType summary')
            .lean();
        }

        if (!session) {
            return res.json({ hasResumeContext: false });
        }

        // Get last few messages for context
        const recentMessages = session.messages.slice(-4);
        const lastUserMessage = [...recentMessages].reverse().find(m => m.role === 'user');
        const lastAiMessage = [...recentMessages].reverse().find(m => m.role === 'assistant');

        // Calculate time since last activity
        const msSinceActivity = Date.now() - new Date(session.lastActivity).getTime();
        const hoursSince = Math.floor(msSinceActivity / (1000 * 60 * 60));
        const daysSince = Math.floor(hoursSince / 24);

        let timeAgo;
        if (hoursSince < 1) timeAgo = 'Just now';
        else if (hoursSince < 24) timeAgo = `${hoursSince} hour${hoursSince > 1 ? 's' : ''} ago`;
        else if (daysSince === 1) timeAgo = 'Yesterday';
        else timeAgo = `${daysSince} days ago`;

        // Determine display name
        const displayName = session.customName || session.currentTopic || session.topic || session.conversationName || 'Math Session';

        res.json({
            hasResumeContext: true,
            sessionId: session._id,
            displayName,
            topic: session.currentTopic || session.topic,
            topicEmoji: session.topicEmoji || '📚',
            strugglingWith: session.strugglingWith,
            timeAgo,
            isActive: session.isActive !== false,
            conversationType: session.conversationType,
            stats: {
                messageCount: session.messages.length,
                problemsAttempted: session.problemsAttempted || 0,
                problemsCorrect: session.problemsCorrect || 0
            },
            lastContext: {
                userMessage: lastUserMessage?.content?.substring(0, 100) || null,
                aiMessage: lastAiMessage?.content?.substring(0, 150) || null
            },
            summary: session.summary || null
        });

    } catch (error) {
        logger.error('Fetch resume context failed', error);
        res.status(500).json({ message: "Failed to fetch resume context" });
    }
});

// A conversation is an IN-PROGRESS session (not a fresh visit) once the student
// has sent at least one message in it. A greeting request against such a
// conversation is a re-mount/refocus within the session, not a new arrival, so
// the tutor should continue rather than inject a duplicate greeting. Pure +
// exported for unit testing.
function isInProgressSession(conversation) {
    return !!(conversation
        && Array.isArray(conversation.messages)
        && conversation.messages.some(m => m && m.role === 'user'));
}

// ========== GREETING HANDLER: AI-initiated conversation ==========
// Builds a context-rich "ghost message" the user doesn't see,
// but the AI responds to naturally - creating the illusion of AI initiating
// A debrief older than this is water under the bridge — the student moved on,
// and "here's how your Growth Check went" three weeks later is noise.
const GROWTH_DEBRIEF_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Atomically take the pending debrief: return it AND clear it in one write.
 *
 * The claim has to be atomic because a chat load can fire more than one
 * request that would deliver it (the client's debrief request, a retry, a
 * second tab). Read-then-clear would let two of them read the same summary and
 * tell the student their results twice. `new: false` hands back the document
 * as it was BEFORE the unset, so exactly one caller gets the summary and
 * everyone else gets null.
 *
 * @returns {Object|null} the summary, or null if there was nothing to claim
 */
async function claimPendingGrowthDebrief(userId) {
    try {
        const before = await User.findOneAndUpdate(
            { _id: userId, 'learningProfile.pendingGrowthCheckDebrief.summary': { $exists: true } },
            { $unset: { 'learningProfile.pendingGrowthCheckDebrief': 1 } },
            { new: false, projection: { 'learningProfile.pendingGrowthCheckDebrief': 1 } }
        ).lean();

        const pending = before?.learningProfile?.pendingGrowthCheckDebrief;
        if (!pending?.summary) return null;

        const age = Date.now() - new Date(pending.createdAt || 0).getTime();
        if (Number.isFinite(age) && age > GROWTH_DEBRIEF_MAX_AGE_MS) {
            logger.info('Discarded stale growth check debrief', { userId, ageDays: Math.round(age / 86400000) });
            return null;
        }
        return pending.summary;
    } catch (err) {
        logger.warn('Claiming pending growth debrief failed', { error: err.message });
        return null;
    }
}

/**
 * THE COMPLETION MOMENT, in the tutor's voice.
 *
 * A Growth Check ends inside the FloatingScreener — outside the transcript —
 * so the student used to get a stats card and silence from a tutor who had
 * just said "come back here when you're done." routes/screener.js stashes the
 * summary (utils/growthSummary.js) as learningProfile.pendingGrowthCheckDebrief
 * on completion; this delivers it and clears it.
 *
 * Open chat is the student's lead (see the lesson-state policy), so the
 * debrief SUGGESTS exactly one next step and starts nothing.
 */
async function handleGrowthCheckDebrief(req, res, userId) {
    try {
        const user = await User.findById(userId);
        if (!user) return res.status(404).json({ message: 'User not found.' });

        // Claim first: whoever wins the claim owes the message. A second
        // request (retry, second tab) gets null and stays silent.
        const summary = await claimPendingGrowthDebrief(userId);
        if (!summary) {
            // Nothing owed — already delivered, stale, or none was persisted.
            return res.json({ text: '', debriefDelivered: false });
        }

        const selectedTutorKey = user.selectedTutorId && TUTOR_CONFIG[user.selectedTutorId]
            ? user.selectedTutorId
            : 'default';
        const currentTutor = TUTOR_CONFIG[selectedTutorKey];

        let debriefText = '';
        try {
            const systemPrompt = generateSystemPrompt(user.toObject(), currentTutor, null, 'student', null, null, null, [], null, null);
            const completion = await callLLM(PRIMARY_CHAT_MODEL, [
                { role: 'system', content: systemPrompt },
                { role: 'system', content: buildDebriefInstruction(summary) },
                { role: 'user', content: '[The student just finished their Growth Check and is back in chat.]' }
            ], withAnonContext(user, { temperature: 0.6, max_tokens: 300 }));
            debriefText = rehydrateFor(user, completion.choices?.[0]?.message?.content?.trim()) || '';
        } catch (llmErr) {
            logger.warn('Growth check debrief generation failed, using fallback', { error: llmErr.message });
        }

        if (!debriefText) {
            debriefText = fallbackDebriefText(summary, user.firstName);
        }

        // IEP reading level enforcement (same contract as the greeting path)
        const iepLevel = user.iepPlan?.readingLevel || null;
        if (iepLevel) {
            try {
                const readCheck = checkReadingLevel(debriefText, iepLevel);
                if (!readCheck.passes) {
                    const simplified = await callLLM(PRIMARY_CHAT_MODEL, [
                        { role: 'system', content: buildSimplificationPrompt(debriefText, readCheck.targetGrade, user.firstName || 'the student') }
                    ], withAnonContext(user, { temperature: 0.3, max_tokens: 300 }));
                    const simplifiedText = rehydrateFor(user, simplified.choices?.[0]?.message?.content?.trim());
                    if (simplifiedText && simplifiedText.length > 20) debriefText = simplifiedText;
                }
            } catch (err) {
                logger.warn('Growth check debrief simplification failed', { error: err.message });
            }
        }

        // Land it in the transcript so the wrap-up survives a refresh.
        try {
            let conversation = user.activeConversationId
                ? await Conversation.findById(user.activeConversationId)
                : null;
            if (!conversation || !conversation.isActive || conversation.isMastery || isSessionStale(conversation)) {
                conversation = new Conversation({ userId: user._id, messages: [], isMastery: false });
                user.activeConversationId = conversation._id;
                await user.save();
            }
            conversation.messages.push({
                role: 'assistant',
                content: debriefText,
                timestamp: new Date(),
                tutorId: selectedTutorKey
            });
            touchSession(conversation);
            await conversation.save();
        } catch (convErr) {
            logger.warn('Growth check debrief conversation save failed', { error: convErr.message });
        }

        logger.info('Growth check debrief delivered', { userId, growthStatus: summary.growthStatus });

        const xpProgress = BRAND_CONFIG.xpProgress(user.xp);
        return res.json({
            text: debriefText,
            debriefDelivered: true,
            growthSummary: summary,
            voiceId: currentTutor.cartesiaVoiceId,
            userXp: xpProgress.xpForCurrentLevel,
            userTotalXp: user.xp || 0,
            userLevel: xpProgress.level,
            xpNeeded: xpProgress.xpForNextLevel,
        });

    } catch (error) {
        logger.error('Growth check debrief handler error', error);
        return res.status(500).json({ message: 'Failed to deliver growth check debrief.' });
    }
}

/**
 * THE WARM-UP'S CLOSING LINE, in the tutor's voice.
 *
 * Mirrors handleGrowthCheckDebrief. The difference is provenance: a Growth
 * Check leaves a server-side summary to claim, while the warm-up's results
 * come up from the client — so utils/reviewWarmupDebrief.js bounds them to
 * {skillId, correct, skipped} rows and resolves every name on the server.
 * Nothing the browser sent is spoken verbatim. An empty or unparseable
 * payload means nothing is owed, and the tutor stays quiet rather than
 * reacting to a warm-up that didn't happen.
 */
async function handleReviewWarmupDebrief(req, res, userId) {
    try {
        const user = await User.findById(userId);
        if (!user) return res.status(404).json({ message: 'User not found.' });

        const summary = normalizeWarmupResults(req.body.reviewWarmupDebrief);
        if (!summary) {
            return res.json({ text: '', debriefDelivered: false });
        }

        const selectedTutorKey = user.selectedTutorId && TUTOR_CONFIG[user.selectedTutorId]
            ? user.selectedTutorId
            : 'default';
        const currentTutor = TUTOR_CONFIG[selectedTutorKey];

        let debriefText = '';
        try {
            const systemPrompt = generateSystemPrompt(user.toObject(), currentTutor, null, 'student', null, null, null, [], null, null);
            const completion = await callLLM(PRIMARY_CHAT_MODEL, [
                { role: 'system', content: systemPrompt },
                { role: 'system', content: buildWarmupDebriefInstruction(summary) },
                { role: 'user', content: '[The student just finished a review warm-up and is back in chat.]' }
            ], withAnonContext(user, { temperature: 0.6, max_tokens: 220 }));
            debriefText = rehydrateFor(user, completion.choices?.[0]?.message?.content?.trim()) || '';
        } catch (llmErr) {
            logger.warn('Review warm-up debrief generation failed, using fallback', { error: llmErr.message });
        }

        if (!debriefText) {
            debriefText = fallbackWarmupDebriefText(summary, user.firstName);
        }

        // IEP reading level enforcement (same contract as the greeting path)
        const iepLevel = user.iepPlan?.readingLevel || null;
        if (iepLevel) {
            try {
                const readCheck = checkReadingLevel(debriefText, iepLevel);
                if (!readCheck.passes) {
                    const simplified = await callLLM(PRIMARY_CHAT_MODEL, [
                        { role: 'system', content: buildSimplificationPrompt(debriefText, readCheck.targetGrade, user.firstName || 'the student') }
                    ], withAnonContext(user, { temperature: 0.3, max_tokens: 220 }));
                    const simplifiedText = rehydrateFor(user, simplified.choices?.[0]?.message?.content?.trim());
                    if (simplifiedText && simplifiedText.length > 20) debriefText = simplifiedText;
                }
            } catch (err) {
                logger.warn('Review warm-up debrief simplification failed', { error: err.message });
            }
        }

        // Quote the missed problem(s) under the line, so "shore it up" has the
        // problem in the transcript for the next turn to work from.
        if (summary.missedProblemIds.length) {
            try {
                const Problem = require('../models/problem');
                const docs = await Problem.find({ problemId: { $in: summary.missedProblemIds } }, { problemId: 1, prompt: 1 }).lean();
                const byId = new Map(docs.map((d) => [d.problemId, d.prompt]));
                const block = missedProblemsBlock(summary.missedProblemIds.map((id) => byId.get(id)));
                if (block) debriefText = `${debriefText}\n\n${block}`;
            } catch (err) {
                logger.warn('Review warm-up debrief problem lookup failed', { error: err.message });
            }
        }

        // Land it in the transcript so the wrap-up survives a refresh.
        try {
            let conversation = user.activeConversationId
                ? await Conversation.findById(user.activeConversationId)
                : null;
            if (!conversation || !conversation.isActive || conversation.isMastery || isSessionStale(conversation)) {
                conversation = new Conversation({ userId: user._id, messages: [], isMastery: false });
                user.activeConversationId = conversation._id;
                await user.save();
            }
            conversation.messages.push({
                role: 'assistant',
                content: debriefText,
                timestamp: new Date(),
                tutorId: selectedTutorKey
            });
            touchSession(conversation);
            await conversation.save();
        } catch (convErr) {
            logger.warn('Review warm-up debrief conversation save failed', { error: convErr.message });
        }

        logger.info('Review warm-up debrief delivered', { userId, correct: summary.correct, answered: summary.answered, rusty: summary.rusty.length });

        const xpProgress = BRAND_CONFIG.xpProgress(user.xp);
        return res.json({
            text: debriefText,
            debriefDelivered: true,
            warmupSummary: summary,
            voiceId: currentTutor.cartesiaVoiceId,
            userXp: xpProgress.xpForCurrentLevel,
            userTotalXp: user.xp || 0,
            userLevel: xpProgress.level,
            xpNeeded: xpProgress.xpForNextLevel,
        });
    } catch (error) {
        logger.error('Review warm-up debrief handler error', error);
        return res.status(500).json({ message: 'Failed to deliver warm-up debrief.' });
    }
}

async function handleGreetingRequest(req, res, userId) {
    try {
        const user = await User.findById(userId);
        if (!user) return res.status(404).json({ message: "User not found." });

        // Reuse the current active conversation if it's recent and not a
        // course/mastery session. This prevents duplicate conversations when
        // the student refreshes the page or the frontend re-sends the greeting.
        // Demo clones always start fresh — their pre-seeded conversations are
        // for teacher/parent dashboard views, not the student's own chat.
        let activeConversation = null;
        const loginSessionId = getLoginSessionId(req);

        if (user.activeConversationId && !user.isDemoClone) {
            const existing = await Conversation.findById(user.activeConversationId);
            if (
                existing &&
                existing.isActive &&
                !existing.isMastery &&
                existing.conversationType !== 'course' &&
                // Same boundary the message path uses (isSessionStale). This was
                // a second, hand-rolled 30-minute constant; two copies of the
                // session window can drift apart, and then the greeting and the
                // first message disagree about which conversation this is.
                !isSessionStale(existing) &&
                // Rule 2: a new login gets a clean slate. This is also the check
                // that keeps rule 1 intact — returning from voice reaches this
                // greeting on the SAME login, so the marker matches and the
                // transcript below is replayed instead of being started over.
                !isForeignLoginSession(existing, loginSessionId)
            ) {
                // Recent, non-course, non-mastery conversation — reuse it
                activeConversation = existing;
            }
        }

        if (!activeConversation) {
            activeConversation = new Conversation({ userId: user._id, messages: [], isMastery: false, loginSessionId });
            user.activeConversationId = activeConversation._id;
            await user.save();
        }
        // Adopt an unmarked conversation. Persisted immediately because the
        // branches below return early via findByIdAndUpdate — an in-memory
        // claim alone would be dropped, and the conversation would keep being
        // re-adopted by every login instead of ever rolling.
        if (loginSessionId && !activeConversation.loginSessionId) {
            claimLoginSession(activeConversation, loginSessionId);
            await Conversation.updateOne({ _id: activeConversation._id }, { $set: { loginSessionId } });
        }

        // ── Continuation: returning to chat from the voice tutor ──
        // The voice tutor's end-session writes a "[Voice session ... just ended]"
        // continuity marker into this same conversation (see voiceTutor.js). When
        // the student lands back on chat.html the greeting fires again — but this
        // is a continuation of an in-progress session, not a new visit, so a fresh
        // greeting would feel like "a new conversation began". Detect the marker
        // and stay silent: the tutor already has the full session context, the
        // student just keeps going.
        if (activeConversation.messages && activeConversation.messages.length > 0) {
            const lastMsg = activeConversation.messages[activeConversation.messages.length - 1];
            const cameBackFromVoice = lastMsg
                && lastMsg.role === 'assistant'
                && typeof lastMsg.content === 'string'
                && lastMsg.content.startsWith('[Voice session');

            if (cameBackFromVoice) {
                const contTutorKey = user.selectedTutorId && TUTOR_CONFIG[user.selectedTutorId] ? user.selectedTutorId : "default";
                const contTutor = TUTOR_CONFIG[contTutorKey];
                await Conversation.findByIdAndUpdate(activeConversation._id, { lastActivity: new Date() });

                // Recent tail to paint into the chat transcript so the just-finished
                // voice exchange shows up as bubbles (continuity is visible, not just
                // implicit). The "[Voice session ... just ended]" marker is an
                // LLM-facing recap — strip it so it never renders as a student bubble.
                const visibleMessages = activeConversation.messages
                    .slice(-50)
                    .filter(m => !(
                        m.role === 'assistant'
                        && typeof m.content === 'string'
                        && m.content.startsWith('[Voice session')
                    ))
                    .map(m => ({
                        role: m.role,
                        content: m.content,
                        // When it was SENT — without it the client stamps every
                        // restored message with the reload time (audit 2026-10-15).
                        timestamp: m.timestamp || null,
                        workCheckId: m.workCheckId || null,
                        // Servable refs only — the server-side continuity payload
                        // (extractedText/imageData) must never reach the client.
                        ...(Array.isArray(m.attachments) && m.attachments.length > 0
                            ? { attachments: m.attachments.map(a => ({ uploadId: a.uploadId, fileType: a.fileType, mimeType: a.mimeType })) }
                            : {}),
                    }));

                const useStreaming = req.query.stream === 'true';
                if (useStreaming) {
                    res.setHeader('Content-Type', 'text/event-stream');
                    res.setHeader('Cache-Control', 'no-cache');
                    res.setHeader('Connection', 'keep-alive');
                    res.setHeader('X-Accel-Buffering', 'no');
                    res.flushHeaders();
                    res.write(`data: ${JSON.stringify({ done: true, voiceId: contTutor.cartesiaVoiceId, isGreeting: true, continued: true, conversationId: activeConversation._id, messages: visibleMessages, boardLedger: activeConversation.boardLedger || null })}\n\n`);
                    return res.end();
                }
                // QA P1-6: send WITHIN-level XP (and a level reconciled from
                // actual XP), never total XP. Sending user.xp here with a stale
                // level produced the "577 / 140" broken fraction on return.
                const contXp = BRAND_CONFIG.xpProgress(user.xp);
                return res.json({
                    text: '',
                    continued: true,
                    conversationId: activeConversation._id,
                    messages: visibleMessages,
                    boardLedger: activeConversation.boardLedger || null,
                    voiceId: contTutor.cartesiaVoiceId,
                    isGreeting: true,
                    userXp: contXp.xpForCurrentLevel,
                    userTotalXp: user.xp || 0,
                    userLevel: contXp.level,
                    xpNeeded: contXp.xpForNextLevel
                });
            }
        }

        // In-progress session: if this reused conversation already has a real
        // student↔tutor exchange, a greeting request is a page re-mount / tab
        // refocus / navigation WITHIN the same session — not a new visit. The
        // 2-minute replay guard below only covers the case where the greeting is
        // still the last message; between 2 and 30 minutes (the reuse window), or
        // once the student has replied, a fresh greeting would be generated and
        // appended into the MIDDLE of the live thread — the duplicate "Hey Jason!"
        // (and stale prior context) seen in production. Continue instead: replay
        // the recent messages, no new greeting. A genuinely new session is a fresh
        // conversation with no user messages (the 30-min reuse window rolls to one
        // after a gap), so first greetings are unaffected.
        if (isInProgressSession(activeConversation)) {
            const contTutorKey = user.selectedTutorId && TUTOR_CONFIG[user.selectedTutorId] ? user.selectedTutorId : "default";
            const contTutor = TUTOR_CONFIG[contTutorKey];
            await Conversation.findByIdAndUpdate(activeConversation._id, { lastActivity: new Date() });

            const visibleMessages = activeConversation.messages
                .slice(-50)
                .filter(m => !(
                    m.role === 'assistant'
                    && typeof m.content === 'string'
                    && m.content.startsWith('[Voice session')
                ))
                .map(m => ({
                    role: m.role,
                    content: m.content,
                    timestamp: m.timestamp || null,
                    // Who wrote it, so the page shows that tutor's face.
                    tutorId: m.role === 'assistant' ? (m.tutorId || null) : null,
                    workCheckId: m.workCheckId || null,
                    // Servable refs only — continuity payload stays server-side.
                    ...(Array.isArray(m.attachments) && m.attachments.length > 0
                        ? { attachments: m.attachments.map(a => ({ uploadId: a.uploadId, fileType: a.fileType, mimeType: a.mimeType })) }
                        : {}),
                }));

            const useStreaming = req.query.stream === 'true';
            if (useStreaming) {
                res.setHeader('Content-Type', 'text/event-stream');
                res.setHeader('Cache-Control', 'no-cache');
                res.setHeader('Connection', 'keep-alive');
                res.setHeader('X-Accel-Buffering', 'no');
                res.flushHeaders();
                res.write(`data: ${JSON.stringify({ done: true, voiceId: contTutor.cartesiaVoiceId, isGreeting: true, continued: true, conversationId: activeConversation._id, messages: visibleMessages, boardLedger: activeConversation.boardLedger || null })}\n\n`);
                return res.end();
            }
            return res.json({
                text: '',
                continued: true,
                conversationId: activeConversation._id,
                messages: visibleMessages,
                boardLedger: activeConversation.boardLedger || null,
                voiceId: contTutor.cartesiaVoiceId,
                isGreeting: true,
                userXp: user.xp || 0,
                userLevel: user.level || 1,
                xpNeeded: BRAND_CONFIG.xpRequiredForLevel(user.level || 1)
            });
        }

        // Replay the just-sent greeting on a quick page refresh so the same
        // greeting isn't generated and saved twice. Only replay when the last
        // message is still the greeting (no user reply yet) and was created
        // within the replay window — otherwise generate a fresh greeting so
        // returning students don't see the same warm-up every time.
        const GREETING_REPLAY_MS = 2 * 60 * 1000;
        if (activeConversation.messages && activeConversation.messages.length > 0) {
            const lastMsg = activeConversation.messages[activeConversation.messages.length - 1];
            const lastMsgAge = lastMsg && lastMsg.timestamp
                ? Date.now() - new Date(lastMsg.timestamp).getTime()
                : Infinity;
            const replayTutorKey = user.selectedTutorId && TUTOR_CONFIG[user.selectedTutorId] ? user.selectedTutorId : "default";
            // Only replay when the stored greeting was authored by the currently
            // selected tutor. Switching tutors must force a fresh greeting —
            // otherwise the old tutor's words get served under the new tutor's
            // name and voice.
            if (lastMsg && lastMsg.role === 'assistant' && lastMsgAge < GREETING_REPLAY_MS && lastMsg.tutorId === replayTutorKey) {
                const lastAiMsg = lastMsg;
                const selectedTutorKey = replayTutorKey;
                const currentTutor = TUTOR_CONFIG[selectedTutorKey];

                // Update lastActivity so subsequent reuse checks stay fresh
                await Conversation.findByIdAndUpdate(activeConversation._id, { lastActivity: new Date() });

                const useStreaming = req.query.stream === 'true';
                if (useStreaming) {
                    res.setHeader('Content-Type', 'text/event-stream');
                    res.setHeader('Cache-Control', 'no-cache');
                    res.setHeader('Connection', 'keep-alive');
                    res.setHeader('X-Accel-Buffering', 'no');
                    res.flushHeaders();
                    res.write(`data: ${JSON.stringify({ chunk: lastAiMsg.content })}\n\n`);
                    res.write(`data: ${JSON.stringify({ done: true, voiceId: currentTutor.cartesiaVoiceId, isGreeting: true })}\n\n`);
                    return res.end();
                }
                return res.json({
                    text: lastAiMsg.content,
                    voiceId: currentTutor.cartesiaVoiceId,
                    isGreeting: true,
                    userXp: user.xp || 0,
                    userLevel: user.level || 1,
                    xpNeeded: BRAND_CONFIG.xpRequiredForLevel(user.level || 1)
                });
            }
        }

        // Gather context for the ghost message
        const selectedTutorKey = user.selectedTutorId && TUTOR_CONFIG[user.selectedTutorId] ? user.selectedTutorId : "default";
        const currentTutor = TUTOR_CONFIG[selectedTutorKey];

        // Temporal context in the STUDENT's timezone: what the browser sends
        // with the greeting, else the one saved from an earlier turn, else
        // Eastern. It was Eastern for everyone, so a student elsewhere was
        // told about their "night" at 8 in the morning.
        const now = new Date();
        const greetingTz = isValidIanaTimezone(req.body?.timezone) ? req.body.timezone
            : isValidIanaTimezone(user.timezone) ? user.timezone
            : 'America/New_York';
        const estTime = new Date(now.toLocaleString('en-US', { timeZone: greetingTz }));
        const hour = estTime.getHours();
        const dayOfWeek = estTime.getDay();
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

        let timeOfDay = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
        const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
        const isLateNight = hour >= 21 || hour < 6;

        // Check assessment/screener status
        const activeScreenerSession = await ScreenerSession.getActiveSession(userId);
        const assessmentNeeded = await needsAssessment(userId);

        // ── Course: looked up ONCE, here, for two different questions ──
        // (1) may the tutor MENTION it in the greeting, and (2) should this
        // greeting be delivered in course mode at all. They have different
        // answers now: naming a course is always fine, entering one is a click.
        let courseSessionForGreeting = null;
        let courseNameForGreeting = null;
        let courseEnteredInThisLogin = false;
        if (user.activeCourseSessionId) {
            try {
                const CourseSessionModel = require('../models/courseSession');
                courseSessionForGreeting = await CourseSessionModel.findById(user.activeCourseSessionId);
                if (courseSessionForGreeting && courseSessionForGreeting.status === 'active') {
                    courseNameForGreeting = courseSessionForGreeting.courseName || null;
                    const courseConvForLanding = courseSessionForGreeting.conversationId
                        ? await Conversation.findById(courseSessionForGreeting.conversationId)
                        : null;
                    courseEnteredInThisLogin = courseEnteredThisLogin(courseConvForLanding, loginSessionId);
                } else {
                    courseSessionForGreeting = null;
                }
            } catch (courseLookupErr) {
                logger.warn('Could not load course session for greeting', { error: courseLookupErr.message });
            }
        }

        // Get last conversation context
        let lastSessionContext = '';
        let strugglingWith = '';

        if (activeConversation.messages && activeConversation.messages.length > 0) {
            // Recent messages in current conversation
            const recentTopics = activeConversation.messages
                .filter(m => m.role === 'assistant')
                .slice(-3)
                .map(m => m.content.substring(0, 100))
                .join(' ');
            if (activeConversation.currentTopic) {
                lastSessionContext = `Last time we worked on ${activeConversation.currentTopic}.`;
            }
            if (activeConversation.strugglingWith) {
                strugglingWith = activeConversation.strugglingWith;
            }
        } else {
            // The session the student JUST left — whether or not it has a
            // summary yet. Filtering on `summary: { $ne: null }` skipped a session
            // that ended seconds ago (course exit writes no summary) and reached
            // back to an older one: leaving an exponents review produced "You
            // wrapped up a session on quadratic equations and simplifying
            // expressions" — a session from two hours earlier (student audit,
            // 2026-10-15). No summary yet → describe it from its own name and
            // messages; never borrow another session's.
            const lastConv = await Conversation.findOne(
                { userId: user._id, _id: { $ne: activeConversation._id }, 'messages.1': { $exists: true } },
                { summary: 1, currentTopic: 1, conversationName: 1, conversationType: 1, strugglingWith: 1, messages: { $slice: -6 } }
            ).sort({ lastActivity: -1 });

            if (lastConv) {
                if (lastConv.summary) {
                    lastSessionContext = `Last session: ${lastConv.summary}`;
                } else {
                    const { detectTopic } = require('../utils/activitySummarizer');
                    const topic = detectTopic(lastConv.messages || []);
                    const named = lastConv.conversationType === 'topic' && lastConv.conversationName;
                    if (named) {
                        lastSessionContext = `Last time we worked in ${lastConv.conversationName}${topic !== 'mathematics' ? ` (${topic})` : ''}.`;
                    } else if (topic !== 'mathematics') {
                        lastSessionContext = `Last time we worked on ${topic}.`;
                    }
                }
                if (lastConv.strugglingWith) {
                    strugglingWith = lastConv.strugglingWith;
                }
            }
        }

        // Build the context-rich ghost message (student "introducing" themselves)
        // This is framed as context the tutor already KNOWS — like walking into
        // a tutoring room and seeing a student they recognize.
        let ghostMessageParts = [];

        // Basic intro
        ghostMessageParts.push(`Hi, I'm ${user.firstName}`);

        // Grade/course context
        if (user.gradeLevel) {
            ghostMessageParts.push(`I'm in ${user.gradeLevel}`);
        } else if (user.grade) {
            ghostMessageParts.push(`I'm a ${user.grade} student`);
        }
        if (user.mathCourse) {
            ghostMessageParts.push(`taking ${user.mathCourse}`);
        }

        // Time context — framed naturally so the tutor can react like a person
        if (isLateNight) {
            ghostMessageParts.push(`It's ${dayNames[dayOfWeek]} night, pretty late`);
        } else if (isWeekend) {
            ghostMessageParts.push(`It's ${dayNames[dayOfWeek]} ${timeOfDay} — my weekend`);
        } else {
            ghostMessageParts.push(`It's ${dayNames[dayOfWeek]} ${timeOfDay}`);
        }

        // User state context
        //
        // "First time" is decided by EVIDENCE OF HISTORY, not by the rapport
        // flag. It used to read `!rapportBuildingComplete`, which is a different
        // fact entirely — anyone who never finished the get-to-know-you flow was
        // introduced to the product forever. That is what produced "Welcome to
        // Mathmatix! I'm <tutor>, one of the cool tutors here" for a student on
        // a streak, with XP, mid-course (owner report, live, 2026-09-14). A
        // returning student being welcomed like a stranger is worse than no
        // greeting: it says the tutor does not know them, which is the one
        // thing this product claims.
        const priorSessions = user.learningProfile?.stats?.totalSessions || 0;
        const hasBeenHereBefore = priorSessions > 0
            || !!lastSessionContext
            || (user.xp || 0) > 0
            || (user.level || 1) > 1
            || (user.currentStreak || 0) > 0
            || !!user.assessmentCompleted
            || (activeConversation.messages && activeConversation.messages.length > 0);

        if (!hasBeenHereBefore) {
            ghostMessageParts.push("This is my first time here");
        } else if (!user.learningProfile?.rapportBuildingComplete) {
            // Returning, but we still don't know much about them. The tutor
            // should be curious — NOT introduce the product again.
            ghostMessageParts.push("I've been here before, but we haven't really gotten to know each other yet");
        }

        if (activeScreenerSession && !user.assessmentCompleted) {
            const questionsCompleted = activeScreenerSession.questionCount || 0;
            ghostMessageParts.push(`I started a placement test but didn't finish (got through ${questionsCompleted} questions)`);
        } else if (assessmentNeeded && user.assessmentCompleted) {
            ghostMessageParts.push("It's been a while since my last placement test");
        } else if (assessmentNeeded && !user.assessmentCompleted && (user.level || 1) < 5) {
            ghostMessageParts.push("I haven't taken a placement test yet");
        }

        // Session history context — framed as shared memory
        if (lastSessionContext) {
            ghostMessageParts.push(lastSessionContext);
        }
        if (strugglingWith) {
            ghostMessageParts.push(`I've been having trouble with ${strugglingWith}`);
        }

        // Session count — helps the tutor calibrate familiarity
        const totalSessions = priorSessions;
        if (totalSessions > 10) {
            ghostMessageParts.push(`I've had ${totalSessions} sessions so far`);
        } else if (totalSessions > 1) {
            ghostMessageParts.push(`This is about my ${totalSessions + 1}th session`);
        }

        // Concrete things to be warm ABOUT. Without these the model is told the
        // student is returning and given nothing to return TO, which is how
        // "welcome back!" ends up as filler.
        if ((user.currentStreak || 0) > 1) {
            ghostMessageParts.push(`I'm on a ${user.currentStreak}-day streak`);
        }
        if (user.activeCourseSessionId && courseNameForGreeting) {
            // Named, NOT resumed — see the landing note on the course branch.
            // The tutor may mention it; only a click opens it.
            ghostMessageParts.push(`I have ${courseNameForGreeting} going, but I haven't opened it today`);
        }

        // ── Re-entry from a course lesson ──
        // "Exit Lesson" deactivates the course and opens a fresh general
        // conversation, and the client asks for this greeting to fill it —
        // it used to open on an empty transcript and silence until the
        // student typed. The course is already deactivated server-side by
        // the time this runs, so courseNameForGreeting is null here; the
        // client names it, and only the name (bounded, printable) is used.
        const returningFromCourse = req.body?.returningFrom === 'course';
        const returningCourseName = returningFromCourse && typeof req.body.courseName === 'string'
            ? req.body.courseName.replace(/[^\p{L}\p{N} .,'&:()-]/gu, '').trim().slice(0, 80)
            : '';
        if (returningFromCourse) {
            ghostMessageParts.push(returningCourseName
                ? `I just stepped out of my ${returningCourseName} lesson and I'm back in open chat`
                : `I just stepped out of a course lesson and I'm back in open chat`);
        }

        // Learning preferences from profile
        if (user.learningProfile?.rapportAnswers) {
            const answers = user.learningProfile.rapportAnswers;
            if (answers.mathFeeling) ghostMessageParts.push(`Math makes me feel ${answers.mathFeeling}`);
            if (answers.interests) ghostMessageParts.push(`I'm interested in ${answers.interests}`);
        }

        const ghostMessage = ghostMessageParts.join('. ') + '.';

        logger.debug('Greeting ghost message built', { userId, messagePreview: ghostMessage.substring(0, 100) });

        // Build messages for AI - the ghost message is the "user" message
        // but we add a system instruction to respond as if initiating

        // Check if user is in an active course session.
        // skipCourse is set when the user explicitly chose a fresh general session —
        // in that case we must not hijack the conversation into course mode.
        const skipCourse = req.body?.skipCourse === true;
        let courseContext = null;
        let isCourseGreeting = false;
        // Whether this greeting opened a NEW course sitting. The client paints the
        // transcript before this request lands, so it can be showing a sitting the
        // server has since rolled away from — same contract /api/course-chat's
        // greeting already returns, so the client can reconcile instead of
        // appending the opener under stale bubbles.
        let courseGreetingRolled = false;
        // Same shape /api/course-chat returns, so the client can label the course
        // banner from either greeting path without a second round-trip.
        const courseGreetingContext = () => (courseContext ? {
            courseId: courseContext.courseSession.courseId,
            courseName: courseContext.courseSession.courseName,
            currentModuleId: courseContext.courseSession.currentModuleId,
            overallProgress: courseContext.courseSession.overallProgress,
        } : null);
        if (courseSessionForGreeting && !skipCourse) {
            try {
                const courseSession = courseSessionForGreeting;
                // A NEW LOGIN LANDS IN GENERAL CHAT. Entering a course is a click,
                // not a thing that happens to you (owner, 2026-09-14).
                //
                // user.activeCourseSessionId is durable intent — it survives
                // logout, so on the next sign-in it still points at whatever
                // lesson was open days ago. Greeting off it alone meant a
                // returning student was dropped straight back into Round 3 of ACT
                // prep with a module introduction, having asked for nothing. They
                // should be met by their tutor first and choose where to go.
                //
                // Same login is different: once they have clicked in,
                // /api/course-chat owns the opener and a reload inside that
                // sitting must not knock them back out to general chat. So the
                // test is whether the course conversation belongs to THIS login —
                // the same marker utils/loginSession.js already uses for rules 2
                // and 3. This is that policy extended to the landing decision.
                if (courseEnteredInThisLogin) {
                    const ctx = loadCourseContext(courseSession);
                    if (ctx) {
                        courseContext = { courseSession, ...ctx };
                        isCourseGreeting = true;

                        // Switch to the course's conversation so the greeting
                        // lands there. Goes through the shared resolver so this
                        // entry point obeys rule 3 exactly like /api/course-chat
                        // does — it used to load courseSession.conversationId
                        // raw, which is how a course view ended up holding
                        // several sittings at once.
                        const { conversation: courseConv, rolled } = await resolveCourseConversation({
                            user,
                            courseSession,
                            loginSessionId,
                            conversationName: ctx?.currentModule?.title || courseSession.courseName,
                        });
                        if (courseConv) {
                            activeConversation = courseConv;
                            courseGreetingRolled = !!rolled;
                            if (user.activeConversationId?.toString() !== courseConv._id.toString()) {
                                user.activeConversationId = courseConv._id;
                                await user.save();
                            }
                        }
                    }
                }
            } catch (courseErr) {
                logger.warn('Could not load greeting course context', { error: courseErr.message });
            }
        }

        let systemPrompt;
        let greetingInstruction;
        let maxTokens = 150;
        let openerResult = null;
        // Optional inline call-to-action button attached to the greeting
        // bubble. Set when a new student should be offered the Starting Point,
        // or when a returning student is overdue for a Growth Check, so the
        // client can render a one-tap launcher inside the message instead of
        // pointing at the sidebar button (hidden on desktop, off-canvas on
        // mobile).
        let greetingInlineCta = null;

        if (isCourseGreeting && courseContext) {
            // COURSE MODE: Use dedicated course prompt
            systemPrompt = buildCourseSystemPrompt({
                userProfile: user.toObject(),
                tutorProfile: currentTutor,
                courseSession: courseContext.courseSession,
                pathway: courseContext.pathway,
                scaffoldData: courseContext.scaffoldData,
                currentModule: courseContext.currentModule
            });
            greetingInstruction = buildCourseGreetingInstruction({
                userProfile: user.toObject(),
                courseSession: courseContext.courseSession,
                pathway: courseContext.pathway,
                scaffoldData: courseContext.scaffoldData,
                currentModule: courseContext.currentModule
            });
            maxTokens = 800; // Course greetings include teaching content
            logger.debug('Greeting course mode', { courseName: courseContext.courseSession.courseName, moduleId: courseContext.courseSession.currentModuleId });
        } else {
            // GENERAL TUTORING MODE: Build greeting with full student context

            // Build mastery context for greeting (same as regular chat)
            const greetingMasteryContext = hasActiveBadge(user) ? {
                mode: 'badge-earning',
                badgeName: user.masteryProgress.activeBadge.badgeName,
                skillId: user.masteryProgress.activeBadge.skillId,
                tier: user.masteryProgress.activeBadge.tier,
                problemsCompleted: user.masteryProgress.activeBadge.problemsCompleted || 0,
                problemsCorrect: user.masteryProgress.activeBadge.problemsCorrect || 0,
                requiredProblems: user.masteryProgress.activeBadge.requiredProblems,
                requiredAccuracy: user.masteryProgress.activeBadge.requiredAccuracy
            } : null;

            systemPrompt = generateSystemPrompt(user.toObject(), currentTutor, null, 'student', null, null, greetingMasteryContext, [], null, null);

            // ── Intelligent session opener via TutorPlan ──
            try {
                const tutorPlan = await TutorPlan.findOne({ userId: user._id });
                if (tutorPlan) {
                    openerResult = generateSessionOpener({
                        tutorPlan,
                        user,
                        courseSession: null,
                        tutorProfile: currentTutor,
                        lastConversation: lastSessionContext ? { context: lastSessionContext, struggling: strugglingWith, lastProblemState: activeConversation.lastProblemState || null } : null,
                    });
                    logger.debug('Session opener strategy', { strategy: openerResult.strategy });
                }
            } catch (openerErr) {
                logger.warn('Session opener error (falling back to default)', { error: openerErr.message });
            }

            // Check if we should offer Starting Point in this greeting (only once, ever)
            const shouldOfferStartingPoint = !user.startingPointOffered && !user.assessmentCompleted;

            // An undelivered Growth Check debrief is NOT folded in here. The
            // greeting and the client's debrief request both fire on chat load,
            // so whichever read the pending summary second would deliver it
            // twice. Delivery lives in exactly one place —
            // handleGrowthCheckDebrief, which claims the summary atomically.
            // This greeting only needs to not re-pitch a check just finished.
            const debriefPending = !!user.learningProfile?.pendingGrowthCheckDebrief?.summary;

            // ── Build the warm-up instruction ──
            // Grounded in what the student was just working on (via the session
            // opener's suggestedTopic), with an explicit anti-repeat list pulled
            // from the student's most recent prior greetings.
            let recentGreetings = [];
            try {
                recentGreetings = await getRecentGreetings({
                    userId: user._id,
                    excludeConversationId: activeConversation?._id,
                    limit: 5,
                });
            } catch (greetErr) {
                logger.warn('Could not load recent greetings for warm-up anti-repeat', { error: greetErr.message });
            }

            const gradeStr = user.gradeLevel ? String(user.gradeLevel).toLowerCase().replace(/[^0-9k]/g, '') : '';
            const gradeNum = gradeStr === 'k' ? 0 : parseInt(gradeStr) || 6;
            const gradeBand =
                gradeNum <= 3 ? 'early elementary: single-digit operations, simple word problems, basic shapes' :
                gradeNum <= 5 ? 'upper elementary: fractions, decimals, multi-digit ops, area/perimeter' :
                gradeNum <= 7 ? 'middle school: percentages, ratios, integers, one-step equations, simplifying' :
                gradeNum <= 9 ? 'pre-algebra / algebra 1: linear equations, slope, factoring, systems, exponents' :
                'algebra 2 and beyond: quadratics, logs, trig, functions, limits if applicable';
            const levelHint = user.mathCourse
                ? `The student is taking ${user.mathCourse} — pick something at THAT level, not below it.`
                : `Aim at the right level: ${gradeBand}.`;

            // Pick the most specific topic anchor available. suggestedTopic is
            // set by every strategy except FRESH_START and MILESTONE.
            const topicAnchor = openerResult?.suggestedTopic || null;

            const anchorLine = topicAnchor
                ? `If you include a warm-up, ground it in what they were just working on (${topicAnchor}) — a 30-second check that tells you where they are with that specific topic. Not a canonical textbook example.`
                : `If you include a warm-up, invent one fresh at the right level. Don't reach for tired canonical examples (e.g., "limit of (x²-1)/(x-1)", "derivative of x²", "factor x²-9") — make up something new.`;

            const recentGreetingsBlock = recentGreetings.length
                ? `\n\nFor reference, here are your most recent greetings to this student. DO NOT repeat any warm-up question that appears in them — pick something different:\n${recentGreetings.map((g, i) => `[${i + 1}] ${g.slice(0, 400)}`).join('\n')}`
                : '';

            const warmUpInstruction =
                `You MAY include a quick warm-up question — optional, not required. ${anchorLine} ${levelHint} NEVER give a warm-up below the student's level.${recentGreetingsBlock}`;

            // ── Returning students are never introduced to the product ──
            // The tutor may only say hello for the first time ONCE. After that
            // the greeting has to sound like someone who already knows them,
            // because the whole promise of this product is a tutor who does.
            // Stated as a ban rather than a preference: "welcome them back" as
            // advice still produced "Welcome to Mathmatix! I'm <tutor>, one of
            // the cool tutors here" to a student on a streak, mid-course.
            const returningVoiceRule = hasBeenHereBefore
                ? `\n\nTHIS STUDENT IS NOT NEW. Do NOT welcome them to Mathmatix, do NOT introduce yourself, do NOT explain what you do, and do NOT say anything a landing page would say. You already know them — greet them the way you'd greet a student walking back into your room, in YOUR voice. Use what you know (the day, their streak, what they were last working on) so it lands as recognition rather than a stock "welcome back".`
                : `\n\nThis IS their first time. Introduce yourself in character — brief, warm, not formal, and not a product tour.`;

            // Naming a course is not entering one: opening it is a click the
            // student makes, so the tutor must not behave as though the lesson
            // has already started.
            const courseMentionRule = (hasBeenHereBefore && courseNameForGreeting)
                ? `\n\nThey have "${courseNameForGreeting}" in progress but have NOT opened it this visit. You may mention it in one short clause and invite them to pick it up — but you are in general chat, so do NOT start the lesson, do NOT teach its content, and do NOT act as though it is already open.`
                : returningFromCourse
                    ? `\n\nThey JUST stepped out of ${returningCourseName ? `their "${returningCourseName}" lesson` : 'a course lesson'} into open chat — this is the same visit, not a new arrival, so no hello-again and no time-of-day small talk. Acknowledge the switch in one short clause (their progress in the lesson is saved), do NOT re-pitch or resume the course, and ask what they'd like to work on now. Skip any warm-up question this time.`
                    : '';

            if (returningFromCourse) {
                // Same visit, one click after leaving a lesson. The session
                // opener ("since you were working on quadratic equations…")
                // and the optional warm-up were appended AFTER "skip any
                // warm-up", and the later instruction won: every exit from ACT
                // review opened general chat with an unprompted "simplify
                // 5x^2 + 3x − 2x^2 + 4" (QA handoff 2026-10-14 §3.2, witnessed
                // in prod). On a course exit the switch rule is the whole ask.
                greetingInstruction = `Keep it to 1-2 sentences, in YOUR voice.` + returningVoiceRule + courseMentionRule +
                    `\n\nDo NOT pose a problem, a warm-up, or a check-in question. End by asking what they'd like to work on.`;
            } else if (openerResult && openerResult.directives?.length > 0) {
                // Use intelligent session opener directives from TutorPlan
                greetingInstruction = openerResult.directives.join('\n') +
                    `\n\nKeep it to 1-3 sentences. Talk like a real person — the way you'd greet a student who just walked into your room. Don't repeat back their info.` +
                    returningVoiceRule + courseMentionRule +
                    `\n${warmUpInstruction}`;
            } else {
                // Fallback: default greeting instruction (no TutorPlan yet)
                greetingInstruction = `The student just opened the chat. They haven't typed anything yet — YOU are starting the conversation, like a tutor greeting a student who just sat down.

The following is context about them (not something they said). Use it the way a real tutor would: if you know their name, use it naturally. If you know what they worked on last time, reference it. If it's late at night or the weekend, acknowledge it — a human would. But DON'T list their info back to them.

Keep it to 1-3 sentences. Sound like a real person, not a welcome screen. Match the time of day — morning greetings are different from evening ones. ${isLateNight ? 'It\'s late — acknowledge that naturally, the way a real person would.' : ''}${isWeekend ? 'It\'s the weekend — a brief natural acknowledgment is fine.' : ''}

If they were struggling with something, mention it like you've been thinking about it.${returningVoiceRule}${courseMentionRule}

End with something they can respond to. ${warmUpInstruction}`;
            }

            // Work a teacher pushed to the tutor (utils/teacherAssignments.js).
            // FIRST in the CTA order: the teacher asked for this work. Starting
            // Point waits for the next session (it's only stamped "offered"
            // when it was actually offered — see below). One offer per ~20h
            // across all assignments; never repeated for work the student opened.
            try {
                if (!greetingInlineCta && !debriefPending && user.teacherId) {
                    const pushed = await getActiveAssignments(user);
                    const offer = pickAssignmentOffer(pushed, user);
                    logger.debug('Greeting teacher-assignment check', { userId, active: pushed.length, offering: offer ? offer.id : null });
                    if (offer) {
                        greetingInlineCta = {
                            type: 'start-teacher-resource',
                            label: `Open ${offer.displayName}`.slice(0, 60),
                            emoji: '📄',
                            resourceId: offer.id,
                            resourceName: offer.displayName,
                        };
                        const assessment = ['test', 'quiz'].includes(offer.category);
                        greetingInstruction += `

${offer.teacherName} shared "${offer.displayName}" for this student to work on with you${offer.note ? ` (their note: ${offer.note})` : ''}. A button labeled "${greetingInlineCta.label}" is rendered below your greeting. Mention it in ONE friendly sentence in your own voice${assessment ? ' — it is a practice test/quiz, so you\'ll help with similar problems, not the actual items' : ''}. Never make it feel mandatory; if they bring their own question, follow their lead and don't bring it up again this greeting.`;
                        await User.findByIdAndUpdate(userId, { teacherAssignmentOfferedAt: new Date() })
                            .catch(err => logger.warn('Could not stamp teacher assignment offer time', { error: err.message }));
                    }
                }
            } catch (err) {
                logger.warn('Greeting teacher assignment check error (non-fatal)', { error: err.message });
            }

            // Add Starting Point offer (only on first session, never again).
            // We render a tappable button right below the greeting (works on
            // desktop AND mobile) instead of pointing at the sidebar button,
            // which is hidden inside a collapsed section on desktop and
            // off-canvas on mobile.
            if (shouldOfferStartingPoint && !greetingInlineCta) {
                greetingInlineCta = {
                    type: 'launch-starting-point',
                    label: 'Find My Starting Point',
                    emoji: '🎯',
                };
                greetingInstruction += `

This is the student's first session. A button labeled "${greetingInlineCta.label}" is rendered right below your greeting — they tap it to begin. After your greeting, casually invite them to tap it, in YOUR voice, not as a product announcement. The idea is: "there's a quick thing right below this — it's not a test, just helps me figure out where you're at so I know what to focus on. No rush." Keep it ONE sentence, super low-pressure, and reference the button below. Do NOT say it's "in the sidebar" or "on the left", and do NOT invent your own questions or pretend to start it inline. The student should feel like YOU are asking to get to know them, not like the app is onboarding them.`;
            }

            // Re-engage students who are sitting on an overdue growth check.
            // The dashboard banner handles the lighter cases; here we lean on
            // the tutor relationship — when a student opens chat, having
            // Maya/Mr.Nappier mention it lands as care, not as a system demand.
            //
            // The actual Growth Check is a structured 5-8 question assessment
            // (FloatingScreener). We attach a button to the greeting message
            // so the student launches the real UI with one tap. The AI just
            // sets up the moment in its own voice — it does NOT improvise
            // questions in chat (that's not a growth check, just hallucination).
            try {
                const nudges = computeNudges(user);
                const growthOverdue = nudges.find(n =>
                    n.type === NUDGE_TYPES.GROWTH_CHECK && n.severity === 'overdue'
                );
                if (growthOverdue && !shouldOfferStartingPoint && !debriefPending && !greetingInlineCta) {
                    const daysPastDue = growthOverdue.meta?.daysPastDue ?? 0;
                    const timingPhrase = daysPastDue >= 14
                        ? "it's been a while"
                        : "it's been a few months";
                    greetingInlineCta = {
                        type: 'launch-growth-check',
                        label: 'Start Growth Check',
                        emoji: '📊',
                    };
                    greetingInstruction += `

The student has an overdue Growth Check (${timingPhrase} since their last one). A button labeled "${greetingInlineCta.label}" is rendered below your greeting — they tap it to start. So in your message: acknowledge it briefly in your own voice (e.g., "before we dive in, I want to make sure I'm still teaching you at the right level — tap the button below if you've got 5 minutes for a quick growth check, or just tell me what you want to work on"). Keep it ONE sentence. Reference the button — do NOT invent your own questions or pretend to start the check inline. Do not say "system" or "the app".`;
                }
            } catch (err) {
                logger.warn('Greeting nudge check error (non-fatal)', { error: err.message });
            }

            // Offer a spaced-review warm-up when the FSRS queue says earlier
            // skills are fading. Lowest CTA priority — a first session or an
            // overdue growth check owns the greeting instead. Throttled to
            // once per ~20h so a student who declines isn't nagged on every
            // login. Like the growth check, the real problems run in a
            // structured widget (FloatingReview) — the AI only sets up the
            // moment in its own voice, and the student is free to ignore it.
            try {
                const lastWarmupOfferMs = user.reviewWarmupOfferedAt
                    ? Date.now() - new Date(user.reviewWarmupOfferedAt).getTime()
                    : Infinity;
                if (!greetingInlineCta && !debriefPending && lastWarmupOfferMs > 20 * 60 * 60 * 1000) {
                    const { queue, stats, sessionPlan } = buildSmartQueue(user, { maxSkills: 3 });
                    if (stats.dueNow > 0 && queue.length > 0) {
                        const firstSkillName = studentLabel(queue[0].skillId);
                        const estMinutes = Math.max(1, sessionPlan.estimatedMinutes || 2);
                        greetingInlineCta = {
                            type: 'start-review-warmup',
                            label: 'Start Warm-Up',
                            emoji: '🧠',
                        };
                        greetingInstruction += `

The student has ${stats.dueNow === 1 ? 'a skill' : 'a few skills'} from earlier work due for a quick spaced-review refresher (~${estMinutes} min, e.g. ${firstSkillName}). A button labeled "${greetingInlineCta.label}" is rendered below your greeting — they tap it to start a short warm-up with real problems. Offer it in ONE low-pressure sentence in your own voice (e.g., "before we dive in — want a quick ${estMinutes}-minute warm-up on ${firstSkillName}? Tap below, or just tell me what you're working on"). This REPLACES any warm-up question of your own: do NOT invent one inline — the button runs the real thing. Never make it feel mandatory; if they ignore it and ask about something else, follow their lead and don't mention it again.`;

                        // Awaited so the throttle stamp is durable before the
                        // response — fire-and-forget here let a second greeting
                        // land before the write and double-offer the warm-up.
                        await User.findByIdAndUpdate(userId, { reviewWarmupOfferedAt: new Date() })
                            .catch(err => logger.warn('Could not stamp review warm-up offer time', { error: err.message }));
                    }
                }
            } catch (err) {
                logger.warn('Greeting review warm-up check error (non-fatal)', { error: err.message });
            }
        }

        const messagesForAI = [
            { role: 'system', content: systemPrompt },
            {
                role: 'system',
                content: greetingInstruction
            },
            { role: 'user', content: ghostMessage }
        ];

        // Check if streaming is requested
        const useStreaming = req.query.stream === 'true';
        const greetingAiStart = Date.now();

        if (useStreaming) {
            // STREAMING MODE
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no'); // Prevent proxy/ISP buffering (Nginx, Spectrum, etc.)
            res.flushHeaders();
            // Same proxy-drop guard as the main chat route — keep the
            // connection visibly alive during the LLM round-trip.
            const greetingKeepalive = createKeepalive(res);
            greetingKeepalive.start();
            req.on('close', () => greetingKeepalive.stop());

            try {
                const stream = await callLLMStream(PRIMARY_CHAT_MODEL, messagesForAI,
                    withAnonContext(user, { temperature: 0.55, max_tokens: maxTokens }));
                let fullResponse = '';
                // Stream-safe placeholder rehydration — "[Student]" can arrive
                // split across chunks. Pass-through when the flag is off.
                const greetingRehydrator = piiStripOn()
                    ? createStreamRehydrator({ student: user.firstName || 'Student' })
                    : null;

                for await (const chunk of stream) {
                    let content = '';
                    if (chunk.choices?.[0]?.delta?.content) {
                        content = chunk.choices[0].delta.content;
                    }
                    if (content) {
                        fullResponse += content;
                        const out = greetingRehydrator ? greetingRehydrator.push(content) : content;
                        if (out) res.write(`data: ${JSON.stringify({ chunk: out })}\n\n`);
                    }
                }
                if (greetingRehydrator) {
                    const heldBack = greetingRehydrator.flush();
                    if (heldBack) res.write(`data: ${JSON.stringify({ chunk: heldBack })}\n\n`);
                }

                // Track AI processing time
                const greetingAiSeconds = Math.ceil((Date.now() - greetingAiStart) / 1000);
                User.findByIdAndUpdate(userId, {
                    $inc: { weeklyAISeconds: greetingAiSeconds, totalAISeconds: greetingAiSeconds }
                }).catch(err => logger.error('Greeting AI time tracking error', err));

                // IEP reading level enforcement (post-stream)
                let greetingText = rehydrateFor(user, fullResponse.trim());
                const greetingIepLevel = user.iepPlan?.readingLevel || null;
                if (greetingIepLevel) {
                    const readCheck = checkReadingLevel(greetingText, greetingIepLevel);
                    if (!readCheck.passes) {
                        logger.info('Greeting reading level violation', { responseGrade: readCheck.responseGrade, targetGrade: readCheck.targetGrade });
                        try {
                            const simplifyPrompt = buildSimplificationPrompt(greetingText, readCheck.targetGrade, user.firstName || 'the student');
                            const simplified = await callLLM(PRIMARY_CHAT_MODEL, [{ role: 'system', content: simplifyPrompt }], withAnonContext(user, {
                                temperature: 0.3, max_tokens: maxTokens
                            }));
                            const simplifiedText = rehydrateFor(user, simplified.choices[0]?.message?.content?.trim());
                            if (simplifiedText && simplifiedText.length > 20) {
                                greetingText = simplifiedText;
                                res.write(`data: ${JSON.stringify({ type: 'replacement', content: greetingText })}\n\n`);
                                logger.info('Greeting response simplified', { targetGrade: readCheck.targetGrade });
                            }
                        } catch (err) {
                            logger.error('Greeting simplification failed', { error: err.message });
                        }
                    }
                }

                // Save greeting to conversation (AI message only, no user message)
                activeConversation.messages.push({
                    role: 'assistant',
                    content: greetingText,
                    timestamp: new Date(),
                    tutorId: selectedTutorKey
                });
                activeConversation.lastActivity = new Date();
                await activeConversation.save();

                // Mark Starting Point as offered (only do this once, ever)
                if (!isCourseGreeting && !user.startingPointOffered && !user.assessmentCompleted && greetingInlineCta && greetingInlineCta.type === 'launch-starting-point') {
                    await User.findByIdAndUpdate(userId, {
                        startingPointOffered: true,
                        startingPointOfferedAt: new Date()
                    });
                    logger.info('Starting Point marked as offered', { userId });
                }

                // Send completion with metadata
                const streamDonePayload = {
                    done: true,
                    voiceId: currentTutor.cartesiaVoiceId,
                    isGreeting: true,
                };
                if (isCourseGreeting) {
                    streamDonePayload.isCourseGreeting = true;
                    streamDonePayload.conversationId = String(activeConversation._id);
                    streamDonePayload.sessionRolled = courseGreetingRolled;
                    streamDonePayload.courseContext = courseGreetingContext();
                }
                if (openerResult?.suggestionChips) {
                    streamDonePayload.suggestionChips = openerResult.suggestionChips;
                }
                if (greetingInlineCta) {
                    streamDonePayload.inlineCta = greetingInlineCta;
                }
                greetingKeepalive.stop();
                res.write(`data: ${JSON.stringify(streamDonePayload)}\n\n`);
                res.end();

            } catch (streamError) {
                logger.error('Greeting stream error', streamError);
                greetingKeepalive.stop();
                res.write(`data: ${JSON.stringify({ error: 'Stream failed' })}\n\n`);
                res.end();
            }

        } else {
            // NON-STREAMING MODE
            const completion = await callLLM(PRIMARY_CHAT_MODEL, messagesForAI,
                withAnonContext(user, { temperature: 0.8, max_tokens: maxTokens }));
            let greetingText = rehydrateFor(user, completion.choices[0].message.content.trim());

            // IEP reading level enforcement
            const nsGreetingIepLevel = user.iepPlan?.readingLevel || null;
            if (nsGreetingIepLevel) {
                const readCheck = checkReadingLevel(greetingText, nsGreetingIepLevel);
                if (!readCheck.passes) {
                    logger.info('Greeting reading level violation', { responseGrade: readCheck.responseGrade, targetGrade: readCheck.targetGrade });
                    try {
                        const simplifyPrompt = buildSimplificationPrompt(greetingText, readCheck.targetGrade, user.firstName || 'the student');
                        const simplified = await callLLM(PRIMARY_CHAT_MODEL, [{ role: 'system', content: simplifyPrompt }], withAnonContext(user, {
                            temperature: 0.3, max_tokens: maxTokens
                        }));
                        const simplifiedText = rehydrateFor(user, simplified.choices[0]?.message?.content?.trim());
                        if (simplifiedText && simplifiedText.length > 20) {
                            greetingText = simplifiedText;
                            logger.info('Greeting response simplified', { targetGrade: readCheck.targetGrade });
                        }
                    } catch (err) {
                        logger.error('Greeting simplification failed', { error: err.message });
                    }
                }
            }

            // Track AI processing time
            const greetingAiSeconds = Math.ceil((Date.now() - greetingAiStart) / 1000);
            User.findByIdAndUpdate(userId, {
                $inc: { weeklyAISeconds: greetingAiSeconds, totalAISeconds: greetingAiSeconds }
            }).catch(err => logger.error('Greeting AI time tracking error', err));

            // Save greeting to conversation
            activeConversation.messages.push({
                role: 'assistant',
                content: greetingText,
                timestamp: new Date(),
                tutorId: selectedTutorKey
            });
            activeConversation.lastActivity = new Date();
            await activeConversation.save();

            // Mark Starting Point as offered (only do this once, ever)
            if (!isCourseGreeting && !user.startingPointOffered && !user.assessmentCompleted && greetingInlineCta && greetingInlineCta.type === 'launch-starting-point') {
                await User.findByIdAndUpdate(userId, {
                    startingPointOffered: true,
                    startingPointOfferedAt: new Date()
                });
                logger.info('Starting Point marked as offered', { userId });
            }

            const greetingResponse = {
                text: greetingText,
                voiceId: currentTutor.cartesiaVoiceId,
                isGreeting: true,
                userXp: user.xp || 0,
                userLevel: user.level || 1,
                xpNeeded: BRAND_CONFIG.xpRequiredForLevel(user.level || 1),
            };
            if (isCourseGreeting) {
                greetingResponse.isCourseGreeting = true;
                greetingResponse.conversationId = String(activeConversation._id);
                greetingResponse.sessionRolled = courseGreetingRolled;
                greetingResponse.courseContext = courseGreetingContext();
            }
            if (openerResult?.suggestionChips) {
                greetingResponse.suggestionChips = openerResult.suggestionChips;
            }
            if (greetingInlineCta) {
                greetingResponse.inlineCta = greetingInlineCta;
            }
            res.json(greetingResponse);
        }

    } catch (error) {
        logger.error('Greeting handler error', error);

        // Fallback greeting
        const fallbackGreetings = [
            "Hey! What do you need help with?",
            "Hi there! What are you working on?",
            "Hey! Ready to do some math?"
        ];
        const fallback = fallbackGreetings[Math.floor(Math.random() * fallbackGreetings.length)];

        res.json({
            text: fallback,
            voiceId: TUTOR_CONFIG.default.cartesiaVoiceId,
            isGreeting: true,
            error: 'Greeting generation failed'
        });
    }
}

module.exports = router;
// Exported for unit testing the duplicate-greeting guard.
module.exports.isInProgressSession = isInProgressSession;
// Exported so POST /api/student-moves can delegate a normalized tile move
// through the SAME lock + pipeline (see docs/BOARD_STUDENT_MOVES_INTEGRATION.md).
module.exports.runStudentTurn = runStudentTurn;
// …and so the tile-mat report (POST /api/student-moves/tiles) can write the
// board ledger without racing a turn that is rewriting it.
module.exports.acquireUserLock = acquireUserLock;
// Exported for unit testing the parent's language directive, which is otherwise
// only observable by reading the model's reply.
// Re-exported for the existing parent-chat prompt tests; the builder lives in
// utils/parentConferencePrompt.js.
module.exports.generateParentTeacherPrompt = generateParentTeacherPrompt;module.exports.debugPipelinePayload = debugPipelinePayload;

module.exports.buildCheckWorkSuffix = buildCheckWorkSuffix; // exported for tests
