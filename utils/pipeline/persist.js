/**
 * PERSIST STAGE — Save state changes after response generation
 *
 * Handles all database writes in one place:
 * - Mastery evidence updates (4 pillars)
 * - IEP goal progress
 * - XP awards (3-tier ladder)
 * - Skill tracking
 * - Conversation save
 * - Misconception recording
 *
 * Separates "what happened" (from verify.extracted) from "save it" (here).
 *
 * @module pipeline/persist
 */

const BRAND_CONFIG = require('../brand');
const { sendSafetyConcernAlert } = require('../emailService');
const { recordMisconception } = require('../misconceptionDetector');
const { resolveSafetyConcern } = require('../contentFilter');
const { verifyAnswer } = require('../mathSolver');
const { solverStampFor } = require('./poseStamp');
const { solvePosedProblem, isWordProblemPose } = require('./llmVerifier');

// A word-problem stamp is started as soon as the tutor message is pushed and
// collected right before the conversation saves, so the one model call overlaps
// the rest of persist's work. Past this, the turn saves unstamped; the next
// student turn then grades the slow way (live verifier), exactly as today.
const WORD_PROBLEM_STAMP_TIMEOUT_MS = 3000;
const { computeXpBreakdown, applyXpToUser } = require('./xpEngine');
const { classifyTurn, problemKey, solveAnswer, isRepeatSolve, appendSolve, liveTextsFor } = require('./solveCredit');
const { planVerdictRepair, applyVerdictRepair, repairSkillAccuracy } = require('./verdictRepair');
const { emitGamificationEvent, bumpDailyStreak } = require('../gamificationEvents');
const { canonicalProblemId, contentHash, recordShownProblem } = require('../problemTracking');
const { getNextActions } = require('../nextActionSuggestions');
const { checkForInterventionAlert } = require('../interventionAlerts');
const { getReviewSummary } = require('../smartReviewQueue');
const { canonicalSkillId } = require('../skillCanonicalizer');
const { prettifyLabel } = require('../skillDisplayNames');
const { updateSkillMastery: engineUpdateSkillMastery, initializeSkillMastery } = require('../masteryEngine');
const { problemAssistance } = require('./boardLedger');
const { isIndependent } = require('./assistanceLadder');
const LearningCard = require('../../models/learningCard');
const { detectAha, reminderKey, shapeReminder, shapeAha, toClientCard, REMINDER_ACTIVATION_COUNT, misconceptionCardGate, validateReminderMath, sourceAttempt } = require('./learningCards');
const { advanceRung, currentRung, clearsPrerequisites } = require('../skillRung');
const { getSkillMasteryEntry, setSkillMasteryEntry, decodedMasteryMap, hasActiveBadge } = require('../masteryGuard');

/**
 * Begin solving a posed word problem. Resolves to `{ content, answer,
 * correctAnswer }` when the answer engine returned a single quantity, or null
 * when it did not (a description, a parse failure, an error, or the timeout).
 * Never rejects. `content` is the exact message text the stamp belongs to.
 */
