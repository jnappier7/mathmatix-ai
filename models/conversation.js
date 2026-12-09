// models/conversation.js
// NEW FILE: Defines the schema for a new 'Conversation' collection.
// This decouples conversation history from the user document for scalability.

const mongoose = require('mongoose');
const Schema = mongoose.Schema;

// This sub-schema is identical to the one previously in user.js
const messageSchema = new Schema({
    role: { type: String, required: true }, // 'user' or 'assistant'
    content: { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    tutorId: { type: String, default: null }, // Tutor persona that authored this assistant message (e.g. 'bob')
    reaction: { type: String, default: null }, // Emoji reaction (e.g., '❤️', '👍', '💯')
    // Course scaffold tracking — persisted so progress survives across requests
    problemResult: { type: String, default: null }, // 'correct' | 'incorrect' | 'skipped' (set on AI messages)
    // Set when a later turn proved this verdict wrong (pipeline/verdictRepair.js):
    // the same answer, marked incorrect here, verified correct later. `to` is
    // 'correct' (this was the real solve) or 'withdrawn' (a repeat false miss).
    verdictRepair: {
        type: { from: String, to: String, at: Date },
        default: undefined,
    },
    scaffoldAdvanced: { type: Boolean, default: false }, // true on the user msg where an advance was granted
    // Numbered set answered in one message: per-item tally, so a checkpoint
    // counts N answers rather than one (pipeline/checkpointEvidence.js).
    problemItems: {
        type: { total: Number, correct: Number, wrong: Number },
        default: undefined,
    },
    // Structured problem metadata — set on AI messages that contain a math problem.
    // Computed once at persist time so the diagnose stage can read it directly
    // instead of re-parsing the AI's natural language text with fragile regex.
    problemInfo: {
        type: { type: String },       // e.g. 'derivative', 'arithmetic', 'linear_equation', 'word-problem'
        correctAnswer: { type: String },
        // 'llm' = a word problem solved once at persist time by the verifier's
        // answer engine; diagnose treats such a key as affirm-only. Absent for
        // keys the deterministic solver produced.
        source: { type: String },
    },
    // What this tutor turn ASKED, read once when it was written
    // (utils/pipeline/openQuestion.js). Graded in shadow beside the live
    // graders; it decides nothing a student sees. Written a moment after the
    // turn saves, so a fast reply may find it absent.
    openQuestion: {
        type: {
            kind: { type: String },        // final | substep | parallel | set | method | conceptual | none
            question: { type: String },    // the ask, restated with its givens
            answer: { type: String },      // its key; absent when the ask has no single answer
            finalAnswer: { type: String }, // the whole problem's final answer, for a student who jumps ahead
            model: { type: String },
        },
        default: undefined,
    },
    // Show My Work integration: when a student submits work for grading,
    // a 'user' message is appended with workCheckId pointing to the GradingResult.
    // The frontend renders these messages as rich work-check cards rather than
    // plain bubbles; the LLM still sees the human-readable summary in `content`.
    workCheckId: { type: Schema.Types.ObjectId, ref: 'GradingResult', default: null },
    // Uploaded files attached to a user message (image/PDF). Stored so the
    // transcript can re-render the attachment on history reload and let the
    // student click back to it — not just show it in the compose preview.
    // We intentionally store only the StudentUpload reference + type for the
    // CLIENT, NOT the filename (StudentUpload encrypts originalFilename as
    // sensitive). The image bytes are served on demand via
    // /api/student/uploads/:id/file.
    //
    // `extractedText` (PDF OCR) and `imageData` (downscaled data-URL) are
    // SERVER-ONLY worksheet-continuity fields: they make the conversation
    // document itself the reliable source of truth for "the worksheet we're
    // working from," so the tutor can re-pin it every turn without an
    // out-of-band StudentUpload lookup (which is written fire-and-forget and
    // can lose the race with a fast follow-up turn). They are stripped from
    // client responses (see routes/conversations.js) — never send them to the
    // browser.
    attachments: [{
        uploadId: { type: Schema.Types.ObjectId, ref: 'StudentUpload' },
        fileType: { type: String }, // 'image' | 'pdf'
        mimeType: { type: String },
        extractedText: { type: String }, // server-only: PDF OCR text for cross-turn pin
        imageData: { type: String },     // server-only: downscaled data-URL for cross-turn vision
        figures: { type: [String], default: undefined }, // server-only: PDF figure data-URLs, slot i = "[Figure i+1]" ('' = unavailable)
        _id: false
    }],
}, { _id: false });

const conversationSchema = new Schema({
    userId: {
        type: Schema.Types.ObjectId,
        ref: 'User',
        required: true,
        index: true // Index this field for faster lookups
    },
    conversationName: {
        type: String,
        default: 'Math Session'
    },
    topic: {
        type: String,
        default: null // e.g., "Fractions", "Linear Equations", "Geometry"
    },
    topicEmoji: {
        type: String,
        default: '📚' // Visual identifier for topic
    },
    conversationType: {
        type: String,
        enum: ['general', 'assessment', 'mastery', 'topic', 'course'],
        default: 'general'
    },
    startDate: {
        type: Date,
        default: Date.now
    },
    lastActivity: {
        type: Date,
        default: Date.now
    },
    isActive: {
        type: Boolean,
        default: true
    },
    // Which sign-in opened this conversation (utils/loginSession.js). The idle
    // window alone can't tell "same student, 20 minutes later, same sitting"
    // from "same student, logged out and back in" — and the owner's continuity
    // policy is stated in logins, not minutes. Null on conversations written
    // before this shipped (and by paths with no HTTP session): those are ADOPTED
    // by the next request rather than rolled, so a deploy never discards a live
    // session. See the header of utils/loginSession.js.
    loginSessionId: {
        type: String,
        default: null
    },
    // Started as the homepage preview and carried into a new account at signup
    // (routes/signup.js). The tutor is told so: the problem and the student's
    // steps are already in the messages, written with a different tutor.
    carriedFromPreview: { type: Boolean, default: false },
    isAssessment: {
        type: Boolean,
        default: false
    },
    isAssessmentComplete: {
        type: Boolean,
        default: false
    },
    assessmentResults: {
        estimatedGrade: { type: String, default: null }, // "5th Grade", "8th Grade", etc.
        skillLevel: { type: Number, default: null }, // 1-100 scale
        strengths: [String], // ["Fractions", "Basic Algebra"]
        weaknesses: [String], // ["Word Problems", "Geometry"]
        recommendedStartingPoint: { type: String, default: null },
        completedAt: { type: Date, default: null }
    },
    isMastery: {
        type: Boolean,
        default: false
    },
    masteryBadgeId: {
        type: String,
        default: null
    },
    masterySkillId: {
        type: String,
        default: null
    },
    // Session management enhancements
    isPinned: {
        type: Boolean,
        default: false
    },
    customName: {
        type: String,
        default: null // User-defined name (overrides auto-generated name)
    },
    messages: {
        type: [messageSchema],
        default: []
    },
    summary: {
        type: String,
        default: null
    },
    activeMinutes: {
        type: Number,
        default: 0
    },
    // Precise time tracking in seconds (activeMinutes is derived from this)
    activeSeconds: {
        type: Number,
        default: 0
    },
    // --- LIVE ACTIVITY TRACKING ---
    liveSummary: {
        type: String,
        default: null // Updated during session for live feed
    },
    // Parent-language copies of `summary`, keyed by language name:
    // { Spanish: { h: <hash of the English summary>, text } }. Filled lazily by
    // utils/summaryTranslation.js the first time a parent who reads that
    // language opens the dashboard; a changed summary (hash mismatch) re-translates.
    summaryTranslations: {
        type: mongoose.Schema.Types.Mixed,
        default: undefined
    },
    currentTopic: {
        type: String,
        default: null // e.g., "Linear Equations", "Fractions"
    },
    problemsAttempted: {
        type: Number,
        default: 0
    },
    problemsCorrect: {
        type: Number,
        default: 0
    },
    // First-try metric: counts each PROBLEM once, scored on the first attempt
    // (retries of an in-progress problem don't open a new slot; skips are
    // excluded). This is the honest accuracy denominator. Intentionally NO
    // default — legacy conversations leave it undefined so the progress
    // aggregation can fall back to problemsAttempted until they age out.
    firstTryAttempted: {
        type: Number
    },
    firstTryCorrect: {
        type: Number
    },
    strugglingWith: {
        type: String,
        default: null // e.g., "negative numbers", "isolating variables"
    },
    lastSummaryUpdate: {
        type: Date,
        default: null
    },
    // Last <BOARD> action emitted into this conversation (Phase B). The
    // pedagogy guard reads this to allow `clear` after a `verify` even
    // without an explicit student start-over signal. Null when no board
    // commands have been emitted yet.
    lastBoardAction: {
        type: String,
        enum: ['pose', 'apply', 'resolve', 'verify', 'clear', 'scaffold', null],
        default: null,
    },
    alerts: [{
        type: { type: String }, // 'struggle', 'milestone', 'help_request', 'session_start', 'session_end'
        message: String,
        timestamp: { type: Date, default: Date.now },
        acknowledged: { type: Boolean, default: false },
        severity: { type: String, default: null } // 'low', 'medium', 'high', 'urgent'
    }],
    // Session mood snapshot — persisted after each turn for dashboard visibility
    // and to avoid re-scanning full history on every request
    sessionMood: {
        trajectory: { type: String, enum: ['rising', 'falling', 'stable', 'recovered'], default: null },
        energy: { type: String, enum: ['high', 'medium', 'low'], default: null },
        momentum: { type: Number, default: 0 },
        inFlow: { type: Boolean, default: false },
        fatigueSignal: { type: Boolean, default: false },
        turnCount: { type: Number, default: 0 },
        emotionalState: { type: String, enum: ['anxiety', 'overthinking', 'frustration_spiral', 'disengagement', 'recovery', 'confident', 'neutral', null], default: null },
        emotionalConfidence: { type: Number, default: 0 },
        lastUpdated: { type: Date, default: null },
    },
    // ── Pipeline backbone fields ──
    // Phase tracker: evidence accumulation for instructional phase advancement.
    // Persisted across turns so the pipeline doesn't re-evaluate from scratch.
    phaseTracker: {
        type: Schema.Types.Mixed,
        default: null
    },
    // Session scorecard: deterministic teaching quality grades per turn.
    // Accumulated across the session for coaching feedback to the LLM.
    sessionScorecard: {
        type: Schema.Types.Mixed,
        default: null
    },
    // Last problem state: persisted so returning students can resume mid-problem.
    // Contains problemText, attemptCount, lastAttempt, and misconception if detected.
    lastProblemState: {
        type: Schema.Types.Mixed,
        default: null
    },
    // The problem the student is working on and which of its answers they
    // have supplied, per part — the answer boundary's memory. Written only by
    // utils/pipeline/activeProblem.js (via the pipeline); verify guards every
    // part the student has not supplied. See that module for the shape.
    activeProblem: {
        type: Schema.Types.Mixed,
        default: null
    },
    // Recent credited solves, [{ key, answer, at }] (last 10). Written only by
    // persist via utils/pipeline/solveCredit.js, so a problem re-solved after a
    // restart is not paid twice.
    solveLog: {
        type: Schema.Types.Mixed,
        default: undefined
    },
    // Canonical problem currently pinned on the WorkBoard PROBLEM card.
    // { tex, posedAt }. Set when a problem is posed, cleared on verify/clear.
    // The board synthesizer reads this so it never re-parses an
    // intermediate scratch line (or a stale earlier problem) as the
    // PROBLEM — the pin is the single source of truth for "what's on the
    // board". Null when the board has no active problem.
    boardProblem: {
        type: Schema.Types.Mixed,
        default: null
    },
    // Persistent Problem Card lifecycle for the Living Workspace board.
    // { current: { problemTex, posedAt, steps:[boardCommand] } | null,
    //   completed: [{ problemTex, steps, solved, completedAt }] } — capped
    // (12 problems / 60 steps each) by utils/pipeline/boardLedger.js, which is
    // the only writer. Replayed client-side on session switch / re-mount so
    // the board survives a reload. Null until the first board command lands.
    boardLedger: {
        type: Schema.Types.Mixed,
        default: null
    },
    // Session summary: compact snapshot for cross-session pattern detection.
    // Written at periodic intervals (every 10 turns) by the pipeline.
    sessionSummary: {
        type: Schema.Types.Mixed,
        default: null
    },
    // Next-turn graduation announcement. Set in persist when a verified chat
    // answer proves a skill; consumed at the START of the following turn
    // (pipeline/index) so the tutor opens by celebrating the mastery and moving
    // on to the next skill. Mastery is only known post-generate, so the
    // acknowledgement necessarily lands one turn later. Null when nothing pends.
    // Shape: { masteredSkillId, nextSkillId, nextLabel }.
    pendingGraduation: {
        type: Schema.Types.Mixed,
        default: null
    },
    // Additional metadata for special conversation types (e.g., parent-teacher)
    metadata: {
        type: Schema.Types.Mixed,
        default: {}
    }
}, { timestamps: true }); // Mongoose adds createdAt and updatedAt

// Indexes for efficient querying
conversationSchema.index({ isActive: 1, lastActivity: -1 });
conversationSchema.index({ userId: 1, topic: 1, isActive: 1 }); // For topic-based lookups
conversationSchema.index({ userId: 1, conversationType: 1, isActive: 1 }); // For conversation type filtering
conversationSchema.index({ userId: 1, lastActivity: -1 }); // For user activity history (dashboard queries)
conversationSchema.index({ userId: 1, isActive: 1 }); // For finding active sessions
conversationSchema.index({ userId: 1, isMastery: 1, isActive: 1 }); // Mastery mode session filtering
conversationSchema.index({ userId: 1, createdAt: -1 }); // Conversation history and archival

// Pre-validate hook to clean invalid messages BEFORE Mongoose schema validation runs.
// Using 'validate' instead of 'save' because Mongoose runs validation before save hooks,
// so a pre('save') hook would be too late — the required `content` check would already fail.
conversationSchema.pre('validate', function(next) {
    if (this.messages && Array.isArray(this.messages)) {
        const originalLength = this.messages.length;

        // Filter out messages with undefined or empty content
        this.messages = this.messages.filter((msg, index) => {
            if (!msg.content || typeof msg.content !== 'string' || msg.content.trim() === '') {
                console.warn(`[Conversation] Removing invalid message at index ${index} (conversationId: ${this._id}, userId: ${this.userId})`);
                console.warn(`[Conversation] Invalid message details: role=${msg.role}, content=${msg.content}, timestamp=${msg.timestamp}`);
                return false;
            }
            if (!msg.role || (msg.role !== 'user' && msg.role !== 'assistant' && msg.role !== 'system')) {
                console.warn(`[Conversation] Removing message with invalid role at index ${index}: ${msg.role}`);
                return false;
            }
            return true;
        });

        if (this.messages.length !== originalLength) {
            console.warn(`[Conversation] Removed ${originalLength - this.messages.length} invalid messages from conversation ${this._id}`);
        }
    }
    next();
});

// Field-level encryption for sensitive session data
const { encryptFields } = require('../utils/fieldEncryption');
conversationSchema.plugin(encryptFields, {
  fields: ['summary', 'liveSummary', 'strugglingWith']
});

const Conversation = mongoose.models.Conversation || mongoose.model('Conversation', conversationSchema);

module.exports = Conversation;