function startWordProblemStamp(content, earlierContext, timeoutMs = WORD_PROBLEM_STAMP_TIMEOUT_MS) {
  const solve = solvePosedProblem(content, { earlierContext })
    .then(r => (r && r.numeric != null ? { content, answer: r.answer, correctAnswer: r.numeric } : null))
    .catch(err => {
      console.error('[Persist] Word-problem solve failed (non-fatal):', err.message);
      return null;
    });
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => {
      console.log('[Persist] Word-problem stamp timed out — saving unstamped');
      resolve(null);
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([solve, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Persist all state changes from a pipeline run.
 *
 * @param {Object} params
 * @param {Object} params.user - Mongoose user document
 * @param {Object} params.conversation - Mongoose conversation document
 * @param {Object} params.extracted - Structured data extracted from AI response (from verify stage)
 * @param {Object} params.diagnosis - Diagnosis result (from diagnose stage)
 * @param {Object} params.observation - Observation result (from observe stage)
 * @param {Object} params.decision - Decision result (from decide stage)
 * @param {string} params.responseText - Final cleaned response text
 * @param {string} params.originalMessage - Original student message
 * @param {number} params.aiProcessingSeconds - How long the AI took
 * @returns {Object} Persistence results for the response payload
 */
/**
 * Build a canonical, wrapper-free string for a detected math problem so
 * dedup hashes collide across sessions even when Maya's surrounding text
 * varies. Returns null when we can't extract anything useful — caller
 * falls back to responseText.
 *
 * Shape-by-shape because processMathMessage returns different keys per
 * problem type (limits use {numerator, denominator, approachValue, raw};
 * evaluation uses {expression}; arithmetic uses {left, operator, right};
 * etc.). We don't need a complete switchboard — just the types where the
 * wrapper-text fallback was causing dedup misses in practice.
 */
function extractCanonicalProblemText(problem) {
  if (!problem) return null;
  switch (problem.type) {
    case 'limit':
      // raw is the expression as the detector pulled it; combined with
      // approachValue it uniquely identifies the limit math.
      if (problem.raw && typeof problem.approachValue === 'number') {
        return `lim x→${problem.approachValue} of ${problem.raw}`;
      }
      return problem.raw || null;
    case 'evaluation':
    case 'expand_polynomial':
    case 'factor_quadratic':
    case 'factor_diff_of_squares':
      return problem.expression || null;
    case 'arithmetic':
      if (problem.left !== undefined && problem.right !== undefined && problem.operator) {
        return `${problem.left} ${problem.operator} ${problem.right}`;
      }
      return null;
    case 'quadratic_equation':
    case 'general_linear':
      return problem.expression || problem.equation || null;
    default:
      return problem.expression || problem.raw || null;
  }
}

/**
 * Decide whether the current graded answer is a RETRY of the problem already in
 * progress (so it should not be counted as a new first-try problem).
 *
 * lastProblemState holds the in-progress problem: attemptCount bumps on each
 * wrong try and the state is cleared on a correct answer. A retry therefore
 * requires a prior wrong attempt (attemptCount >= 1). To avoid mis-counting the
 * case where a student abandons a wrong problem and moves to a new one (stale
 * state), we also require the problem text to match when both are available;
 * when it can't be compared, we defer to the in-progress flag.
 *
 * @param {Object|null} lastProblemState
 * @param {Object} diagnosis
 * @returns {boolean}
 */
function isSameProblemRetry(lastProblemState, diagnosis) {
  if (!lastProblemState || (lastProblemState.attemptCount || 0) < 1) return false;
  const prev = String(lastProblemState.problemText || '').trim().toLowerCase();
  const curr = String(diagnosis?.problemInfo?.content || '').trim().toLowerCase();
  if (prev && curr) {
    const a = prev.slice(0, 60);
    const b = curr.slice(0, 60);
    return prev.includes(b) || curr.includes(a);
  }
  return true;
}

/**
 * The two moments the quests and the client celebrate on a graded turn:
 * `firstTry` — this problem's first attempt (right or wrong; quests count the
 * right ones), and `comeback` — right after a miss on the same problem.
 * Skips are neither.
 */
function turnMoments({ wasCorrect, wasSkipped }, isRetry) {
  return {
    firstTry: !wasSkipped && !isRetry,
    comeback: !!wasCorrect && !wasSkipped && !!isRetry,
  };
}

/**
 * The math domain (Skill.category) of this turn's skill — what the weekly
 * "Diverse Learner" challenge counts. Nothing ever set `observation.skillDomain`,
 * so that challenge sat at 0 for everyone. Looked up only while that challenge
 * is open, so ordinary turns pay no query. Never costs the student a turn.
 */
async function domainForChallenges(user, observation) {
  if (observation?.skillDomain) return observation.skillDomain;
  const open = (user.weeklyChallenges?.challenges || [])
    .some(c => c.targetType === 'domainsPracticed' && !c.completed);
  const skillId = observation?.activeSkill?.skillId;
  if (!open || !skillId) return null;
  try {
    const Skill = require('../../models/skill');
    const skill = await Skill.findOne({ skillId: canonicalSkillId(skillId) || skillId })
      .select('category').lean();
    return skill?.category || null;
  } catch (_) {
    return null;
  }
}

async function persist(params) {
  const {
    user, conversation, extracted, diagnosis, observation,
    decision, responseText, originalMessage, aiProcessingSeconds,
    sessionMood, evidence, masteryAttempt,
    // The board pin as it stood when the student sent this turn (before this
    // turn's board commands re-pinned or dropped it). Identifies the problem.
    pinnedProblemTex = null,
  } = params;

  const results = {
    xpBreakdown: { tier1: 0, tier2: 0, tier2Type: null, tier3: 0, tier3Behavior: null, total: 0 },
    problemAnswered: false,
    wasCorrect: false,
    wasSkipped: false,
    problemPartial: false,
    leveledUp: false,
    tutorsUnlocked: [],
    avatarBuilderUnlocked: false,
    iepGoalUpdates: [],
    courseProgressUpdate: null,
  };

  // ── 1. Process problem result ──
  // Prefer structured diagnosis over tag-based detection. Which turns FINISH a
  // problem lives in solveCredit: a correct step is not a solve (it used to be —
  // every step of 5(x+2) − 3x = 26 paid "clean solve"), and one problem pays out
  // once, so re-reaching an answer already credited after a restart earns nothing.
  //
  // correct_partial — a correct-but-incomplete multi-root answer — is still in
  // progress. Do NOT count it as a completed attempt and do NOT record it as
  // 'incorrect' — that would poison recentWrongCount and trigger a false
  // difficulty downgrade. Progress is tracked via lastProblemState below.
  const turnOutcome = classifyTurn({
    diagnosis,
    extracted,
    message: originalMessage,
    liveTexts: liveTextsFor(conversation, pinnedProblemTex),
  });
  const priorProblemState = conversation.lastProblemState || null;
  const solveKey = problemKey({ pinnedProblemTex, lastProblemState: priorProblemState, diagnosis });
  results.correctStep = turnOutcome.outcome === 'step';
  results.repeatSolve = false;
  if (turnOutcome.outcome === 'partial') {
    results.problemPartial = true;
  } else if (turnOutcome.outcome === 'answered') {
    results.problemAnswered = true;
    results.wasCorrect = turnOutcome.correct;
    results.wasSkipped = turnOutcome.skipped;
  }
  let solvedAnswer = null;
  if (results.wasCorrect) {
    solvedAnswer = solveAnswer({ diagnosis, observation, message: originalMessage });
    if (isRepeatSolve(conversation.solveLog, solveKey, solvedAnswer)) {
      // Already credited — a restart or re-check reaching the same answer. The
      // problem is finished (state clears below) but nothing is counted twice.
      results.repeatSolve = true;
      results.problemAnswered = false;
      results.wasCorrect = false;
    }
  }
  // "Clean" is first try: no earlier wrong attempt on this problem.
  let firstTry = !isSameProblemRetry(priorProblemState, diagnosis);

  // ── 1b. A reversed verdict repairs the attempt it was wrong about ──
  // The same answer, marked wrong earlier on this problem, verified correct now:
  // the earlier verdict was the error. Rewrite THAT attempt instead of counting
  // this one as a second, "comeback" attempt beside a false miss (course audit
  // C04 — see verdictRepair.js). Applied to the counters in §7.
  const verdictRepair = results.wasCorrect && !firstTry
    ? planVerdictRepair(conversation.messages, priorProblemState, diagnosis?.answer)
    : null;
  if (verdictRepair) {
    if (verdictRepair.restoresFirstTry) firstTry = true;
    results.verdictRepair = {
      missesRemoved: verdictRepair.missesRemoved,
      restoredFirstTry: verdictRepair.restoresFirstTry,
    };
    console.log(`[Persist] Verdict repair: ${verdictRepair.missesRemoved} false miss(es) on the same answer rewritten; first try ${verdictRepair.restoresFirstTry ? 'restored' : 'unchanged'}`);
  }

  // ── 2. Safety concern handling ──
  // The model's <SAFETY_CONCERN> tag first; else the server's own reading of
  // the student's words. The model does not reliably tag — on gpt-4o-mini it
  // answered 7 of 8 disclosures kindly and tagged ONE (live safety eval,
  // 2026-10-17), so without this fallback no adult was told. The other way
  // round too: a tag on school hyperbole ("gonna die if I fail") is vetoed —
  // see resolveSafetyConcern.
  const safetyConcern = resolveSafetyConcern(extracted.safetyConcern, originalMessage);
  if (safetyConcern) {
    console.error(`[Persist] SAFETY CONCERN - User ${user._id} (${user.firstName}) - ${safetyConcern}`);
    sendSafetyConcernAlert(
      { userId: user._id.toString(), firstName: user.firstName, lastName: user.lastName, username: user.username, gradeLevel: user.gradeLevel },
      safetyConcern,
      originalMessage
    ).catch(err => console.error('Failed to send safety alert:', err));
  }

  // ── 3. Skill mastery tracking ──
  // Driven by the VERIFIED answer (masteryAttempt), not an LLM tag. The
  // <SKILL_MASTERED> tag path is disabled (sidecar tells the model never to emit
  // it), and even on success the old path recorded only wins — so the
  // pillar/rung machine got no reliable chat input and the progress card never
  // advanced. Record every verified answer attempt, correct or not, against the
  // skill in focus. Fall back to the tag only if a deterministic attempt is absent.
  const masterySkillId = masteryAttempt?.skillId || extracted.skillMastered;
  if (masterySkillId) {
    const attemptCorrect = masteryAttempt ? masteryAttempt.correct === true : true;
    const { skillId, justProved } = updateSkillMastery(user, masterySkillId, observation, conversation, attemptCorrect);
    // The false misses landed in this skill's accuracy pillar as k wrong
    // attempts; this turn just recorded the right one. Take the k back out.
    if (verdictRepair && attemptCorrect) {
      const entry = getSkillMasteryEntry(user, skillId);
      if (repairSkillAccuracy(entry, verdictRepair.missesRemoved)) {
        setSkillMasteryEntry(user, skillId, entry);
        user.markModified('skillMastery');
      }
    }
    // Proving a skill clears everything beneath it, so a student never re-grinds
    // a prerequisite they have just demonstrated they own. Awaited but guarded:
    // a cascade failure must never cost the student the turn they just earned.
    if (justProved) {
      try {
        const { next, masteredLabel } = await cascadeBeneath(user, skillId);
        // Flag a next-turn graduation announcement (consumed in pipeline/index).
        // Mastery is only known here, after the tutor has already spoken, so the
        // celebration + move-on lands at the start of the following turn.
        conversation.pendingGraduation = {
          masteredSkillId: skillId,
          masteredLabel: masteredLabel || null,
          nextSkillId: next?.skillId || null,
          nextLabel: next?.label || null,
        };
        conversation.markModified('pendingGraduation');
      } catch (err) {
        console.error('[Persist] cascade failed for %s:', skillId, err);
      }
    }
  }

  if (extracted.skillStarted) {
    user.skillMastery = user.skillMastery || new Map();
    // key on the canonical (unified) skill id so learning/mastery state for one
    // concept never splits across a legacy id and its unified id
    const startedId = canonicalSkillId(extracted.skillStarted);
    const prior = getSkillMasteryEntry(user, startedId);
    // MERGE, never replace. This used to assign a fresh object, so revisiting a
    // skill the student had already worked on wiped its pillars, rung and
    // rungHistory — silently destroying the evidence behind an earned rung.
    if (!prior) {
      const entry = initializeSkillMastery(startedId);
      advanceRung(entry, 'learned', { via: 'lesson' });
      delete entry.__rungResult;
      entry.masteryScore = 30; // canonical 0-100 (utils/masteryScore.js)
      entry.notes = 'Currently learning with AI';
      setSkillMasteryEntry(user, startedId, entry);
    } else if (currentRung(prior) === 'none') {
      advanceRung(prior, 'learned', { via: 'lesson' });
      delete prior.__rungResult;
      prior.status = prior.status === 'ready' || !prior.status ? 'learning' : prior.status;
      prior.notes = 'Currently learning with AI';
      setSkillMasteryEntry(user, startedId, prior);
    }
    // A skill already at learned-or-better needs no downgrade for being revisited.
  }

  // ── 4. Learning insight ──
  if (extracted.learningInsight) {
    if (!user.learningProfile.memorableConversations) {
      user.learningProfile.memorableConversations = [];
    }
    user.learningProfile.memorableConversations.unshift({
      date: new Date(),
      summary: extracted.learningInsight,
      context: 'Learning insight from AI',
    });
    user.learningProfile.memorableConversations = user.learningProfile.memorableConversations.slice(0, 10);
    user.markModified('learningProfile');
  }

  // ── 5. IEP goal progress ──
  if (extracted.iepGoalUpdates.length > 0 && user.iepPlan?.goals) {
    for (const update of extracted.iepGoalUpdates) {
      const goalResult = processIepGoalUpdate(user, update.goalIdentifier, update.progressChange);
      if (goalResult) results.iepGoalUpdates.push(goalResult);
    }
    if (results.iepGoalUpdates.length > 0) {
      user.markModified('iepPlan');
    }
  }

  // ── 6. Misconception recording ──
  // Same bar as the notebook card (C07): a confirmed incorrect on the problem
  // the student attempted, and a description whose math is sound.
  if (diagnosis?.misconception && misconceptionConfirmed({ diagnosis, originalMessage, problemTex: pinnedProblemTex }).ok) {
    try {
      await recordMisconception(user, diagnosis.problemInfo?.type || 'unknown', {
        misconceptionName: diagnosis.misconception.name,
        errorDescription: diagnosis.misconception.description || '',
        severity: diagnosis.misconception.severity || 'medium',
      });
    } catch (err) {
      console.error('[Persist] Misconception recording failed:', err.message);
    }
  }

  // ── 7. Conversation update ──
  conversation.messages.push({ role: 'assistant', content: responseText.trim() });

  // Detect and store structured problem metadata on the AI message.
  // This lets the diagnose stage read it directly on the next turn instead of
  // re-parsing the AI's natural language text with fragile regex patterns.
  //
  // Two sources. The deterministic solver stamps anything it can parse. A WORD
  // problem — givens as plain numbers, no operator for the solver to find — is
  // solved once by the verifier's answer engine and stamped `source: 'llm'`.
  // Owner session, 2026-11-08: a rate problem was re-solved on every student
  // turn and twice graded against the wrong tutor message (the greeting's
  // warm-up), rejecting "300 miles". A stamp made when the problem is posed
  // cannot be mis-picked later — the problem IS the message it sits on — and
  // diagnose reads an llm stamp as affirm-only (it confirms a match, and a
  // mismatch defers to the live verifier), so a wrong stamp can never reject.
  let wordProblemStamp = null;
  try {
    // parseCleanProblem strips conversational prose before matching so
    // a tutor turn like "Here's another problem: Solve 4x+3=27" stores
    // correctAnswer=6 instead of a bogus 331 from the evaluation
    // catch-all. The bogus answer would otherwise poison the next
    // turn's diagnose stage and trigger an incorrect "answer wrong"
    // injection on a right answer.
    //
    // solverStampFor also refuses math the turn only MENTIONS (a restated
    // solution, a fraction inside a longer ask, a parallel example's equation
    // ahead of a different question) — see poseStamp.asksForKey.
    const stamp = solverStampFor(responseText);
    if (stamp) {
      const mathResult = stamp.parsed;
      const lastIdx = conversation.messages.length - 1;
      const problemType = stamp.info.type;
      const correctAnswer = stamp.info.correctAnswer;

      conversation.messages[lastIdx].problemInfo = stamp.info;

      // Record this AI-generated problem in the user's recent-problems history
      // so warmup/lesson prompts can avoid re-serving it within 7 days.
      //
      // The canonical content must come from the math itself, not the wrapper
      // text — "Hey Jason! Let's warm up with lim x→1 (x²-1)/(x-1)" and
      // "Welcome back! Try this one: lim x→1 (x²-1)/(x-1)" should collide.
      // Fallback to responseText only when no math is extractable.
      const problemContent = extractCanonicalProblemText(mathResult.problem) || responseText;
      const skillIdForRecord = observation?.activeSkill?.skillId
        || decision?.activeSkill?.skillId
        || null;
      const pid = canonicalProblemId({
        skillId: skillIdForRecord || problemType,
        content: problemContent,
        answer: correctAnswer,
      });
      recordShownProblem(user, {
        problemId: pid,
        skillId: skillIdForRecord,
        source: 'ai-text',
        contentHash: contentHash(problemContent),
        content: problemContent,
      });
      user.markModified('recentProblems');
    } else if (isWordProblemPose(responseText)) {
      // The tutor turn before this one, as context: a word problem posed as a
      // follow-up ("Now at that same rate, how far in 5 hours?") builds on it.
      const priorTutor = conversation.messages
        .filter(m => m.role === 'assistant')
        .slice(-2, -1)[0];
      wordProblemStamp = startWordProblemStamp(responseText.trim(), priorTutor?.content || null);
    }
  } catch (_) {
    // Non-fatal — worst case we fall back to re-parsing in diagnose
  }

  if (results.problemAnswered && verdictRepair) {
    // The original attempt becomes the solve; this turn is not a new attempt,
    // so it opens no slot and carries no problemResult of its own.
    applyVerdictRepair(conversation, verdictRepair);
    Object.assign(results, { firstTry: verdictRepair.restoresFirstTry, comeback: false });
  } else if (results.problemAnswered) {
    conversation.problemsAttempted = (conversation.problemsAttempted || 0) + 1;
    if (results.wasCorrect) {
      conversation.problemsCorrect = (conversation.problemsCorrect || 0) + 1;
    }

    // First-try metric — the honest accuracy signal. Count each PROBLEM once,
    // scored on the first attempt. lastProblemState still reflects the PRIOR
    // turn here (it's updated below), so if it holds this same problem with a
    // prior wrong attempt, this turn is a retry and must not open a new slot.
    // Skips aren't a genuine attempt, so they're excluded entirely.
    const isRetry = isSameProblemRetry(conversation.lastProblemState, diagnosis);
    Object.assign(results, turnMoments(results, isRetry));
    if (!results.wasSkipped && !isRetry) {
      conversation.firstTryAttempted = (conversation.firstTryAttempted || 0) + 1;
      if (results.wasCorrect) {
        conversation.firstTryCorrect = (conversation.firstTryCorrect || 0) + 1;
      }
    }

    const lastIdx = conversation.messages.length - 1;
    if (lastIdx >= 0) {
      conversation.messages[lastIdx].problemResult =
        results.wasCorrect ? 'correct' : (results.wasSkipped ? 'skipped' : 'incorrect');
    }
  }

  // A numbered set answered in one message is N answers, not one: keep the
  // per-item tally so a checkpoint counts every item (checkpointEvidence.js).
  // Stamped even when the set as a whole has no verdict — the items were
  // still answered.
  if (diagnosis?.batch && conversation.messages.length > 0) {
    const b = diagnosis.batch;
    conversation.messages[conversation.messages.length - 1].problemItems = {
      total: (b.items || []).length, correct: b.correct || 0, wrong: b.wrong || 0,
    };
  }

  // Mark scaffold advance point
  if (extracted.scaffoldAdvance && conversation.messages.length > 0) {
    conversation.messages[conversation.messages.length - 1].scaffoldAdvanced = true;
  }

  // ── 7a-cards. Learning-card capture (Live Workspace spec §7.2–7.3) ──
  // MUST run before 7b: conversation.lastProblemState still holds the PRIOR
  // turn's state here, and "was struggling, now correct" is the AHA signal.
  // Cross-session notebook writes; never allowed to cost the student a turn.
  results.learningCards = [];
  try {
    results.learningCards = await captureLearningCards({
      user, conversation, diagnosis, originalMessage, results, masteryAttempt, pinnedProblemTex,
    });
  } catch (cardErr) {
    console.error('[Persist] learning-card capture failed (non-fatal):', cardErr.message);
  }

  // ── 7b. Persist last problem state for session continuity ──
  if (results.problemPartial && diagnosis.multiRoot) {
    // Correct-but-incomplete multi-root answer: accumulate which roots the
    // student has supplied so far so the next turn knows what's still missing.
    // This is NOT a failed attempt, so attemptCount is left unchanged.
    const existingState = conversation.lastProblemState || {};
    conversation.lastProblemState = {
      problemText: existingState.problemText || (diagnosis.problemInfo?.content
        ? diagnosis.problemInfo.content.substring(0, 200) : null),
      attemptCount: existingState.attemptCount || 0,
      lastAttempt: diagnosis.answer,
      misconception: existingState.misconception || null,
      foundRoots: diagnosis.multiRoot.foundRoots,
      totalRoots: diagnosis.multiRoot.totalCount,
      updatedAt: new Date(),
    };
    conversation.markModified?.('lastProblemState');
  } else if (results.problemAnswered && !results.wasCorrect) {
    // Student is still working on this problem — save state for resume.
    // Preserve any roots already found so a wrong guess mid-set doesn't wipe
    // the student's prior correct roots.
    const existingState = conversation.lastProblemState || {};
    conversation.lastProblemState = {
      problemText: existingState.problemText || (diagnosis.problemInfo?.content
        ? diagnosis.problemInfo.content.substring(0, 200) : null),
      attemptCount: (existingState.attemptCount || 0) + 1,
      lastAttempt: diagnosis.answer,
      misconception: diagnosis.misconception?.name || null,
      ...(Array.isArray(existingState.foundRoots) ? { foundRoots: existingState.foundRoots } : {}),
      ...(existingState.totalRoots ? { totalRoots: existingState.totalRoots } : {}),
      updatedAt: new Date(),
    };
    conversation.markModified?.('lastProblemState');
  } else if (results.correctStep) {
    // A correct step: the problem stays open, and its attempt history with it.
    // Clearing here is what let every later step — and the final answer — read
    // as a first try on a problem already gotten wrong.
    const existingState = conversation.lastProblemState || {};
    conversation.lastProblemState = {
      ...existingState,
      problemText: existingState.problemText || (pinnedProblemTex ? String(pinnedProblemTex).substring(0, 200) : null),
      attemptCount: existingState.attemptCount || 0,
      updatedAt: new Date(),
    };
    conversation.markModified?.('lastProblemState');
  } else if (results.wasCorrect || results.repeatSolve) {
    // Problem solved — clear state
    conversation.lastProblemState = null;
    conversation.markModified?.('lastProblemState');
  }
  if (results.wasCorrect && solvedAnswer) {
    conversation.solveLog = appendSolve(conversation.solveLog, solveKey, solvedAnswer);
    conversation.markModified?.('solveLog');
  }

  conversation.lastActivity = new Date();

  // Persist session mood for dashboard visibility
  if (sessionMood && sessionMood.trajectory) {
    conversation.sessionMood = {
      trajectory: sessionMood.trajectory,
      energy: sessionMood.energy,
      momentum: sessionMood.momentum,
      inFlow: sessionMood.inFlow,
      fatigueSignal: sessionMood.fatigueSignal,
      turnCount: sessionMood.turnCount,
      emotionalState: sessionMood.emotionalState?.state || null,
      emotionalConfidence: sessionMood.emotionalState?.confidence || 0,
      lastUpdated: new Date(),
    };
  }

  // Struggle detection
  try {
    const { detectStruggle, detectTopic } = require('../activitySummarizer');
    conversation.currentTopic = detectTopic(conversation.messages);
    const struggleInfo = detectStruggle(conversation.messages.slice(-10));
    if (struggleInfo.isStruggling) {
      conversation.alerts = conversation.alerts || [];
      const recentAlert = conversation.alerts.find(a =>
        a.type === 'struggle' && !a.acknowledged &&
        (Date.now() - new Date(a.timestamp).getTime()) < 10 * 60 * 1000
      );
      if (!recentAlert) {
        conversation.alerts.push({
          type: 'struggle',
          message: `Struggling with ${struggleInfo.strugglingWith}`,
          timestamp: new Date(),
          acknowledged: false,
          severity: struggleInfo.severity,
        });
      }
      conversation.strugglingWith = struggleInfo.strugglingWith;
    }
  } catch (err) {
    console.error('[Persist] Struggle detection error:', err.message);
  }

  // Clean invalid messages
  if (conversation.messages && Array.isArray(conversation.messages)) {
    conversation.messages = conversation.messages.filter(msg =>
      msg.content && typeof msg.content === 'string' && msg.content.trim() !== ''
    );
  }

  // Collect the word-problem stamp started in §7. Looked up by content, not
  // index: the filter above may have rebuilt the array.
  if (wordProblemStamp) {
    try {
      const stamp = await wordProblemStamp;
      if (stamp) {
        const posed = [...conversation.messages].reverse()
          .find(m => m.role === 'assistant' && m.content === stamp.content);
        if (posed && !posed.problemInfo?.correctAnswer) {
          posed.problemInfo = { type: 'word-problem', correctAnswer: stamp.correctAnswer, source: 'llm' };
          conversation.markModified('messages');
          console.log(`[Persist] Stamped word problem: answer ${stamp.correctAnswer} (from "${stamp.answer}")`);
        }
      }
    } catch (err) {
      console.error('[Persist] Word-problem stamp failed (non-fatal):', err.message);
    }
  }

  await conversation.save();

  // ── 8. XP calculations (via shared xpEngine) ──
  results.xpBreakdown = computeXpBreakdown({
    wasCorrect: results.wasCorrect,
    recentMessages: conversation.messages.slice(-6),
    extracted,
    userLevel: user.level,
    isCourseSession: !!user.activeCourseSessionId,
    firstTry,
  });

  const xpResult = applyXpToUser(user, results.xpBreakdown);
  results.leveledUp = xpResult.leveledUp;
  results.tutorsUnlocked = xpResult.tutorsUnlocked;
  results.avatarBuilderUnlocked = xpResult.avatarBuilderUnlocked;
  results.coinsAwarded = xpResult.coinsAwarded || 0;

  // Badge progress + mastery completion check
  if (hasActiveBadge(user) && results.problemAnswered) {
    const masteryResult = updateBadgeProgress(user, results.wasCorrect);
    if (masteryResult.completed) {
      results.masteryCompleted = true;
      results.masterySuccess = masteryResult.success;
      results.badgeAwarded = masteryResult.badgeAwarded;
    }
  }

  // ── 8a-streak. Daily streak ──
  // Bump unconditionally on any persist call — reaching this stage means the
  // student sent a substantive message and received a reply. Decoupled from
  // problemAnswered because the turn-classifier is imperfect; gating the
  // streak on it left long-running users stuck at 2 days for months.
  const streakResult = bumpDailyStreak(user);
  results.streak = {
    current: user.dailyQuests?.currentStreak || 0,
    longest: user.dailyQuests?.longestStreak || 0,
    freezeUsed: streakResult.streakFreezeUsed || false,
    lost: streakResult.streakLost || 0,
  };
  user.markModified('dailyQuests');

  // ── 8b. Gamification events (daily quests, weekly challenges) ──
  if (results.problemAnswered) {
    const gamificationResult = emitGamificationEvent(user, 'problemSolved', {
      correct: results.wasCorrect,
      firstTry: !!results.firstTry,
      comeback: !!results.comeback,
      skillId: extracted.skillStarted || extracted.skillMastered || null,
      domain: await domainForChallenges(user, observation),
    });
    results.gamification = gamificationResult;

    // If a skill was mastered, emit that event too
    if (extracted.skillMastered) {
      emitGamificationEvent(user, 'skillMastered', { skillId: extracted.skillMastered });
    }

    // If a new skill was started, emit that event
    if (extracted.skillStarted) {
      emitGamificationEvent(user, 'newSkillStarted', { skillId: extracted.skillStarted });
      emitGamificationEvent(user, 'skillPracticed', { skillId: extracted.skillStarted });
    }

    // Mark nested objects as modified so Mongoose persists the changes.
    // emitGamificationEvent mutates user.dailyQuests and user.weeklyChallenges
    // in place, but Mongoose won't detect nested changes without this.
    user.markModified('dailyQuests');
    user.markModified('weeklyChallenges');
  }

  // ── 8c. Next Action suggestions ──
  const gamResult = results.gamification || {};
  // A problem is still open after this turn (a step, a hint, a question) when
  // one was pinned or in progress and the turn did not finish it. The standing
  // "go review X" nudges wait for the gap between problems.
  //
  // Also mid-problem: the tutor just asked the student something. A problem the
  // student typed into chat is not always pinned by this point in its first
  // turn, and a "2 daily quests remaining" card landed on top of the question
  // they were about to answer (external QA, 2026-12-06).
  // Ends on a question mark, give or take closing punctuation, markup or an emoji.
  const tutorAskedSomething = /\?[^\p{L}\p{N}?]{0,8}$/u.test(String(responseText || '').trim());
  const midProblem = !results.problemAnswered
    && (tutorAskedSomething
      || !!(pinnedProblemTex || conversation.lastProblemState || conversation.boardLedger?.current));
  results.nextActions = getNextActions(user, {
    leveledUp: results.leveledUp || false,
    badgeEarned: !!results.badgeAwarded,
    questCompleted: (gamResult.questsCompleted || []).length > 0,
    streakFreezeUsed: gamResult.streakFreezeUsed || false,
    streakLost: gamResult.streakLost || 0,
    midProblem,
  });

  // ── 8d. Intervention alert check ──
  try {
    const interventionAlert = checkForInterventionAlert(user);
    if (interventionAlert) {
      user.lastInterventionAlert = {
        timestamp: interventionAlert.timestamp,
        tier: interventionAlert.tier,
        riskScore: interventionAlert.riskScore,
      };
      results.interventionAlert = interventionAlert;

      // Add alert to the conversation so it shows in teacher's live feed
      conversation.alerts = conversation.alerts || [];
      conversation.alerts.push({
        type: interventionAlert.tier >= 3 ? 'struggle' : 'milestone',
        message: `[Tier ${interventionAlert.tier} Intervention] ${interventionAlert.recommendation}`,
        timestamp: interventionAlert.timestamp,
        acknowledged: false,
        severity: interventionAlert.urgency,
      });
    }
  } catch (err) {
    console.error('[Persist] Intervention alert check error:', err.message);
  }

  // ── 8e. Review summary (FSRS-driven) ──
  try {
    results.reviewSummary = getReviewSummary(user);
  } catch (err) {
    console.error('[Persist] Review summary error:', err.message);
  }

  // ── 9. AI time tracking ──
  // Fair-time floor: a genuine tutoring turn always meters at least
  // AI_TIME_FLOOR_SECONDS. Without this, the quota counts only raw server
  // LLM latency, so a dense multi-turn session on fast gpt-4o-mini (a few
  // seconds per turn) under-counts to near-zero — e.g. a 10-turn, ~12-minute
  // session billed as "2 minutes". Slow turns (gpt-4o vision grading) still
  // bill their true latency via max(). Only real turns are lifted: the
  // aiProcessingSeconds > 0 guard means non-turns still bill nothing.
  const AI_TIME_FLOOR_SECONDS = Number(process.env.AI_TIME_FLOOR_SECONDS) || 30;
  const billedSeconds = aiProcessingSeconds > 0
    ? Math.max(aiProcessingSeconds, AI_TIME_FLOOR_SECONDS)
    : 0;
  if (billedSeconds > 0) {
    // The charge itself (window roll, atomic $inc, legacy-pack drawdown) lives
    // in utils/aiTimeMeter — shared with utils/voiceSession so a text second and
    // a voice second are spent from the same pool by the same arithmetic. This
    // block used to own a private copy, and the voice copy had already drifted
    // out of sync with it.
    const { meterAiSeconds, FREE_WEEKLY_SECONDS: FREE_WEEKLY } = require('../aiTimeMeter');
    const charge = await meterAiSeconds(user, billedSeconds);
    const updatedWeekly = charge.usedSeconds;

    results.aiTimeUsed = billedSeconds;
    // Only surface a remaining-free-seconds number for students the quota
    // actually meters. `subscriptionTier === 'free'` alone is NOT that test —
    // school-licensed and parent-covered students keep tier 'free' but pass
    // usageGate unconditionally; reporting 0 here made the client render a
    // "No AI time left" wall while the tutor kept (correctly) responding.
    let metered = !user.subscriptionTier || user.subscriptionTier === 'free';
    if (metered) {
      try {
        const { hasUnmeteredAiAccess } = require('../../middleware/usageGate');
        metered = !(await hasUnmeteredAiAccess(user));
      } catch (err) {
        console.error('[Persist] Unmetered-access check error:', err.message);
      }
    }
    results.freeWeeklySecondsRemaining = metered
      ? Math.max(0, FREE_WEEKLY - updatedWeekly)
      : null;

    // ── Trial engagement telemetry ──
    // Deliberately INSIDE the billed-turn block, so "a genuine tutoring turn"
    // has exactly one definition — the meter's. A turn that was not worth
    // charging for is not worth counting as trial usage either, and putting the
    // count anywhere else would create a second, quietly diverging answer to the
    // same question.
    //
    // The counters are mutated on `user` and ride out on the user.save() below;
    // no extra write. recordTrialActivity returns only THRESHOLD crossings —
    // trial_activated once, trial_returned once per distinct new day — so a
    // whole 14-day trial writes at most 14 rows, not one per turn. It returns an
    // empty array for everyone not trialing, which is almost everyone.
    try {
      // Lazy-required to match the surrounding block (meterAiSeconds,
      // hasUnmeteredAiAccess) and to keep telemetry off the module graph of
      // every caller that imports persist.
      const { recordTrialActivity } = require('../trialGrant');
      const { recordConversionEvent } = require('../conversionEvents');
      for (const { event, context } of recordTrialActivity(user)) {
        recordConversionEvent(event, { userId: user._id, context });
      }
    } catch (err) {
      // Telemetry must never break a tutoring turn (same rule as
      // recordConversionEvent's own error swallowing).
      console.error('[Persist] Trial engagement telemetry error:', err.message);
    }
  }

  // ── Persist cognitive load snapshot ──
  if (evidence?.cognitiveLoad && evidence.cognitiveLoad.load != null) {
    if (!user.learningEngines) {
      user.learningEngines = { bkt: {}, fsrs: {}, consistency: {}, cognitiveLoadHistory: [], interleavingStats: {} };
    }
    if (!user.learningEngines.cognitiveLoadHistory) {
      user.learningEngines.cognitiveLoadHistory = [];
    }
    const sessionMinutes = conversation.createdAt
      ? (Date.now() - new Date(conversation.createdAt).getTime()) / 60000
      : 0;
    user.learningEngines.cognitiveLoadHistory.push({
      date: new Date(),
      avgLoad: evidence.cognitiveLoad.load,
      peakLoad: Math.max(
        evidence.cognitiveLoad.load,
        ...(user.learningEngines.cognitiveLoadHistory
          .filter(h => h.date && (Date.now() - new Date(h.date).getTime()) < 3600000)
          .map(h => h.peakLoad || 0))
      ),
      level: evidence.cognitiveLoad.level,
      sessionMinutes: Math.round(sessionMinutes),
    });
    // Keep last 50 snapshots
    if (user.learningEngines.cognitiveLoadHistory.length > 50) {
      user.learningEngines.cognitiveLoadHistory = user.learningEngines.cognitiveLoadHistory.slice(-50);
    }
    user.markModified('learningEngines.cognitiveLoadHistory');
  }

  // Save user
  await user.save();

  // Level correction safety net
  let correctLevel = 1;
  while (user.xp >= BRAND_CONFIG.cumulativeXpForLevel(correctLevel + 1)) correctLevel++;
  if (user.level !== correctLevel) {
    user.level = correctLevel;
    await user.save();
  }

  return results;
}

/**
 * Update skill mastery from a <SKILL_MASTERED:skillId> tag.
 * Records it as evidence for the 4-pillar system.
 */
/**
 * Clear every prerequisite beneath a newly-proved skill.
 *
 * Loads the unified catalog through the shared cache so the graph is the same
 * one the closure engine and the board read. Returns the ids cleared, so the
 * caller can surface the cascade ("Slope unlocked 6 skills") rather than having
 * it happen invisibly.
 */
async function cascadeBeneath(user, skillId) {
  const { configCache } = require('../cache');
  const Skill = require('../../models/skill');
  const { buildGraph, applyProofCascade, nearestClosableBand } = require('../skillClosure');

  const skills = await configCache.getOrSet(
    'skills:unified',
    () => Skill.find({ isActive: true, source: 'unified-taxonomy' }).lean(),
    3600
  );
  if (!skills.length) return { cleared: [], next: null };

  // The closure engine reasons in logical (dotted) ids, so it operates on a
  // decoded view. Entry objects are shared with the stored subdocuments, so
  // in-place mutations already land; newly-cleared keys are written back through
  // the encoder so the Mongoose Map never sees a dot.
  const graph = buildGraph(skills);
  const decoded = decodedMasteryMap(user);
  const { cleared } = applyProofCascade(graph, decoded, skillId);
  for (const clearedId of cleared) {
    setSkillMasteryEntry(user, clearedId, decoded.get(clearedId));
  }

  // A readable name for the skill just mastered, so the spoken handoff never
  // parrots a raw dotted id.
  const masteredLabel = (skills.find((s) => s.skillId === skillId) || {}).studentLabel || null;

  // Name the next skill to graduate to, reusing the graph and the now-updated
  // mastery view — same source the skill map (/api/mastery/map) reads, so the
  // card and the tutor's spoken handoff always agree.
  let next = null;
  try {
    const hidden = new Set(skills.filter((s) => s.provisional).map((s) => s.skillId));
    const near = nearestClosableBand(graph, decoded, { hidden });
    const nextId = near && near.attackable[0];
    if (nextId) {
      const label = (skills.find((s) => s.skillId === nextId) || {}).studentLabel || null;
      next = { skillId: nextId, label };
    }
  } catch (err) {
    console.error('[Persist] next-skill lookup failed (non-fatal):', err.message);
  }

  return { cleared, next, masteredLabel };
}

/**
 * Record a verified skill demonstration from a chat turn.
 *
 * This used to be a second, independent implementation of the whole mastery
 * model — its own pillars, its own scoring formula (unweighted mean of three,
 * against masteryEngine's weighted four), and its own thresholds. Its bar was
 * `accuracy >= 0.90 && total >= 3`, so THREE demonstrations was mastery. That is
 * the path that produced "100% mastered" beside a "Continue" button in
 * production, and it is the main tutoring flow — every chat turn runs it.
 *
 * It now delegates to masteryEngine.updateSkillMastery, which delegates rung
 * transitions to utils/skillRung. One model, one set of gates, one receipt.
 *
 * TWO-SIDED EVIDENCE. `correct` is now passed through from the verified
 * diagnosis, so incorrect chat attempts land in `pillars.accuracy` too and the
 * accuracy gate is real — not the vacuous 1.0-by-construction it was when this
 * only fired on the (now disabled) <SKILL_MASTERED> success tag.
 */
function updateSkillMastery(user, rawSkillId, observation, conversation, correct = true) {
  user.skillMastery = user.skillMastery || new Map();
  // Canonicalize to the unified skill id for storage/lookup; keep the original
  // id only for deriving a readable "recent win" label below.
  const skillId = canonicalSkillId(rawSkillId);
  const existing = getSkillMasteryEntry(user, skillId) || initializeSkillMastery(skillId);
  const wasOwned = clearsPrerequisites(existing);

  // Independence: primary signal is the assistance ladder (spec §12) — the
  // tutor's RECORDED actions on this problem, max-folded into the board
  // ledger. Ladder ≥5 (strategic question and up) means the thinking didn't
  // happen unaided. The old word-scan proxy (the student asking for help)
  // stays as a fallback: it still catches help requests on turns that never
  // reached the board (ledger null), and costs nothing when the ladder fires.
  const recentMsgs = conversation.messages.slice(-6);
  const askedForHelp = recentMsgs.some(msg =>
    msg.role === 'user' && /\b(hint|help|stuck|don'?t know|idk|confused)\b/i.test(msg.content)
  );
  const assistance = problemAssistance(conversation.boardLedger);
  const usedHint = (assistance != null) ? !isIndependent(assistance) || askedForHelp : askedForHelp;

  const updated = engineUpdateSkillMastery(existing, {
    correct: correct !== false,
    hintUsed: usedHint,
    problemContext: observation?.problemContext,
    responseTime: observation?.responseTime
  });

  const justProved = !!updated.__justProved;
  delete updated.__justProved;
  const acc = updated.pillars?.accuracy || {};
  updated.notes = `AI-verified demonstration (${acc.correct || 0}/${acc.total || 0} correct)`;

  setSkillMasteryEntry(user, skillId, updated);

  // Add to recent wins the first time the skill is genuinely owned.
  if (justProved && !wasOwned) {
    if (!user.learningProfile.recentWins) user.learningProfile.recentWins = [];
    // Normalize both kebab and dot-encoded unified ids to a readable label
    // (sync path — no catalog lookup; the display readers resolve the formal
    // catalog name at read time).
    const displayName = prettifyLabel(rawSkillId);
    user.learningProfile.recentWins.unshift({ skill: skillId, description: `Mastered ${displayName}`, date: new Date() });
    user.learningProfile.recentWins = user.learningProfile.recentWins.slice(0, 10);
    user.markModified('learningProfile');
  }

  user.markModified('skillMastery');
  return { skillId, justProved };
}

/**
 * Process a single IEP goal progress update.
 */
function processIepGoalUpdate(user, goalIdentifier, progressChange) {
  let targetGoal = null;
  let goalIndex = -1;

  // Try index first
  const idx = parseInt(goalIdentifier, 10);
  if (!isNaN(idx) && idx >= 0 && idx < user.iepPlan.goals.length) {
    targetGoal = user.iepPlan.goals[idx];
    goalIndex = idx;
  } else {
    // Find by description
    for (let i = 0; i < user.iepPlan.goals.length; i++) {
      if (user.iepPlan.goals[i].description?.toLowerCase().includes(goalIdentifier.toLowerCase())) {
        targetGoal = user.iepPlan.goals[i];
        goalIndex = i;
        break;
      }
    }
  }

  if (!targetGoal || targetGoal.status !== 'active') return null;

  const oldProgress = targetGoal.currentProgress || 0;
  const newProgress = Math.max(0, Math.min(100, oldProgress + progressChange));
  targetGoal.currentProgress = newProgress;

  if (!targetGoal.history) targetGoal.history = [];
  targetGoal.history.push({ date: new Date(), editorId: user._id, field: 'currentProgress', from: oldProgress, to: newProgress });

  if (newProgress >= 100 && targetGoal.status === 'active') {
    targetGoal.status = 'completed';
  }

  return { goalIndex, description: targetGoal.description, oldProgress, newProgress, change: progressChange, completed: newProgress >= 100 };
}

/**
 * Update badge progress when a problem is answered.
 * Returns mastery completion info so chat.js can send celebration data.
 *
 * Also enforces a staleness valve: if a badge has been attempted well past
 * its required number of problems without reaching the accuracy threshold,
 * we clear it. Otherwise it would stay pinned to the user forever and keep
 * dominating the tutor's focus and the suggestion chips.
 *
 * @returns {{ completed: boolean, success: boolean, badgeAwarded: Object|null, stuckCleared?: boolean }}
 */
function updateBadgeProgress(user, wasCorrect) {
  const { isBadgeStuck, clearActiveBadge } = require('../masteryGuard');

  const badge = user.masteryProgress.activeBadge;
  // No requirements → nothing to complete. `n < undefined` is false, so without
  // this an incomplete badge record reads as EARNED (see hasActiveBadge).
  if (!badge?.badgeId || !(badge.requiredProblems > 0)) {
    return { completed: false, success: false, badgeAwarded: null };
  }
  badge.problemsCompleted = (badge.problemsCompleted || 0) + 1;
  if (wasCorrect) badge.problemsCorrect = (badge.problemsCorrect || 0) + 1;

  user.markModified('masteryProgress');

  // Check for badge completion
  const accuracy = badge.problemsCorrect / badge.problemsCompleted;
  if (badge.problemsCompleted < badge.requiredProblems || accuracy < badge.requiredAccuracy) {
    // Not earned yet — but check if we've been hammering this badge with
    // no path to success. If so, clear it so the next session starts fresh.
    if (isBadgeStuck(badge)) {
      clearActiveBadge(user, 'staleness valve: attempts exceeded threshold without earning');
      return { completed: false, success: false, badgeAwarded: null, stuckCleared: true };
    }
    return { completed: false, success: false, badgeAwarded: null };
  }

  // Badge earned — award it
  if (!user.badges) user.badges = [];
  const alreadyEarned = user.badges.find(b => b.badgeId === badge.badgeId);
  if (alreadyEarned) {
    // Completion is an EVENT, reported once when the badge is earned. Reporting
    // it again on every later answered turn stamped masteryCompleted/
    // masterySuccess:true onto wrong answers.
    return { completed: false, success: false, badgeAwarded: null };
  }

  user.badges.push({ badgeId: badge.badgeId, earnedDate: new Date(), score: Math.round(accuracy * 100) });
  user.xp = (user.xp || 0) + 500; // Badge XP bonus
  user.markModified('badges');

  // Unlock skill on skill map (canonical unified id)
  const skillId = canonicalSkillId(badge.skillId);
  if (!user.skillMastery) user.skillMastery = new Map();
  const entry = getSkillMasteryEntry(user, skillId) || initializeSkillMastery(skillId);
  if (!clearsPrerequisites(entry)) {
    // MERGE, never replace. This used to assign a bare object, so earning a badge
    // destroyed the skill's pillars, rung and rungHistory — wiping the receipts
    // for work the student had actually done.
    //
    // A completed badge is a real, gated demonstration (see badgePhaseController),
    // so it proves the skill via 'challenge' rather than being asserted.
    advanceRung(entry, 'proved', {
      via: 'challenge',
      evidence: {
        correct: Math.round(accuracy * (badge.problemsCompleted || 0)),
        total: badge.problemsCompleted || 0,
        hintsUsed: entry.pillars?.independence?.hintsUsed || 0,
        badgeId: badge.badgeId
      }
    });
    delete entry.__rungResult;
    if (clearsPrerequisites(entry)) entry.status = 'mastered';
    setSkillMasteryEntry(user, skillId, entry);
  }

  return {
    completed: true,
    success: true,
    badgeAwarded: {
      badgeId: badge.badgeId,
      // Not every badge source sets badgeName/tier consistently — fall back so
      // the client never renders "undefined". A missing tier is left null (the
      // skill-practice path has a numeric milestone, not a bronze/silver tier).
      badgeName: badge.badgeName || badge.name || 'New Badge',
      tier: badge.tier || null,
      xpBonus: 500,
      totalBadges: user.badges.length,
    },
  };
}

/**
 * Learning-card capture (Live Workspace spec §7.2–7.3) — the notebook fills
 * itself from the turn's verified signals; no extra LLM call.
 *
 * Reminder: a diagnosed misconception on a wrong answer upserts ONE card per
 * misconception per student; the card only surfaces to the client once the
 * mistake has recurred (REMINDER_ACTIVATION_COUNT) — first time is learning,
 * second is a pattern. AHA: verified-correct after struggle, with realization
 * language in the student's own message; their words become the card.
 * Detection is pure (utils/pipeline/learningCards.js); this owns the writes.
 */
// A "wrong" verdict whose answer is equivalent to the key is a grader false
// negative, not a mistake — and the AI analysis will rationalize it anyway
// ("calculated 3 + 4 as 7 instead of recognizing that it equals 7"). Never
// write that into the student's notebook.
function answerIsActuallyRight(diagnosis) {
  const a = diagnosis?.answer;
  const k = diagnosis?.correctAnswer;
  if (a == null || k == null || a === '' || k === '') return false;
  try { return verifyAnswer(String(a), String(k)).isCorrect === true; } catch { return false; }
}

// A tool call's JSON tail once bled into the board's problem text
// ("4(x - 2) = 24'}]} ### BoardTranslation {"). Cut at any such marker.
function cleanCardProblemTex(tex) {
  if (tex == null) return null;
  const cut = String(tex).split(/['"]\s*\}\s*\]\s*\}|#{2,}\s*\w|\bBoardTranslation\b/)[0].trim();
  return cut || null;
}

/**
 * May this turn's diagnosed misconception be written anywhere persistent?
 * Course audit C07: a card claiming 1/3 + 1/6 = 1/2 was a mistake was born
 * from a misgraded turn and re-counted after correct work. Persistent guidance
 * needs (a) a confirmed incorrect on the exact problem attempted and (b) a
 * card whose own arithmetic is right. Either failing → save nothing.
 */
function misconceptionConfirmed({ diagnosis, originalMessage, problemTex }) {
  if (!diagnosis?.misconception?.name) return { ok: false, reason: 'no_misconception' };
  if (diagnosis.recheck) return { ok: false, reason: 'recheck' };
  if (answerIsActuallyRight(diagnosis)) return { ok: false, reason: 'answer_is_right' };
  const gate = misconceptionCardGate({
    diagnosis, originalMessage, problemTex,
    answersMatch: (a, k) => { try { return verifyAnswer(String(a), String(k)).isCorrect === true; } catch { return false; } },
  });
  if (!gate.ok) return gate;
  const cardMath = validateReminderMath(diagnosis.misconception);
  if (!cardMath.ok) return { ok: false, reason: cardMath.reason };
  return { ok: true, reason: null };
}

async function captureLearningCards({ user, conversation, diagnosis, originalMessage, results, masteryAttempt, pinnedProblemTex = null }) {
  const out = [];
  const skillId = masteryAttempt?.skillId || null;
  const problemTex = cleanCardProblemTex(pinnedProblemTex || conversation.boardLedger?.current?.problemTex
    || (diagnosis?.problemInfo?.content ? String(diagnosis.problemInfo.content).slice(0, 500) : null));

  const confirmed = diagnosis?.misconception?.name
    ? misconceptionConfirmed({ diagnosis, originalMessage, problemTex })
    : { ok: false, reason: 'no_misconception' };
  if (diagnosis?.misconception?.name && !confirmed.ok) {
    console.log(`[Persist] reminder card skipped (${confirmed.reason}): ${diagnosis.misconception.name}`);
  }
  if (confirmed.ok) {
    const key = reminderKey(diagnosis.misconception.name);
    if (key) {
      const shaped = shapeReminder(diagnosis.misconception);
      const attempt = sourceAttempt({ diagnosis, problemTex, conversationId: conversation._id, originalMessage });
      const card = await LearningCard.findOneAndUpdate(
        { userId: user._id, type: 'reminder', misconceptionKey: key },
        {
          $setOnInsert: { skillId, conversationId: conversation._id },
          // The card speaks for its LATEST confirmed occurrence, so its text,
          // its problem and its source attempt always describe the same work —
          // an insert-only body outlived the problem it was written about.
          $set: {
            title: shaped.title, body: shaped.body, problemTex,
            lastSeenAt: new Date(), archived: false,
          },
          $inc: { seenCount: 1 },
          $push: { sourceAttempts: { $each: [attempt], $slice: -10 } },
        },
        { upsert: true, new: true }
      );
      if (card.seenCount >= REMINDER_ACTIVATION_COUNT) out.push(toClientCard(card));
    }
  }

  const aha = detectAha({
    message: originalMessage,
    wasCorrect: results.wasCorrect,
    priorProblemState: conversation.lastProblemState,
  });
  if (aha.isAha) {
    // One AHA per conversation per 10 minutes — a hot streak is one moment,
    // not a card-printing machine (rewards must not track message volume).
    const recent = await LearningCard.findOne({
      userId: user._id, type: 'aha', conversationId: conversation._id,
      createdAt: { $gte: new Date(Date.now() - 10 * 60 * 1000) },
    }).select('_id').lean();
    if (!recent) {
      const shaped = shapeAha(aha.quote, skillId);
      const card = await LearningCard.create({
        userId: user._id, type: 'aha',
        title: shaped.title, body: shaped.body, quote: aha.quote,
        skillId, conversationId: conversation._id, problemTex,
      });
      out.push(toClientCard(card));
    }
  }

  return out;
}

module.exports = {
  persist,
  updateSkillMastery,
  processIepGoalUpdate,
  updateBadgeProgress,
  answerIsActuallyRight,
  misconceptionConfirmed,
  cleanCardProblemTex,
  isSameProblemRetry,
  turnMoments,
  domainForChallenges,
};
