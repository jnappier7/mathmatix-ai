/**
 * VERIFY STAGE — Post-processing checks on AI output
 *
 * Runs the output through safety and quality filters:
 * 1. Anti-answer leak (worksheetGuard)
 * 2. Reading level enforcement (IEP readability)
 * 3. Visual teaching enforcement
 * 4. Tag stripping (remove system tags from student-facing text)
 *
 * @module pipeline/verify
 */

const { detectAnswerKeyResponse, detectWorkedSolution, detectAnswerAnnouncement } = require('../worksheetGuard');
const { stripTemplateTokens } = require('./templateTokens');
const { checkReadingLevel, buildSimplificationPrompt } = require('../readability');
const { enforceVisualTeaching } = require('../visualCommandEnforcer');
const { parseVisualTeaching } = require('../visualTeachingParser');
const { processAIResponse } = require('../chatBoardParser');
const { replaceDashes } = require('../dashNormalizer');
const { callLLM } = require('../llmGateway');
const { ACTIONS, namesKey } = require('./decide');
const { MESSAGE_TYPES, detectBareProblemDrop } = require('./observe');
const { isSheetCheckable, findRevealedCorrections, buildSheetCheckFallback } = require('./checkWorkVerifier');
const {
  extractPosedEquations,
  findValueReveal,
  creditStudentStatements,
  restatesStudentAnswer,
  findKnownValueReveal,
  findChoiceKeyReveal,
} = require('./valueLeak');
const {
  VERIFICATION_STATES,
  ASSERTIONS,
  classifyAssertionFast,
  mayAssertCorrectness,
  checkInvariant,
} = require('./verificationState');

const PRIMARY_CHAT_MODEL = process.env.TUTOR_MODEL || 'gpt-4o-mini'; // rewrites/simplifications follow the tutor model

// Small, fast model for the assertion classifier. It reads only the tutor's own
// output and answers one question, so it needs no persona, no history, and no
// reasoning capacity beyond reading comprehension.
const ASSERTION_CLASSIFIER_MODEL = 'gpt-4o-mini';

// Escape hatch. The invariant changes tutor behaviour on every unverifiable turn
// (it must ask rather than assert), so it is worth being able to switch off in
// production without a deploy while its effect on real sessions is measured.
// Default ON — the failure it prevents is worse than the caution it adds.
const ASSERTION_GUARD_ENABLED = process.env.ASSERTION_GUARD !== 'off';

/**
 * Does this tutor response claim the student's work is right or wrong?
 *
 * Semantic, not syntactic. The guard this replaces keyed on a list of rejection
 * OPENERS; the response that caused the incident began "Whoa, hold up —" and
 * matched none of them. Any fixed list has that hole, so the decision is handed
 * to a model that reads the sentence instead of matching its prefix.
 *
 * Fails CLOSED: on error or unparseable output it returns NONE, so a classifier
 * outage degrades to today's behaviour rather than regenerating every turn.
 *
 * @param {string} text - the tutor's response
 * @param {string|null} studentAnswer - what the student submitted, for context
 * @returns {Promise<string>} an ASSERTIONS value
 */
async function classifyAssertionLLM(text, studentAnswer) {
  try {
    const completion = await callLLM(ASSERTION_CLASSIFIER_MODEL, [
      {
        role: 'system',
        content:
          'You classify a math tutor\'s reply. Answer ONE question: does the reply tell the student their work is CORRECT, tell them it is INCORRECT, or make no claim either way?\n\n' +
          'Count as INCORRECT: any claim of an error, correction, doubt, or challenge to the work — including soft or indirect forms ("hold up", "walk me through that", "are you sure?", "let\'s double-check that", "where did that come from?") when they imply the student made a mistake.\n' +
          'Count as CORRECT: any affirmation the work is right, including implicit ones ("exactly", "now move to the next step").\n' +
          'Count as NEITHER: teaching, explaining, or asking a genuine question that carries no verdict — including asking the student to show their reasoning when nothing suggests they erred.\n\n' +
          'Respond with JSON ONLY: {"verdict":"correct|incorrect|neither","confidence":<0.0-1.0>}',
      },
      {
        role: 'user',
        content:
          (studentAnswer ? `The student submitted: ${String(studentAnswer).slice(0, 200)}\n\n` : '') +
          `Tutor reply:\n${String(text).slice(0, 1500)}`,
      },
    ], { temperature: 0, max_tokens: 60, response_format: { type: 'json_object' } });

    const raw = completion?.choices?.[0]?.message?.content?.trim() || '';
    const parsed = JSON.parse(raw);
    const confidence = typeof parsed.confidence === 'number' ? parsed.confidence : 0;

    // A weak signal must not trigger a rewrite — regenerating a perfectly good
    // reply is its own kind of damage.
    if (confidence < 0.6) return ASSERTIONS.NONE;
    if (parsed.verdict === 'correct') return ASSERTIONS.CORRECT;
    if (parsed.verdict === 'incorrect') return ASSERTIONS.INCORRECT;
    return ASSERTIONS.NONE;
  } catch (err) {
    console.error('[Verify] Assertion classifier failed:', err.message);
    return ASSERTIONS.NONE;
  }
}

/**
 * The reply when a rewrite STILL asserts a verdict the pipeline doesn't hold.
 * Keeps the tutor's own next question when that question is itself neutral —
 * the lesson moves on in the tutor's voice — and states only what the verdict
 * licenses: affirm a verified-correct step, nothing for an unverified one.
 */
function invariantFallbackText(text, state) {
  const questions = String(text || '').match(/[^.!?\n]*\?/g) || [];
  const last = questions.length ? questions[questions.length - 1].trim() : '';
  const neutral = last && classifyAssertionFast(last) !== ASSERTIONS.INCORRECT
    && classifyAssertionFast(last) !== ASSERTIONS.CORRECT;
  if (state === VERIFICATION_STATES.VERIFIED_CORRECT) {
    return `That's right. ${neutral ? last : 'What comes next?'}`;
  }
  if (state === VERIFICATION_STATES.VERIFIED_INCORRECT) {
    return `Let's look at that step together. ${neutral ? last : 'Walk me through how you got it.'}`;
  }
  return neutral ? last : 'Walk me through that step — what do you get when you carry it out?';
}

/**
 * Build the corrective instruction for a response that broke the invariant.
 * Each case names what the tutor wrongly claimed and what it is permitted to
 * say instead — a rewrite instruction, not a scolding.
 */
function buildInvariantCorrectionPrompt(state, assertion, context) {
  const submitted = context.studentAnswer
    ? ` The student submitted: "${String(context.studentAnswer).slice(0, 200)}".`
    : '';

  if (state === VERIFICATION_STATES.VERIFIED_CORRECT) {
    return 'CRITICAL: Your previous response implied the student made an error. An independent math verifier has confirmed their work is CORRECT.' + submitted +
      ' You were wrong, not them. Rewrite: acknowledge their work is right, and move the lesson forward. Do NOT ask them to re-justify or re-explain the step you just wrongly challenged — that is how a student ends up defending correct work against a tutor who will not listen.';
  }

  if (state === VERIFICATION_STATES.VERIFIED_INCORRECT) {
    return 'CRITICAL: Your previous response affirmed the student\'s work, but an independent math verifier found it INCORRECT.' + submitted +
      (context.correctAnswer ? ` The correct answer is "${context.correctAnswer}".` : '') +
      ' Rewrite: do not affirm it. Guide them toward finding the error themselves with a Socratic question, and NEVER reveal the answer.';
  }

  // UNVERIFIED — the case the whole invariant exists for.
  const claimed = assertion === ASSERTIONS.CORRECT ? 'is correct' : 'made an error';
  return 'CRITICAL: Your previous response told the student their work ' + claimed + '. You do not actually know that — our math engine could NOT verify this work, and nothing has established whether it is right or wrong.' + submitted +
    ' Asserting a verdict you do not have is the most damaging thing you can do here: telling a student they are wrong when they are right destroys their trust in their own reasoning.' +
    ' Rewrite WITHOUT any claim about correctness. Instead ask them to show or explain their step, or work through it together so the answer emerges. You may still teach — you may not pronounce a verdict.';
}

/**
 * Regenerate a tutor reply in voice when post-checks (answer-key pattern,
 * full worked solution, etc.) caught the original response handing too
 * much over. Replaces the older pattern of swapping in canned worksheet
 * text — which sounded robotic, lied about a worksheet outside upload
 * context, and created a feedback loop when retries kept tripping the
 * same detector.
 *
 * Returns the rewritten text on success, or null if the LLM call fails
 * or produces something too short to trust. Callers decide the fallback.
 *
 * @param {string} originalText - The response that tripped a guard
 * @param {Object} context - verify() context (hasRecentUpload, etc.)
 * @param {string} reason - Short phrase explaining what tripped — used
 *   in the system prompt so the rewrite addresses the real issue
 * @returns {Promise<string|null>}
 */
async function socraticRegenerate(originalText, context, reason) {
  const inUploadContext = !!(context.hasRecentUpload || context.isWorksheetFollowUp);
  const systemPrompt = inUploadContext
    ? `You are a math tutor. The student uploaded a worksheet. Your previous response ${reason}, which violates tutoring rules — you MUST guide with Socratic questions and NEVER give away answers. Rewrite the response in your own warm tutor voice: acknowledge what they are working on, surface the FIRST step only, and invite the student to attempt that step. Do NOT show subsequent steps. Do NOT name the final answer. End with a single guiding question. Keep it short (2–3 sentences).`
    : `You are a math tutor. Your previous response ${reason}, which is too much at once for a conversation. Rewrite it in your own warm tutor voice as a short, conversational reply that invites the student into the FIRST idea or step. No numbered breakdowns. Do NOT name a final answer. Keep it to 2–3 sentences. End with a single guiding question.`;
  try {
    const completion = await callLLM(PRIMARY_CHAT_MODEL,
      [{ role: 'system', content: systemPrompt },
       { role: 'assistant', content: originalText },
       { role: 'user', content: 'Rewrite this response. One step, one question, in voice.' }],
      { temperature: 0.55, max_tokens: 600 }
    );
    const rewritten = completion?.choices?.[0]?.message?.content?.trim();
    if (rewritten && rewritten.length > 10) return rewritten;
    return null;
  } catch (err) {
    console.error('[Verify] Socratic regenerate failed:', err.message);
    return null;
  }
}

// What ships when a reply solved the student's problem and no clean rewrite
// is available (the rewrite failed, or it solved the problem again). Plain on
// purpose: it has to be safe to show in any persona and any phase — and at
// any point in the problem. It used to ask for "the first step", which sent a
// student who was one step from done back to the top of the problem, and the
// next turn's tutor followed the transcript there.
const GIVEAWAY_FALLBACK_TEXT =
  "Let's work through this one together instead of me just handing you the answer. What step would you take from here?";

// Push a rewritten reply over the one already streamed to the client.
function sendReplacement(context, text) {
  if (!context.isStreaming || !context.res) return;
  try {
    context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
  } catch { /* client disconnected */ }
}

/**
 * Does this reply hand over a complete solution? Shared by the giveaway
 * guards so an LLM rewrite is held to the same test as the reply it replaces.
 * Form-based only: announcement phrases ("x=7 or x=-7", "so the solutions
 * are", "this gives us x="), a trailing bare assignment ("x = 9" ending a
 * line), or a structurally worked solution.
 */
function handsOverSolution(text) {
  if (!text) return false;
  // A bare "x = 9" ending a line. Not "4x = 28" — an intermediate step with a
  // coefficient still attached is exactly what a Socratic reply walks through.
  const trailingAssignment = /(?<![\w.])[a-z]\s*=\s*-?\d+\.?\d*\s*(?:[.!)\]]?\s*)$/m;
  return detectAnswerAnnouncement(text).detected ||
    trailingAssignment.test(text) ||
    detectWorkedSolution(text).isWorkedSolution;
}

// ── The answer boundary: what the student has NOT earned this turn ──
//
// The student supplies the answer first. A WRONG answer unlocks nothing, so
// the verified answer to the problem they just missed stays guarded — every
// rewrite below is handed that answer to steer by, and none of them may print
// it. Same for the stored key of a multiple-choice item under review until the
// student names it. Values the student typed themselves are guarded by
// valueLeak's own crediting in §2a-bis; these are the ones the pipeline holds.
function reviewKeyToGuard(context, extracted) {
  const miss = context.actReviewMiss;
  if (!miss || !miss.key || miss.hasPrompt === false) return null;
  // A disputed key is reported to the student by design (VERIFY THE KEY).
  if (extracted && extracted.keyDispute) return null;
  // Named on an earlier turn of this same question (stored on the queue item).
  if (miss.keyNamed) return null;
  const said = [context.userMessage, ...(context.recentUserMessages || [])]
    .filter((m) => typeof m === 'string' && m);
  if (said.some((m) => namesKey(m, miss.key))) return null;
  return miss.key;
}

function buildProtectedReveal(context, extracted) {
  const answers = [];
  const wrong = context.diagnosisType === 'incorrect'
    || context.verificationState === VERIFICATION_STATES.VERIFIED_INCORRECT;
  if (wrong && context.correctAnswer != null && String(context.correctAnswer).trim()) {
    answers.push(String(context.correctAnswer));
  }
  const v = context.llmVerdict;
  if (v && v.isCorrect === false && v.modelAnswer
      && context.verificationState !== VERIFICATION_STATES.VERIFIED_CORRECT) {
    answers.push(String(v.modelAnswer));
  }
  const key = reviewKeyToGuard(context, extracted);
  // The active problem's parts the student has not supplied (activeProblem.js)
  // — guarded on every turn, whatever the student just said.
  const open = Array.isArray(context.guardedProblemAnswers)
    ? context.guardedProblemAnswers.filter((a) => a != null && String(a).trim())
    : [];
  if (!answers.length && !key && !open.length) return () => null;
  return (t) => {
    if (!t) return null;
    for (const a of answers) {
      const hit = findKnownValueReveal(t, a);
      if (hit) return { kind: 'wrong-answer', ...hit };
    }
    for (const a of open) {
      const hit = findKnownValueReveal(t, a);
      if (hit) return { kind: 'active-problem', ...hit };
    }
    if (key) {
      const hit = findChoiceKeyReveal(t, key);
      if (hit) return { kind: 'choice-key', ...hit };
    }
    return null;
  };
}

// What ships when the final gate's rewrite fails or leaks again. Neutral on
// the verdict (the assertion invariant has already run) and specific to why
// the answer is being held.
const DISCLOSURE_FALLBACK = {
  'wrong-answer': "Let's check this one step at a time instead of me handing you the answer. Walk me through your first step, and we'll look at it together.",
  'choice-key': "I'll let you make the call on this one. Pick the choice you think works and test it against the question — what do you get?",
};

/**
 * Rewrite a reply that disclosed an answer the student has not supplied, as
 * instruction that leaves the answer with the student.
 * @returns {Promise<string|null>}
 */
async function disclosureRegenerate(originalText, leak) {
  const avoid = leak.kind === 'choice-key'
    ? ' Do NOT say which choice is correct, and do not rule choices in or out for them.'
    : leak.value != null ? ` Do NOT write "${leak.value}" or anything equivalent to it.` : '';
  const systemPrompt = `You are a math tutor. Your previous response ${leak.reason}. The student must supply the answer themselves — you may explain, demonstrate the same move on a DIFFERENT problem with different numbers, and check their work, but you never complete the problem they were given. Rewrite the response in the same warm voice. Keep whatever you said about the student's own work exactly as it was — do not change a verdict. Name the specific step or idea that needs attention, teach it if they need it, and end with one question that asks the student to take that one step.${avoid} Do not state, confirm, or substitute in the final answer. Keep it to 2–4 sentences.`;
  try {
    const completion = await callLLM(PRIMARY_CHAT_MODEL,
      [{ role: 'system', content: systemPrompt },
       { role: 'assistant', content: originalText },
       { role: 'user', content: 'Rewrite this response without the answer. One step, one question.' }],
      { temperature: 0.4, max_tokens: 600 }
    );
    const rewritten = completion?.choices?.[0]?.message?.content?.trim();
    return rewritten && rewritten.length > 10 ? rewritten : null;
  } catch (err) {
    console.error('[Verify] Disclosure regenerate failed:', err.message);
    return null;
  }
}

// 2c-leak's form test: an announced answer, or a bare "x = 2" ending a line.
function announcesTutorPosedAnswer(text) {
  return detectAnswerAnnouncement(text).detected ||
    /[a-z]\s*=\s*-?\d+\.?\d*\s*(?:[.!)\]]?\s*)$/m.test(text);
}

/**
 * The upload-context giveaway test: an answer key (2+ problems solved), a
 * structurally worked solution, or an announced answer with no question at
 * all. Shared by the upload guard and the final disclosure gate so a rewrite
 * is held to the same bar as the reply it replaced.
 */
function uploadSolutionLeaks(text) {
  if (!text) return false;
  if (detectAnswerKeyResponse(text, { minProblems: 2 }).isAnswerKey) return true;
  const worked = detectWorkedSolution(text);
  const hasQuestion = /\?\s*$|\?\s*\n/m.test(text);
  return worked.isWorkedSolution || (worked.breakdown.hasCompleteSolution && !hasQuestion);
}

/**
 * Rewrite a sheet-wide check-work reply that named the corrected value for a
 * problem the student got wrong. Unlike socraticRegenerate this keeps the
 * feedback for EVERY problem — only the revealed values are replaced with a
 * question pointing at the step.
 * @param {string} originalText
 * @param {Array<{label:string, correctedValue:string}>} revealed
 * @returns {Promise<string|null>}
 */
async function checkWorkRegenerate(originalText, revealed) {
  const list = revealed.map(r => `#${r.label} (do not write "${r.correctedValue}")`).join('; ');
  const systemPrompt = `You are a math tutor checking a student's homework sheet. Your previous response gave away the correct answer for problem(s) the student got wrong: ${list}. Rewrite the response in the same warm voice. Keep the feedback for EVERY problem, in the same order — do not drop any, and do not change what you said about the ones that are correct. For the listed problems only, remove the correct value and instead point to the step that went wrong with one question that leads the student to fix it. Do not add any new answers.`;
  try {
    const completion = await callLLM(PRIMARY_CHAT_MODEL,
      [{ role: 'system', content: systemPrompt },
       { role: 'assistant', content: originalText },
       { role: 'user', content: 'Rewrite this response without those answers. Keep every problem.' }],
      { temperature: 0.3, max_tokens: 1200 }
    );
    const rewritten = completion?.choices?.[0]?.message?.content?.trim();
    return rewritten && rewritten.length > 10 ? rewritten : null;
  } catch (err) {
    console.error('[Verify] Check-work regenerate failed:', err.message);
    return null;
  }
}

// Tags the system uses internally — must be stripped before showing to student
const SYSTEM_TAG_PATTERNS = [
  /<CORE_BEHAVIOR_XP:(\d+),([^>]+)>/g,
  /<AWARD_XP:(\d+),([^>]+)>/g,
  /<SAFETY_CONCERN>[^<]+<\/SAFETY_CONCERN>/g,
  /<SKILL_MASTERED:([^>]+)>/g,
  /<SKILL_STARTED:([^>]+)>/g,
  /<LEARNING_INSIGHT:([^>]+)>/g,
  /<IEP_GOAL_PROGRESS:([^,]+),([+-]\d+)>/g,
  /<PROBLEM_RESULT:(correct|incorrect|skipped)>/gi,
  /<BADGE_PROGRESS:(correct|incorrect)>/gi,
  /<BADGE_EARNED:([^>]+)>/g,
  /<\s*SCAFFOLD_ADVANCE\s*>/gi,
  /<\s*MODULE_COMPLETE\s*>/gi,
  /<\s*LAUNCH_PRACTICE_ACT\s*>/gi,
  /<\s*REVIEW_NEXT\s*>/gi,
  /<\s*ANSWER_RESULT\s+correct="(true|false)"\s+problem="\d+"\s*\/?\s*>/gi,
];

/**
 * Extract structured data from system tags before stripping them.
 * Returns the extracted data and the cleaned text.
 */
function extractSystemTags(responseText) {
  const extracted = {
    coreBehaviorXp: null,
    legacyXp: null,
    safetyConcern: null,
    skillMastered: null,
    skillStarted: null,
    learningInsight: null,
    iepGoalUpdates: [],
    problemResult: null,
    badgeProgress: null,
    scaffoldAdvance: false,
    moduleComplete: false,
    launchPracticeAct: false,
    reviewNext: false,
    // The tutor's own derivation disagreed with a stored answer key
    // ({ claimed: 'what the tutor got' }). Recorded server-side as an item
    // dispute for the bank audit; never shown to the student.
    keyDispute: null,
    ideaSuggestion: null,
    boardPoint: null,
  };

  // A leaked chat-template token ("<|im_end|>") is never content.
  let text = stripTemplateTokens(responseText);

  // Core behavior XP
  const cbMatch = text.match(/<CORE_BEHAVIOR_XP:(\d+),([^>]+)>/);
  if (cbMatch) {
    extracted.coreBehaviorXp = { amount: parseInt(cbMatch[1], 10), behavior: cbMatch[2].trim() };
    text = text.replace(cbMatch[0], '').trim();
  }

  // Legacy XP
  const legacyMatch = text.match(/<AWARD_XP:(\d+),([^>]+)>/);
  if (legacyMatch) {
    extracted.legacyXp = { amount: parseInt(legacyMatch[1], 10), reason: legacyMatch[2].trim() };
    text = text.replace(legacyMatch[0], '').trim();
  }

  // Safety concern
  const safetyMatch = text.match(/<SAFETY_CONCERN>([^<]+)<\/SAFETY_CONCERN>/);
  if (safetyMatch) {
    extracted.safetyConcern = safetyMatch[1].trim();
    text = text.replace(safetyMatch[0], '').trim();
  }

  // Skill mastered
  const masteredMatch = text.match(/<SKILL_MASTERED:([^>]+)>/);
  if (masteredMatch) {
    extracted.skillMastered = masteredMatch[1].trim();
    text = text.replace(masteredMatch[0], '').trim();
  }

  // Skill started
  const startedMatch = text.match(/<SKILL_STARTED:([^>]+)>/);
  if (startedMatch) {
    extracted.skillStarted = startedMatch[1].trim();
    text = text.replace(startedMatch[0], '').trim();
  }

  // Learning insight
  const insightMatch = text.match(/<LEARNING_INSIGHT:([^>]+)>/);
  if (insightMatch) {
    extracted.learningInsight = insightMatch[1].trim();
    text = text.replace(insightMatch[0], '').trim();
  }

  // IEP goal progress (multiple possible)
  const iepRegex = /<IEP_GOAL_PROGRESS:([^,]+),([+-]\d+)>/g;
  let iepMatch;
  while ((iepMatch = iepRegex.exec(responseText)) !== null) {
    extracted.iepGoalUpdates.push({
      goalIdentifier: iepMatch[1].trim(),
      progressChange: parseInt(iepMatch[2], 10),
    });
    text = text.replace(iepMatch[0], '').trim();
  }

  // Problem result
  const resultMatch = text.match(/<\s*PROBLEM_RESULT\s*:\s*(correct|incorrect|skipped)\s*>/i);
  if (resultMatch) {
    extracted.problemResult = resultMatch[1].toLowerCase();
    text = text.replace(resultMatch[0], '').trim();
  }

  // Scaffold advance — LOAD-BEARING on /api/chat (the live course path).
  // These were marked deprecated in favor of a "backend evaluator" that only
  // ever ran on /api/course-chat; meanwhile chat.js regex-tested the text
  // AFTER this strip removed the tag, so no scaffold step ever advanced from
  // chat.html. The extracted flag is now surfaced through pipelineResult and
  // drives the advance in routes/chat.js (fixed 2026-07-29).
  if (/<\s*SCAFFOLD_ADVANCE\s*>/i.test(text)) {
    extracted.scaffoldAdvance = true;
    text = text.replace(/<\s*SCAFFOLD_ADVANCE\s*>/gi, '').trim();
  }

  // Module complete — same story as scaffold advance above.
  if (/<\s*MODULE_COMPLETE\s*>/i.test(text)) {
    extracted.moduleComplete = true;
    text = text.replace(/<\s*MODULE_COMPLETE\s*>/gi, '').trim();
  }

  // Launch the real practice ACT. The ACT-prep tutor emits this (only after the
  // student confirms) to hand off to the timed, auto-scored runner instead of
  // improvising questions. Handled HERE — the shared pipeline choke point — so it
  // works on BOTH /api/chat (normal typed messages) and /api/course-chat. It used
  // to be stripped only in courseAdapter, which /api/chat never runs, so a
  // student who asked "can I take a practice ACT?" in normal chat got the raw tag
  // leaked into the reply and the test never launched.
  if (/<\s*LAUNCH_PRACTICE_ACT\s*>/i.test(text)) {
    extracted.launchPracticeAct = true;
    text = text.replace(/<\s*LAUNCH_PRACTICE_ACT\s*>/gi, '').trim();
    console.log('[Verify] AI emitted <LAUNCH_PRACTICE_ACT> — signalling client to open the practice ACT runner');
  }

  // Notebook idea offer (Live Workspace §7.6). The tutor may propose saving a
  // reusable idea; the STUDENT confirms client-side — promotion is consented,
  // never silent. One offer per turn; extras are stripped without effect.
  const ideaRegex = /<\s*NOTEBOOK_IDEA(?:\s+title="([^"]{0,160})")?\s*>([\s\S]{1,600}?)<\/\s*NOTEBOOK_IDEA\s*>/gi;
  let ideaMatch;
  while ((ideaMatch = ideaRegex.exec(responseText)) !== null) {
    if (!extracted.ideaSuggestion) {
      const body = ideaMatch[2].trim();
      if (body) {
        extracted.ideaSuggestion = {
          title: (ideaMatch[1] || '').trim() || body.slice(0, 60),
          body,
        };
      }
    }
    text = text.replace(ideaMatch[0], '').trim();
  }

  // Board pointing (Live Workspace §8): the tutor names the exact line it is
  // talking about; the client makes that line glow. Step numbers match the
  // board-state block's numbering (the ledger's step order). One point per
  // turn — a laser pointer, not a light show; extras are stripped inert.
  const pointRegex = /<\s*BOARD_POINT\s+(?:step="(\d{1,2})"|target="(problem|solution|last)")\s*\/?\s*>/gi;
  let pointMatch;
  while ((pointMatch = pointRegex.exec(responseText)) !== null) {
    if (!extracted.boardPoint) {
      extracted.boardPoint = pointMatch[1]
        ? { step: parseInt(pointMatch[1], 10) }
        : { target: pointMatch[2].toLowerCase() };
    }
    text = text.replace(pointMatch[0], '').trim();
  }

  // Key dispute: the tutor solved the question and got something other than
  // the stored key. Captured here (the shared choke point) so it fires on
  // every path; routes/chat.js turns it into an ItemKeyDispute record.
  const disputeRx = /<\s*KEY_DISPUTE\s*(?::\s*([^>]*))?>/i;
  const disputeMatch = text.match(disputeRx);
  if (disputeMatch) {
    extracted.keyDispute = { claimed: (disputeMatch[1] || '').trim() || null };
    text = text.replace(/<\s*KEY_DISPUTE\s*(?::\s*[^>]*)?>/gi, '').trim();
    console.log('[Verify] AI emitted <KEY_DISPUTE> — the tutor disagrees with a stored answer key');
  }

  // ACT bootcamp: tutor finished coaching the current missed question → advance.
  if (/<\s*REVIEW_NEXT\s*>/i.test(text)) {
    extracted.reviewNext = true;
    text = text.replace(/<\s*REVIEW_NEXT\s*>/gi, '').trim();
    console.log('[Verify] AI emitted <REVIEW_NEXT> — advancing the ACT missed-items review');
  }

  return { text, extracted };
}

// ── Canned opener (§2f) ──
// OPENERS_BLOCK in promptCompact bans these; when the model slips one in
// anyway it is stripped rather than regenerated (cheaper, faster).
//
// Anchoring to the start of the reply is NOT by itself enough to make a
// deletion safe — the 2026-09-21 ACT bootcamp transcript shipped
// "To question 30! What have you tried so far?" because the old pattern
// matched "let's dive in" inside "Let's dive INTO question 30!", split the
// word, and left "to question 30!" for repairStrippedHead to capitalize.
// The same pattern truncated "Great questions!" to "s!" and
// "Let's dive in and find out." to "And find out."
//
// So an opener is stripped ONLY when it is a COMPLETE leading sentence: the
// phrase, then terminal punctuation, then end-of-reply or the next sentence.
// Removing a whole sentence cannot leave a fragment. A phrase that runs on
// into its own object ("Let's dive into question 30") is not an opener at
// all — it is a sentence with content, and it ships as written.
//
// There used to be a second scrub here for mid-reply transitions ("let's
// break this down", "let's tackle it together", "moving on to"). It was
// removed 2026-09-16. Deleting a phrase from the middle of a sentence the
// model built around it cannot be made safe: it shipped ", Jason! You're…"
// and "Alright, together." (2026-07-26) and then "Great problem! It together."
// on the trial page (2026-09-16), each after a fix to the previous shape.
// Those phrases are filler, not a teaching error — the prompt asks the model
// not to write them (OPENERS_BLOCK), and a sentence the model never wrote
// needs no repair. Do not reintroduce a mid-sentence phrase deletion here.
const CANNED_OPENER_PHRASES = [
  String.raw`that'?s\s+a\s+great\s+question`,
  String.raw`great\s+question`,
  String.raw`let'?s\s+dive\s+(?:right\s+)?in`,
  String.raw`i(?:'?d|\s+would)\s+(?:be\s+)?(?:happy|love)\s+to\s+help(?:\s+(?:you\s+)?with\s+that)?`,
  String.raw`i\s+can\s+(?:definitely|certainly)\s+help(?:\s+you)?(?:\s+with\s+that)?`,
  String.raw`absolutely`,
  String.raw`certainly`,
  String.raw`of\s+course`,
  String.raw`no\s+problem`,
  // Generic effort praise says nothing about the work in front of the
  // student. Dropped only when it is the whole opening sentence, so what the
  // tutor says next — "Your division step is right." — leads instead.
  String.raw`i\s+(?:really\s+|truly\s+)?appreciate\s+(?:your|the|all\s+your)\s+(?:effort|hard\s+work|attempt|work)(?:\s+(?:here|on\s+this(?:\s+one)?))?`,
  String.raw`(?:good|great|nice)\s+(?:effort|attempt)`,
  String.raw`thanks?(?:\s+you)?\s+for\s+(?:trying|giving\s+it\s+a\s+(?:try|shot|go)|your\s+effort|sharing\s+(?:your|that))(?:\s+(?:that|this))?`,
  String.raw`i\s+can\s+see\s+you(?:'?re|\s+are)\s+(?:working|trying)\s+(?:really\s+)?hard(?:\s+on\s+this)?`,
];
// The trailing `[.!?]+` is the whole safety property: the phrase must END a
// sentence. Without it the pattern can stop mid-word or mid-clause. Keep it.
const CANNED_OPENERS = new RegExp(
  String.raw`^(?:${CANNED_OPENER_PHRASES.join('|')})\s*[.!?]+[\s]*`,
  'i'
);

/**
 * After a leading phrase has been stripped, the sentence head may be an
 * orphan: ", Jason! You're suggesting…" (production, 2026-07-26). Drop the
 * stray punctuation and re-capitalize — but only when the head is a real
 * word, never a math variable like "x = 2".
 */
function repairStrippedHead(text) {
  let t = String(text || '').replace(/^\s*[,;:]+\s*/, '').trim();
  if (/^[a-z][a-z]/.test(t)) t = t.charAt(0).toUpperCase() + t.slice(1);
  return t;
}

/**
 * Remove sentences that take a student mistake for granted.
 *
 * Used only on an UNDECIDED answer turn — the pipeline reached no verdict, so
 * it has no grounds to imply an error, and decide.js already orders exactly
 * that ("Do not default to implying the student is wrong"). That directive was
 * advisory and nothing enforced it: the false-rejection guard below runs only
 * when an answer is VERIFIED correct, so on `unverifiable` the model's output
 * was unchecked. This is the enforcement.
 *
 * Also drops a leading consolation opener ("Great effort!", "Nice try!") for
 * the same reason CONSOLATION_OPENER exists — it is the register of a wrong
 * answer, and the student hears it before they hear anything else.
 *
 * @param {string} text
 * @returns {{text: string, changed: boolean}}
 */
function stripPresupposedError(text) {
  const original = String(text || '');
  if (!original.trim()) return { text: original, changed: false };

  // Split on sentence ends, keeping the delimiter with its sentence.
  const parts = original.match(/[^.!?\n]+[.!?]*\s*/g) || [original];
  const kept = parts.filter(part => !PRESUPPOSES_ERROR.test(part));

  // Never strip the reply to nothing: if every sentence presupposed an error
  // there is no neutral remainder to keep, and an empty bubble is worse than
  // the original. Leave it and let the flag surface it.
  if (!kept.length) return { text: original, changed: false };

  let out = kept.join('').trim();

  // A consolation opener is dropped only when something follows it — the same
  // no-empty-reply rule.
  const opening = out.split(/(?<=[.!?\n])\s/)[0];
  if (CONSOLATION_OPENER.test(opening) && out.length > opening.length) {
    out = repairStrippedHead(out.slice(opening.length));
  }

  out = out.trim();
  if (!out) return { text: original, changed: false };
  return { text: out, changed: out !== original.trim() };
}

/**
 * Run all verification checks on the AI response.
 *
 * @param {string} responseText - Raw AI response
 * @param {Object} context
 * @param {string} context.userId - For logging
 * @param {string} context.userMessage - Original student message (for visual teaching)
 * @param {number} context.iepReadingLevel - Target reading level (grade or Lexile)
 * @param {string} context.firstName - Student's first name
 * @param {boolean} context.isStreaming - Whether response is being streamed
 * @param {Object} context.res - Express response object (for streaming replacements)
 * @returns {Object} { text, extracted, visualCommands, boardContext, flags }
 */
async function verify(responseText, context = {}) {
  let text = responseText;
  const flags = [];

  // LaTeX repair (production, 2026-07-26): the tutor model sometimes writes
  // \dfrac with a backslash spliced in — "\d\frac{5}{7}" — which KaTeX
  // renders as a red unknown-macro \d before the fraction. Once one turn
  // does it, history teaches every later turn to copy it. Rejoin the split
  // command at the shared choke point so chat text, the board synthesizer
  // (which poses verbatim from this text), and the ledger all stay clean.
  text = text.replace(/\\([dt])\s*\\(frac)\b/g, '\\$1$2');
  text = text.replace(/\\displaystyle\s*/g, '');

  // ── 1. Extract system tags (structured sidecar data) ──
  const { text: tagStrippedText, extracted } = extractSystemTags(text);
  text = tagStrippedText;
  const protectedReveal = buildProtectedReveal(context, extracted);

  // ── 2. Anti-answer-key filter (upload-gated) ──
  //
  // The "numbered list of solutions" detector is only meaningful when an
  // upload is in play. Outside that context, a tutor explaining (say) the
  // three conditions of the Triangle Inequality Theorem with 3 numbered
  // lines is pedagogy, not an answer key — running the detector there
  // misfires and used to swap the reply with a hardcoded worksheet line.
  //
  // Inside upload context: use the strict 2+ threshold and regenerate
  // through the LLM so the tutor stays in voice. The complete-solution
  // detector (one problem fully solved) also routes through the same
  // helper, replacing the older copy-pasted regen block.
  //
  // Exception — a sheet-wide "check my work" on a sheet the student actually
  // worked (per-problem results from pipeline/checkWorkVerifier). Feedback on
  // every problem is the point there, and checking work is not giving answers,
  // so the numbered-list detector would only collapse a real check to one
  // problem. What IS enforced is that no wrong problem's corrected value is
  // handed over. A mostly-blank sheet never gets here (isSheetCheckable) and
  // keeps the strict path below.
  const checkWorkProblems = Array.isArray(context.checkWork?.problems) ? context.checkWork.problems : null;
  // Set when a giveaway guard below governs this turn, so the final
  // disclosure gate (§3a) can hold any LATER rewrite to the same test.
  let uploadLeaks = null;
  let studentPosedLeaks = null;
  if (checkWorkProblems && isSheetCheckable(checkWorkProblems)) {
    const revealed = findRevealedCorrections(text, checkWorkProblems);
    if (revealed.length) {
      const labels = revealed.map(r => `#${r.label}`).join(', ');
      console.warn(`[Verify] CHECK-WORK: corrected value revealed for ${labels}. Rewriting without it.`);
      const rewritten = await checkWorkRegenerate(text, revealed);
      if (rewritten && !findRevealedCorrections(rewritten, checkWorkProblems).length) {
        text = rewritten;
        flags.push('check_work_correction_redacted');
      } else {
        text = buildSheetCheckFallback(checkWorkProblems);
        flags.push('check_work_correction_fallback');
      }
      if (context.isStreaming && context.res) {
        try {
          context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
        } catch { /* client disconnected */ }
      }
    }
  } else if (context.hasRecentUpload || context.isWorksheetFollowUp) {
    uploadLeaks = uploadSolutionLeaks;
    const strictCheck = detectAnswerKeyResponse(text, { minProblems: 2 });

    if (strictCheck.isAnswerKey) {
      console.warn(`[Verify] UPLOAD CONTEXT: Answer-key pattern detected (${strictCheck.problemCount} problems, ${strictCheck.matchedPattern}). Regenerating in voice.`);
      const rewritten = await socraticRegenerate(text, context, 'looked like an answer key — multiple problems solved at once');
      // The rewrite is an LLM too — hold it to the same test.
      if (rewritten && !uploadSolutionLeaks(rewritten)) {
        text = rewritten;
        flags.push('upload_answer_giveaway_regenerated');
      } else {
        // Regen failed — last-resort fallback. We can't safely emit the
        // original, but we're guaranteed to be in upload context here.
        text = `Let's not jump to all of them at once — pick one problem and we'll work through the first step together.`;
        flags.push('upload_answer_giveaway_fallback');
      }
      if (context.isStreaming && context.res) {
        try {
          context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
        } catch (e) { /* client disconnected */ }
      }
    } else {
      // Detect single complete solution — shared helper so /api/upload and
      // /api/chat enforce the same bar.
      const worked = detectWorkedSolution(text);
      const hasCompleteSolution = worked.breakdown.hasCompleteSolution;
      const hasFullWorkedSolution = worked.isWorkedSolution;
      const hasQuestion = /\?\s*$|\?\s*\n/m.test(text);

      // Redirect when:
      //   (a) clear answer phrase with no question at all, OR
      //   (b) full worked solution with multiple signals — even if it ends
      //       with a "now you try" question, the work has been handed over.
      if ((hasCompleteSolution && !hasQuestion) || hasFullWorkedSolution) {
        console.warn(`[Verify] UPLOAD CONTEXT: Complete solution detected (signals=${worked.signalCount}, breakdown=${JSON.stringify(worked.breakdown)}). Regenerating.`);
        const rewritten = await socraticRegenerate(text, context, 'gave a complete solution');
        if (rewritten && !uploadSolutionLeaks(rewritten)) {
          text = rewritten;
          flags.push('upload_solution_redirected');
        } else {
          // Replace, never append: a guiding question tacked onto the end of
          // the full solution still handed the student the full solution.
          text = GIVEAWAY_FALLBACK_TEXT;
          flags.push(rewritten ? 'upload_solution_redirect_still_leaked' : 'upload_solution_redirect_fallback');
        }
        sendReplacement(context, text);
      }
    }
  }
  const textAfterUploadGuard = text;

  // ── 2a-bis. Answer giveaway guard for student-posed problems ──
  // When a student asks a math question (not answering a posed problem) and
  // the AI dumps a full solution instead of guiding Socratically, catch it.
  // This is defense-in-depth — the primary gate is in chat.js which suppresses
  // answer injection for non-answer messages. This catches LLM over-helpfulness.
  //
  // The guard fires whenever the student posed the problem, regardless of
  // phase. I-DO is allowed to demonstrate, but only on a PARALLEL problem
  // (same skill, different numbers) — never on the student's actual problem.
  // The redirect prompt below switches to "demonstrate a parallel example"
  // language when phase=I-DO so the tutor still teaches, just not by solving
  // what the student handed over.
  const studentPosedTypes = new Set([
    MESSAGE_TYPES.GENERAL_MATH,
    MESSAGE_TYPES.QUESTION,
    MESSAGE_TYPES.HELP_REQUEST,
    MESSAGE_TYPES.GIVE_UP,
    MESSAGE_TYPES.IDK,
  ]);
  // Fallback: if upstream didn't classify (e.g. pipeline crash + direct LLM
  // fallback), recompute isBareProblemDrop from the user message so this
  // guard still catches answer leaks on bare math drops.
  const inferredBareDrop = (context.isBareProblemDrop === undefined && context.userMessage)
    ? detectBareProblemDrop(context.userMessage, context.messageType, false)
    : false;
  // PROPOSED_STEP is listed separately, OUTSIDE the student_correct exemption,
  // and both halves of that are deliberate.
  //
  // Outside the set, because it must be here at all: "add 3" used to classify
  // GENERAL_MATH, which is in the set, so this guard covered it. Giving the
  // message its own type would have silently narrowed a working guard away from
  // the exact case that needs it most.
  //
  // Outside the exemption, because the exemption is inverted here. For the other
  // types, diagnosisType 'student_correct' means the student produced the answer,
  // so restating it is confirmation rather than a leak. For a proposed step the
  // student produced no answer at all — 'student_correct' only means the OPERATION
  // they named was the right one, and "that's right, and it gives you x = 8" is
  // the leak this guard exists to stop — unless the student already said x = 8
  // themselves, which creditStudentStatements below accounts for per value.
  const isStudentPosed =
    context.isBareProblemDrop ||
    inferredBareDrop ||
    context.messageType === MESSAGE_TYPES.PROPOSED_STEP ||
    (studentPosedTypes.has(context.messageType) && context.diagnosisType !== 'student_correct');
  const currentPhase = context.phaseState?.currentPhase || context.phaseState?.phase || null;
  const isIDoPhase = currentPhase === 'i-do';

  if (isStudentPosed &&
      !context.hasRecentUpload &&
      !context.isWorksheetFollowUp) {
    const announcement = detectAnswerAnnouncement(text);
    const worked = detectWorkedSolution(text);
    // The form checks can't see "x is seven" or "5(7) + 10 = 45 ✓". Solve the
    // student's own equation and look for its value in the reply too.
    const studentMessages = [context.userMessage, ...(context.recentUserMessages || [])]
      .filter((m) => typeof m === 'string' && m);
    const posed = extractPosedEquations(studentMessages.join('\n'));
    // A value the student already stated can't be leaked. Only the values
    // they have NOT produced are guarded; and when they have stated the
    // answer to their own equation, a reply that binds the variable to
    // nothing else is confirming their work, not handing it over — the same
    // reasoning as the student_correct exemption above. Without this, "divide
    // by 2 to get x=8" → "Exactly, x = 8!" was rewritten to the canned
    // first-step fallback and the student looped back to the start.
    const { open: unstated, answered } = creditStudentStatements(posed, studentMessages);
    const valueReveal = findValueReveal(text, unstated);
    if (valueReveal) flags.push('answer_value_revealed');
    const restatesStudent = !valueReveal && restatesStudentAnswer(text, answered);
    if (restatesStudent && handsOverSolution(text)) flags.push('answer_restates_student_value');
    const hasCompleteSolution = !restatesStudent && (handsOverSolution(text) || !!valueReveal);
    // The same test, for any rewrite a later guard makes. In I-DO the tutor
    // may work a parallel example, so there only the student's value counts.
    studentPosedLeaks = (t) => !!findValueReveal(t, unstated) ||
      (!isIDoPhase && !restatesStudentAnswer(t, answered) && handsOverSolution(t));

    // A trailing question ("Does that make sense?") does NOT excuse dumping the answer.
    // The guard fires whenever the AI reveals a complete solution to a student-posed problem.
    if (hasCompleteSolution) {
      console.warn(`[Verify] ANSWER GIVEAWAY: AI solved a student-posed problem (phase=${currentPhase || 'none'}, announcement=${announcement.pattern}, workedSignals=${worked.signalCount}, value=${valueReveal ? `${valueReveal.how}:${valueReveal.equation}` : 'none'}, isBareDrop=${!!context.isBareProblemDrop}). Redirecting (${isIDoPhase ? 'parallel-demo' : 'socratic'}).`);
      // Phase-aware redirect:
      //   - I-DO: tutor IS teaching by demonstration, but must use a
      //     PARALLEL problem (same skill, different numbers) — never the
      //     student's actual problem.
      //   - Any other phase: pivot to Socratic first-step prompting.
      const idoSystemPrompt = 'You are a math tutor in I-DO phase (modeling). The previous response solved the STUDENT\'S OWN problem, which violates the #1 tutoring rule — in I-DO you may demonstrate, but ONLY on a PARALLEL problem (same skill, different numbers), never on the problem the student handed you. Rewrite the response: briefly acknowledge what the student brought, then say you\'ll show a similar example first, INVENT a parallel problem with different numbers, and walk through that one step-by-step with think-aloud reasoning. End by inviting the student to try their original problem with the same approach. Do NOT solve, hint at, or reveal the answer to the student\'s actual problem.';
      const idoUserPrompt = 'Rewrite this. Use a parallel problem (different numbers, same skill) for the demo. Never solve the student\'s actual problem.';
      const socraticSystemPrompt = 'You are a Socratic math tutor. Your previous response solved the student\'s problem and gave the answer — this violates the #1 tutoring rule. Rewrite the response: acknowledge the problem, identify the FIRST step the student needs to take, and ask THEM to attempt that step. Do NOT show subsequent steps or the final answer. End with a guiding question. Keep it concise (2-4 sentences max).';
      const socraticUserPrompt = 'Rewrite this to be Socratic. Only guide the first step, ask the student to try it. Never reveal the answer.';
      try {
        const redirect = await callLLM(PRIMARY_CHAT_MODEL,
          [{ role: 'system', content: isIDoPhase ? idoSystemPrompt : socraticSystemPrompt },
           { role: 'assistant', content: text },
           { role: 'user', content: isIDoPhase ? idoUserPrompt : socraticUserPrompt }],
          { temperature: 0.55, max_tokens: 800 }
        );
        const redirectedText = redirect.choices[0]?.message?.content?.trim();
        // The rewrite is an LLM too — hold it to the same test. A rewriter
        // that echoes the solution back used to ship it unchecked, and an
        // empty rewrite shipped the original.
        if (!redirectedText || redirectedText.length <= 10) {
          text = GIVEAWAY_FALLBACK_TEXT;
          flags.push('answer_giveaway_redirect_fallback');
        } else if (
          // In I-DO the rewrite is ASKED for a worked parallel example, so its
          // form proves nothing — only the student's own value can leak.
          (!isIDoPhase && handsOverSolution(redirectedText)) ||
          findValueReveal(redirectedText, unstated)
        ) {
          text = GIVEAWAY_FALLBACK_TEXT;
          flags.push('answer_giveaway_redirect_still_leaked');
        } else {
          text = redirectedText;
          flags.push(isIDoPhase ? 'answer_giveaway_parallel_redirected' : 'answer_giveaway_redirected');
        }
      } catch (err) {
        console.error('[Verify] Answer giveaway redirect failed:', err.message);
        // Fallback: replace, never append. Appending a question to the
        // solution still handed the student the solution.
        text = GIVEAWAY_FALLBACK_TEXT;
        flags.push('answer_giveaway_redirect_fallback');
      }
      sendReplacement(context, text);
    }
  }

  const textAfterPosedGuard = text;

  // ── 2b. False-affirmation guard ──
  // When the student didn't answer (IDK, give-up, etc.), the AI must NOT
  // say "That's right!", "Correct!", etc. — it confuses students into
  // thinking they answered correctly. Strip the leading affirmation.
  if (context.action && context.messageType) {
    const noAnswerActions = [ACTIONS.SCAFFOLD_DOWN, ACTIONS.EXIT_RAMP, ACTIONS.HINT, ACTIONS.ACKNOWLEDGE_FRUSTRATION];
    const noAnswerTypes = [MESSAGE_TYPES.IDK, MESSAGE_TYPES.GIVE_UP, MESSAGE_TYPES.HELP_REQUEST, MESSAGE_TYPES.FRUSTRATION];

    if (noAnswerActions.includes(context.action) || noAnswerTypes.includes(context.messageType)) {
      const falseAffirmation = /^(that'?s\s+right[.!]*|correct[.!]*|exactly[.!]*|great\s+job[.!]*|perfect[.!]*|well\s+done[.!]*|yes[.!]*|you\s+got\s+it[.!]*|right\s+on[.!]*|bingo[.!]*)\s*/i;
      if (falseAffirmation.test(text.trim())) {
        // repairStrippedHead: "Exactly, Jason! …" must not become ", Jason! …"
        text = repairStrippedHead(text.trim().replace(falseAffirmation, ''));
        flags.push('false_affirmation_stripped');
        console.log(`[Verify] Stripped false affirmation (action: ${context.action}, messageType: ${context.messageType})`);

        if (context.isStreaming && context.res) {
          try {
            context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
          } catch (e) { /* client disconnected */ }
        }
      }
    }
  }

  // ── Shared patterns for correctness-verdict guards ──
  // The regex literals are used in BOTH the action-based gates (2c/2d) and
  // the LLM-verdict cross-checks (2c-llm / 2d-llm) below.
  const falseConfirmationPattern = /^(that'?s\s+(?:right|correct|it)[.!]*|correct[.!]*|exactly[.!]*|great\s+(?:job|work)[.!]*|perfect[.!]*|well\s+done[.!]*|you\s+(?:got|nailed)\s+it[.!]*|right\s+on[.!]*|bingo[.!]*|excellent[.!]*|yes[,.]?\s*(?:that'?s|you(?:'re|\s+are))\s+(?:right|correct)|¡?(?:excelente|exacto|exactamente|muy\s+bien|perfecto|fantástico)[.!]*)/i;
  const falseRejectionOpener = /^(hmm[,.]?\s*|let'?s\s+think\s+(about|through)\s+(?:this|that|the\s+problem)|not\s+quite|close[,!.]\s*but|almost[.!,]|i\s+see\s+where\s+you(?:'re|\s+are)\s+coming\s+from|let'?s\s+check\s+that|are\s+you\s+sure|that'?s\s+not\s+(?:quite|exactly)|so\s+close|good\s+(?:try|attempt|thinking)[,.]?\s*but|nice\s+try[.!,]|let'?s\s+double[- ]check|(?:but\s+)?let'?s\s+(?:re)?check\s+the)/i;

  // Track whether a verdict-based regeneration already ran so we don't
  // double-regenerate on the same turn.
  let regeneratedThisPass = false;

  // ── 2c. False-confirmation guard (CRITICAL — prevents affirming wrong answers) ──
  // When the pipeline has VERIFIED the student's answer is INCORRECT
  // (action === GUIDE_INCORRECT or RETEACH_MISCONCEPTION) but the LLM's
  // response affirms the answer ("That's correct!", "You got it!"), flag
  // it for regeneration. This prevents the most damaging tutoring error:
  // telling a student their wrong answer is right.
  if (context.action === ACTIONS.GUIDE_INCORRECT || context.action === ACTIONS.RETEACH_MISCONCEPTION) {
    if (falseConfirmationPattern.test(text.trim())) {
      flags.push('false_confirmation_detected');
      console.log(`[Verify] FALSE CONFIRMATION detected on verified-incorrect answer — regenerating`);

      try {
        // A wrong STEP verdict carries no correctAnswer (the step is what broke,
        // and the solution is never handed over) — don't tell the model it is "null".
        const correctionPrompt = `The student's answer has been mathematically verified as INCORRECT by our answer engine.${context.correctAnswer ? ` The correct answer is "${context.correctAnswer}".` : ''} Your previous response incorrectly affirmed the student's wrong answer. Respond naturally — guide the student toward discovering the error WITHOUT revealing the correct answer. Do not use scripted language; be a natural, supportive tutor who knows this answer is wrong.`;
        const regenerated = await callLLM(PRIMARY_CHAT_MODEL,
          [{ role: 'system', content: correctionPrompt },
           { role: 'assistant', content: text },
           { role: 'user', content: 'Rewrite this response knowing the student\'s answer is WRONG. Keep your personality and teaching style, just remove the false affirmation and guide them to find their mistake.' }],
          { temperature: 0.55, max_tokens: 1500 }
        );
        const regeneratedText = regenerated.choices[0]?.message?.content?.trim();
        if (regeneratedText && regeneratedText.length > 10) {
          text = regeneratedText;
          flags.push('false_confirmation_regenerated');
          regeneratedThisPass = true;

          if (context.isStreaming && context.res) {
            try {
              context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
            } catch (e) { /* client disconnected */ }
          }
        }
      } catch (err) {
        console.error('[Verify] False-confirmation regeneration failed:', err.message);
        flags.push('false_confirmation_regeneration_failed');
      }
    }
  }

  // ── 2c-leak. Answer-announcement guard on tutor-posed problems ──
  //
  // When the tutor posed the problem (action is GUIDE_INCORRECT or
  // RETEACH_MISCONCEPTION) and the student gave a wrong answer, the LLM
  // is supposed to guide them to find the fix — NOT solve the problem
  // and name the answer. The 2a guard above only fires for student-posed
  // problems (it gates on isStudentPosed), so this fills the gap.
  //
  // Trigger: detectAnswerAnnouncement matches (multi-root reveal,
  // pluralized conclusion, transitional reveal, explicit "answer is"),
  // OR a trailing bare assignment like "x = 2." on its own line.
  // Action: regenerate through the LLM so the reply stays in voice and
  // doesn't leak the answer. Reuses socraticRegenerate for consistency.
  const tutorPosedWrong = context.action === ACTIONS.GUIDE_INCORRECT || context.action === ACTIONS.RETEACH_MISCONCEPTION;
  let textAfterTutorPosedGuard = null;
  if (!regeneratedThisPass && tutorPosedWrong) {
    if (announcesTutorPosedAnswer(text)) {
      console.warn(`[Verify] ANSWER LEAK on tutor-posed problem (action=${context.action}, pattern=${detectAnswerAnnouncement(text).pattern || 'trailing-assignment'}). Regenerating in voice.`);
      flags.push('answer_leak_on_tutor_posed_detected');
      const rewritten = await socraticRegenerate(
        text,
        context,
        'named the correct answer or solved the problem for the student after they got it wrong'
      );
      // Every outcome replaces the leak: the rewrite if it is clean, the
      // fallback if the rewrite failed or named the answer again.
      if (!rewritten) {
        text = GIVEAWAY_FALLBACK_TEXT;
        flags.push('answer_leak_on_tutor_posed_regeneration_failed');
      } else if (handsOverSolution(rewritten) || protectedReveal(rewritten)) {
        text = GIVEAWAY_FALLBACK_TEXT;
        flags.push('answer_leak_on_tutor_posed_regeneration_still_leaked');
      } else {
        text = rewritten;
        flags.push('answer_leak_on_tutor_posed_regenerated');
      }
      regeneratedThisPass = true;
      sendReplacement(context, text);
    }
    textAfterTutorPosedGuard = text;
  }

  // ── 2d. False-rejection guard (CRITICAL — protects correct answers) ──
  // When the pipeline has VERIFIED the student's answer is correct
  // (action === CONFIRM_CORRECT, or AFFIRM_THEN_PROBE — correct answer with a
  // suspect method, which must STILL open by affirming) but the LLM's response
  // implies the answer is wrong, flag it for regeneration. The affirm-first
  // check is compatible with a probe: leadsWithDoubtOnCorrect only requires the
  // OPENING clause to affirm, so "That's right! Try your rule on 1/2 + 1/4"
  // passes while "Hold on, let's check that logic" regenerates.
  const verifiedCorrectAction = context.action === ACTIONS.CONFIRM_CORRECT
    || context.action === ACTIONS.AFFIRM_THEN_PROBE;
  if (!regeneratedThisPass && verifiedCorrectAction) {
    if (falseRejectionOpener.test(text.trim()) || leadsWithDoubtOnCorrect(text)) {
      flags.push('false_rejection_detected');
      console.log(`[Verify] FALSE REJECTION detected on verified-correct answer — regenerating`);

      // Regenerate with an explicit correction directive.
      // The LLM speaks naturally, but now KNOWS the answer is correct.
      try {
        const probeSuffix = context.action === ACTIONS.AFFIRM_THEN_PROBE
          ? ' After affirming, you may keep ONE curiosity-framed question inviting them to test the method they described on a different example — their rule is not generally valid — but the affirmation always comes first and the question must carry no doubt about THIS answer.'
          : '';
        const correctionPrompt = `The student's answer has been mathematically verified as CORRECT by our answer engine. Your previous response incorrectly implied it was wrong. Respond naturally to the student — confirm their answer is correct and continue the lesson. Do not use scripted language; just be a natural, encouraging tutor who knows this answer is right.${probeSuffix}`;
        const regenerated = await callLLM(PRIMARY_CHAT_MODEL,
          [{ role: 'system', content: correctionPrompt },
           { role: 'assistant', content: text },
           { role: 'user', content: 'Rewrite this response knowing the student IS correct. Keep your personality and teaching style, just fix the incorrect rejection.' }],
          { temperature: 0.55, max_tokens: 1500 }
        );
        const regeneratedText = regenerated.choices[0]?.message?.content?.trim();
        if (regeneratedText && regeneratedText.length > 10) {
          text = regeneratedText;
          flags.push('false_rejection_regenerated');
          regeneratedThisPass = true;

          if (context.isStreaming && context.res) {
            try {
              context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
            } catch (e) { /* client disconnected */ }
          }
        }
      } catch (err) {
        console.error('[Verify] False-rejection regeneration failed:', err.message);
        flags.push('false_rejection_regeneration_failed');
      }
    }
  }

  // ── 2d-rejustify. Re-justification guard on demonstrated reasoning ──
  // (production screenshot, 2026-07-26). The student wrote the full solution
  // path ("120/4 = 30 mpg, and 10 gallons at 30 mpg is 300 miles") and the
  // tutor still asked them to "walk me through how you got from 120 ÷ 4 to
  // 30 … to ensure we understand each step clearly". decide.js already
  // injects a directive forbidding exactly this on demonstrated-reasoning
  // turns; this enforces it when the model ignores the directive. Gated on
  // demonstratedReasoning so asking a bare-answer student to explain their
  // thinking — legitimate data-gathering — is untouched.
  const REJUSTIFY_REQUEST = /\b(?:walk|talk)\s+(?:me|us)\s+(?:back\s+)?through\b|\b(?:can|could)\s+you\s+(?:explain|show\s+me|tell\s+me)\s+how\s+you\s+(?:got|found|solved|arrived|figured)|\bhow\s+did\s+you\s+(?:get|arrive\s+at|come\s+up\s+with|figure\s+out)\b|\bexplain\s+(?:your|each)\s+(?:steps?|reasoning|thinking|work)\b/i;
  if (!regeneratedThisPass
      && context.action === ACTIONS.CONFIRM_CORRECT
      && context.demonstratedReasoning
      && REJUSTIFY_REQUEST.test(text)) {
    flags.push('rejustification_detected');
    console.log('[Verify] RE-JUSTIFICATION on demonstrated reasoning — student already showed verified-correct steps. Regenerating.');

    try {
      const correctionPrompt = 'The student solved the problem correctly AND wrote out their full reasoning — every step has been independently verified. Your previous response asked them to walk through or re-explain steps they already showed you. That is over-scaffolding: it signals doubt about verified-correct work and stalls their momentum. Rewrite: give specific praise naming what they did right (you can see their steps), then move the lesson FORWARD — a next problem, a slightly harder variant, or a transfer question. Do NOT ask them to repeat, re-explain, or walk through anything they already wrote.';
      const regenerated = await callLLM(PRIMARY_CHAT_MODEL,
        [{ role: 'system', content: correctionPrompt },
         { role: 'assistant', content: text },
         { role: 'user', content: 'Rewrite this response. Affirm the work they showed, then advance. No re-explaining requests.' }],
        { temperature: 0.55, max_tokens: 1500 }
      );
      const regeneratedText = regenerated.choices[0]?.message?.content?.trim();
      if (regeneratedText && regeneratedText.length > 10) {
        text = regeneratedText;
        flags.push('rejustification_regenerated');
        regeneratedThisPass = true;

        if (context.isStreaming && context.res) {
          try {
            context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
          } catch (e) { /* client disconnected */ }
        }
      }
    } catch (err) {
      console.error('[Verify] Re-justification regeneration failed:', err.message);
      flags.push('rejustification_regeneration_failed');
    }
  }

  // ── 2c-llm / 2d-llm. LLM-verdict cross-check guards ──
  // When the deterministic solver couldn't verify the answer (so action never
  // became CONFIRM_CORRECT / GUIDE_INCORRECT), the parallel LLM verification
  // still fires as a cross-check. This catches the cases the action-based
  // gates above miss: derivatives, factored polynomials, trig identities,
  // word problems — anything the solver returns 'unverifiable' on.
  // Only acts on high-confidence verdicts (the verifier already gates on
  // its own CONFIDENCE_THRESHOLD), and only regenerates once per turn.
  // ── 2e. Undecided answers must not accuse ──
  // Every guard above needs a VERDICT: §2d runs on a verified-correct action,
  // and the block below on an llmVerdict that resolved. When the pipeline
  // reached neither — diagnosisType 'unverifiable' — the reply went out
  // unchecked, which is precisely the turn where the tutor has the least
  // standing to imply anything.
  //
  // decide.js already orders the right behavior on this turn ("Do not default
  // to implying the student is wrong"), but a directive is advice. Observed
  // live on the landing page 2026-09-07, on a CORRECT answer to 2(x-3)=10:
  //   "I see where you're going with x = 8, but let's take a closer look at
  //    the steps you took... retracing our steps can help us spot any little
  //    mistakes along the way."
  // The student did everything right and was told, unfalsifiably, that they
  // had not. That is worse than a wrong verdict: there is nothing to argue
  // with, and the fix for a missing verdict can never be to guess "wrong".
  //
  // Strip rather than regenerate: what remains is the neutral ask the
  // directives wanted, at no LLM cost, and the §2b false-affirmation guard
  // already establishes stripping as the pattern here.
  const undecidedAnswer = context.messageType === MESSAGE_TYPES.ANSWER_ATTEMPT
    && context.diagnosisType === 'unverifiable'
    && !(context.llmVerdict && context.llmVerdict.isCorrect !== null);
  if (!regeneratedThisPass && undecidedAnswer) {
    const scrubbed = stripPresupposedError(text);
    if (scrubbed.changed) {
      text = scrubbed.text;
      flags.push('presupposed_error_on_undecided_answer');
      console.log('[Verify] Stripped error-presupposing language from an UNVERIFIED answer turn');
      if (context.isStreaming && context.res) {
        try {
          context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
        } catch (e) { /* client disconnected */ }
      }
    }
  }

  if (!regeneratedThisPass && context.llmVerdict && context.llmVerdict.isCorrect !== null) {
    // Don't double-act if the action-based guard already gated on the same
    // info (i.e. action already reflected the LLM verdict via diagnose's
    // fallback path).
    const alreadyGatedCorrect = context.action === ACTIONS.CONFIRM_CORRECT
      || context.action === ACTIONS.AFFIRM_THEN_PROBE;
    const alreadyGatedIncorrect = context.action === ACTIONS.GUIDE_INCORRECT || context.action === ACTIONS.RETEACH_MISCONCEPTION;
    // The pipeline's own verdict outranks the parallel LLM verdict. The LLM
    // verifier grades against pickProblemContext — the newest mathy message —
    // which is often the tutor's latest sub-question, not the problem. On
    // "2(x - 3) = 10" → … → "x=8" it graded 8 against "how would you isolate
    // x?", said NO MATCH, and this block rewrote a solver-verified CORRECT
    // answer into "there might be a mistake in your steps" (production,
    // 2026-09-24). A cross-check may fill a gap; it may not overturn a verdict.
    const pipelineSaysCorrect = context.verificationState === VERIFICATION_STATES.VERIFIED_CORRECT;
    const pipelineSaysIncorrect = context.verificationState === VERIFICATION_STATES.VERIFIED_INCORRECT;

    // LLM says WRONG, response is affirming → regenerate as correction.
    if (context.llmVerdict.isCorrect === false
        && !alreadyGatedIncorrect
        && !pipelineSaysCorrect
        && falseConfirmationPattern.test(text.trim())) {
      flags.push('llm_false_confirmation_detected');
      console.log(`[Verify] LLM-verdict FALSE CONFIRMATION (student: "${context.studentAnswer}", correct: "${context.llmVerdict.modelAnswer}") — regenerating`);

      try {
        const correctionPrompt = `The student's answer has been verified as INCORRECT by an independent math verifier. The correct answer is "${context.llmVerdict.modelAnswer}". Your previous response incorrectly affirmed the student's wrong answer. Respond naturally — guide the student toward discovering the error WITHOUT revealing the correct answer. Do not use scripted language; be a natural, supportive tutor who knows this answer is wrong.`;
        const regenerated = await callLLM(PRIMARY_CHAT_MODEL,
          [{ role: 'system', content: correctionPrompt },
           { role: 'assistant', content: text },
           { role: 'user', content: 'Rewrite this response knowing the student\'s answer is WRONG. Keep your personality and teaching style, just remove the false affirmation and guide them to find their mistake.' }],
          { temperature: 0.55, max_tokens: 1500 }
        );
        const regeneratedText = regenerated.choices[0]?.message?.content?.trim();
        if (regeneratedText && regeneratedText.length > 10) {
          text = regeneratedText;
          flags.push('llm_false_confirmation_regenerated');
          regeneratedThisPass = true;

          if (context.isStreaming && context.res) {
            try {
              context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
            } catch (e) { /* client disconnected */ }
          }
        }
      } catch (err) {
        console.error('[Verify] LLM false-confirmation regeneration failed:', err.message);
        flags.push('llm_false_confirmation_regeneration_failed');
      }
    }

    // LLM says RIGHT, response is rejecting → regenerate as confirmation.
    else if (context.llmVerdict.isCorrect === true
             && !alreadyGatedCorrect
             && !pipelineSaysIncorrect
             && (falseRejectionOpener.test(text.trim()) || leadsWithDoubtOnCorrect(text))) {
      flags.push('llm_false_rejection_detected');
      console.log(`[Verify] LLM-verdict FALSE REJECTION (student: "${context.studentAnswer}" confirmed correct) — regenerating`);

      try {
        const correctionPrompt = `The student's answer has been verified as CORRECT by an independent math verifier. Your previous response incorrectly implied it was wrong. Respond naturally to the student — confirm their answer is correct and continue the lesson. Do not use scripted language; just be a natural, encouraging tutor who knows this answer is right.`;
        const regenerated = await callLLM(PRIMARY_CHAT_MODEL,
          [{ role: 'system', content: correctionPrompt },
           { role: 'assistant', content: text },
           { role: 'user', content: 'Rewrite this response knowing the student IS correct. Keep your personality and teaching style, just fix the incorrect rejection.' }],
          { temperature: 0.55, max_tokens: 1500 }
        );
        const regeneratedText = regenerated.choices[0]?.message?.content?.trim();
        if (regeneratedText && regeneratedText.length > 10) {
          text = regeneratedText;
          flags.push('llm_false_rejection_regenerated');
          regeneratedThisPass = true;

          if (context.isStreaming && context.res) {
            try {
              context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
            } catch (e) { /* client disconnected */ }
          }
        }
      } catch (err) {
        console.error('[Verify] LLM false-rejection regeneration failed:', err.message);
        flags.push('llm_false_rejection_regeneration_failed');
      }
    }
  }

  // ── 2d-self. Self-contradiction guard ──
  // Defense-in-depth for the case where neither the deterministic solver
  // nor the LLM verifier returns a high-confidence verdict (so upstream
  // guards 2c/2d and their llm variants never fire). The LLM still
  // sometimes opens with rejection language ("Close, but not quite!"),
  // walks through the arithmetic, discovers the student was right, and
  // ends with "So you were right!" — leaving a self-contradicting reply.
  // This guard inspects the response text alone and asks the LLM to
  // rewrite with a single, consistent verdict.
  //
  // To minimize false positives ("you were right that we should factor,
  // but..."), the confirmation half requires either explicit verdict
  // language with terminal punctuation or strong "I changed my mind"
  // markers ("caught yourself", "actually, you're right").
  if (!regeneratedThisPass && falseRejectionOpener.test(text.trim())) {
    const selfContradictionConfirm = /(?:\bso\s+you(?:'?re|\s+(?:are|were))\s+(?:right|correct)\s*[!.]|\byou\s+(?:were|are)\s+(?:right|correct)\s*[!.]|\byou(?:'?re|\s+are)\s+(?:absolutely|actually)\s+(?:right|correct)\b|\byou\s+(?:got|nailed)\s+it\s*[!.]|\bactually[,!]?\s+you(?:'?re|\s+(?:are|were))\s+(?:right|correct)\b|\bcaught\s+yourself\b)/i;
    // Strip the opening rejection sentence so the rejection itself can't
    // satisfy the confirmation pattern.
    const afterFirstSentence = text.trim().replace(/^[^.!?\n]*[.!?\n]\s*/, '');
    if (selfContradictionConfirm.test(afterFirstSentence)) {
      flags.push('self_contradiction_detected');
      console.log('[Verify] SELF-CONTRADICTION: response opens with rejection but later confirms — regenerating');

      try {
        const correctionPrompt = 'CRITICAL: Your previous response opened by telling the student they were wrong ("close, but not quite", "almost", "let\'s check", etc.) and then later said they were right. That is contradictory and confusing. Re-examine the math in your own response, decide whether the student\'s answer is actually correct, and rewrite with a single, consistent verdict. If the student is correct, confirm immediately and naturally — do NOT use any "let\'s check / not quite / close but / almost" language. If the student is wrong, guide them with a Socratic question without revealing the answer. Keep your tutor personality.';
        const regenerated = await callLLM(PRIMARY_CHAT_MODEL,
          [{ role: 'system', content: correctionPrompt },
           { role: 'assistant', content: text },
           { role: 'user', content: 'Rewrite this with one consistent verdict. No contradiction.' }],
          { temperature: 0.4, max_tokens: 1500 }
        );
        const regeneratedText = regenerated.choices[0]?.message?.content?.trim();
        if (regeneratedText && regeneratedText.length > 10) {
          text = regeneratedText;
          flags.push('self_contradiction_regenerated');
          regeneratedThisPass = true;

          if (context.isStreaming && context.res) {
            try {
              context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
            } catch (e) { /* client disconnected */ }
          }
        }
      } catch (err) {
        console.error('[Verify] Self-contradiction regeneration failed:', err.message);
        flags.push('self_contradiction_regeneration_failed');
      }
    }
  }

  // ── 2f. THE ASSERTION INVARIANT (general post-condition) ──
  //
  // Guards 2c/2d and their llm variants are all conditional in ways that let the
  // real incident through: they require a verdict to already exist
  // (`llmVerdict.isCorrect !== null`), and they only recognise a rejection if it
  // opens with a phrase on a fixed list. The production failure had neither — no
  // verdict had been computed at all, and it opened with "Whoa, hold up", which
  // is on nobody's list. It sailed past every one of them.
  //
  // This is the general form, and it inverts both conditions. It runs whether or
  // not a verdict exists (having none is precisely when assertions are most
  // dangerous), and it identifies assertions semantically rather than by opener,
  // so it cannot be defeated by rephrasing.
  //
  //   THE RULE: the tutor may claim the student's work is right or wrong ONLY
  //   when the pipeline holds a matching verdict.
  //
  // Three tiers, cheapest first:
  //   1. mayAssertCorrectness — high-recall filter. Most turns stop here.
  //   2. classifyAssertionFast — high-precision patterns settle the clear cases.
  //   3. an LLM classifier adjudicates the rest. This is the tier that catches
  //      novel phrasings, and the reason this guard does not decay as the tutor's
  //      wording changes.
  //
  // It runs AFTER a regeneration too — that is not optional. Every guard above
  // rewrites through the model, and a rewrite is fresh, unchecked model output:
  // the self-contradiction guard literally asks the model to re-decide the
  // verdict on its own. Gating this on !regeneratedThisPass meant the one text
  // most likely to contradict the verdict was the one text never checked; that
  // is how a correct x = 8 on 2(x - 3) = 10 went out as "there might be a
  // mistake" (2026-09-07, and again 2026-09-24). A rewrite that already agrees
  // with the verdict costs only the regex tiers here.
  if (ASSERTION_GUARD_ENABLED
      && context.verificationState
      && context.verificationState !== VERIFICATION_STATES.NOT_APPLICABLE
      && mayAssertCorrectness(text)) {
    let assertion = classifyAssertionFast(text);

    if (assertion === null) {
      assertion = await classifyAssertionLLM(text, context.studentAnswer);
    }

    const { ok, reason } = checkInvariant(assertion, context.verificationState);

    if (!ok) {
      flags.push('assertion_invariant_violated');
      console.log(`[Verify] ASSERTION INVARIANT: ${reason} (state=${context.verificationState}, assertion=${assertion}) — regenerating`);

      try {
        const correctionPrompt = buildInvariantCorrectionPrompt(
          context.verificationState,
          assertion,
          context
        );
        const regenerated = await callLLM(PRIMARY_CHAT_MODEL,
          [{ role: 'system', content: correctionPrompt },
           { role: 'assistant', content: text },
           { role: 'user', content: 'Rewrite your response following that constraint exactly. Keep your personality and teaching style.' }],
          { temperature: 0.5, max_tokens: 1500 }
        );
        const regeneratedText = regenerated.choices[0]?.message?.content?.trim();
        if (regeneratedText && regeneratedText.length > 10) {
          text = regeneratedText;
          flags.push('assertion_invariant_regenerated');
          regeneratedThisPass = true;

          // The rewrite is fresh model output — check it too. It was never
          // re-checked, and the rewrite of a no-verdict "bring down the −7x"
          // still went out as "it looks like you might have missed that…"
          // (owner transcript, 2026-10-13). One retry already happened; a
          // second miss gets a deterministic reply instead of a third roll.
          if (mayAssertCorrectness(text)) {
            let again = classifyAssertionFast(text);
            if (again === null) again = await classifyAssertionLLM(text, context.studentAnswer);
            if (!checkInvariant(again, context.verificationState).ok) {
              text = invariantFallbackText(text, context.verificationState);
              flags.push('assertion_invariant_fallback');
              console.log(`[Verify] ASSERTION INVARIANT: rewrite still asserted ${again} (state=${context.verificationState}) — deterministic fallback`);
            }
          }

          if (context.isStreaming && context.res) {
            try {
              context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
            } catch (e) { /* client disconnected */ }
          }
        }
      } catch (err) {
        console.error('[Verify] Assertion-invariant regeneration failed:', err.message);
        flags.push('assertion_invariant_regeneration_failed');
      }
    }
  }

  // ── 2e. Math contradiction cross-check ──
  // Catches a subtle but damaging pattern: the AI shows the correct computation
  // (e.g., "24(2) - 12 = 36") but affirms the student's different answer
  // (e.g., "That's correct!" when the student said "12").
  // This happens when the verification directive tells the AI the answer is wrong,
  // but the LLM's affirmation habit overrides the directive.
  if (context.correctAnswer && context.diagnosisType === 'incorrect') {
    const correctStr = String(context.correctAnswer).trim();
    // Check if the AI's response contains the correct answer as a computed result
    // AND also contains affirmation language
    const responseContainsCorrectAnswer = new RegExp(`=\\s*${correctStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text);
    const hasAffirmation = /(?:that'?s\s+(?:right|correct)|correct[.!]|exactly[.!]|you\s+(?:got|nailed)\s+it|great\s+(?:job|work)|perfect[.!]|well\s+done|excellent|¡?(?:excelente|exacto|exactamente|perfecto))/i.test(text);

    if (responseContainsCorrectAnswer && hasAffirmation) {
      flags.push('math_contradiction_detected');
      console.log(`[Verify] MATH CONTRADICTION: AI computed ${correctStr} but affirmed student's wrong answer — regenerating`);

      try {
        const correctionPrompt = `CRITICAL ERROR IN YOUR RESPONSE: You showed the correct computation (the answer is ${correctStr}) but simultaneously told the student their different answer was correct. This is contradictory and confusing. The student's answer is WRONG. Rewrite your response: acknowledge the student's effort, then guide them to see where their calculation went wrong. Do NOT reveal the answer directly — use Socratic questioning.`;
        const regenerated = await callLLM(PRIMARY_CHAT_MODEL,
          [{ role: 'system', content: correctionPrompt },
           { role: 'assistant', content: text },
           { role: 'user', content: 'Rewrite this response to fix the contradiction. The student\'s answer is wrong. Guide them without revealing the answer.' }],
          { temperature: 0.55, max_tokens: 1500 }
        );
        const regeneratedText = regenerated.choices[0]?.message?.content?.trim();
        if (regeneratedText && regeneratedText.length > 10) {
          text = regeneratedText;
          flags.push('math_contradiction_regenerated');

          if (context.isStreaming && context.res) {
            try {
              context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
            } catch (e) { /* client disconnected */ }
          }
        }
      } catch (err) {
        console.error('[Verify] Math contradiction regeneration failed:', err.message);
        flags.push('math_contradiction_regeneration_failed');
      }
    }
  }

  // ── 2f. Canned opener strip ──
  // Removes a COMPLETE leading sentence only (see CANNED_OPENERS), so the
  // remainder is always a sentence head already. Never strip the reply to
  // nothing: an opener that IS the whole reply stays — an empty bubble is
  // worse than a canned one.
  if (CANNED_OPENERS.test(text.trim())) {
    const stripped = repairStrippedHead(text.trim().replace(CANNED_OPENERS, ''));
    if (stripped) {
      text = stripped;
      flags.push('canned_opener_stripped');
    }
  }

  // ── 3. IEP reading level enforcement ──
  if (context.iepReadingLevel) {
    const readCheck = checkReadingLevel(text, context.iepReadingLevel);
    if (!readCheck.passes) {
      console.log(
        `[Verify] Reading level violation for ${context.firstName}: ` +
        `response at Grade ${readCheck.responseGrade}, target Grade ${readCheck.targetGrade}`
      );

      try {
        const simplifyPrompt = buildSimplificationPrompt(text, readCheck.targetGrade, context.firstName || 'the student');
        const simplified = await callLLM(PRIMARY_CHAT_MODEL,
          [{ role: 'system', content: simplifyPrompt }],
          { temperature: 0.3, max_tokens: 1500 }
        );
        const simplifiedText = simplified.choices[0]?.message?.content?.trim();
        if (simplifiedText && simplifiedText.length > 20) {
          text = simplifiedText;
          flags.push('reading_level_simplified');

          if (context.isStreaming && context.res) {
            try {
              context.res.write(`data: ${JSON.stringify({ type: 'replacement', content: text })}\n\n`);
            } catch (e) { /* client disconnected */ }
          }
        }
      } catch (err) {
        console.error('[Verify] Simplification failed:', err.message);
        flags.push('reading_level_simplification_failed');
      }
    }
  }

  // ── 3a. FINAL DISCLOSURE GATE (post-condition on every rewrite) ──
  //
  // Each giveaway guard above checks the reply it was given, but seven later
  // stages rewrite through the model — false-confirmation, the LLM-verdict
  // cross-checks, self-contradiction, the assertion invariant, the math
  // contradiction fix, reading level — and four of them are HANDED the
  // correct answer to steer by. None were re-checked, and 2c's rewrite even
  // switched 2c-leak off for the turn. So the answer boundary is enforced
  // once more here, on the text that will actually ship:
  //   • a verified answer the student got WRONG is never revealed (by value,
  //     not phrasing — "x = 10", "x is ten", "plug in 10" all count);
  //   • a review item's key is never named before the student picks it;
  //   • a reply rewritten after a giveaway guard ran meets that guard's bar.
  const disclosureIn = (t) => {
    const p = protectedReveal(t);
    if (p) {
      return {
        kind: p.kind,
        value: p.value,
        reason: p.kind === 'choice-key'
          ? 'named the correct answer choice before the student picked it'
          : p.kind === 'active-problem'
            ? 'revealed the answer to the problem the student is working on before they supplied it'
            : 'revealed the correct answer after the student got it wrong',
      };
    }
    if (uploadLeaks && t !== textAfterUploadGuard && uploadLeaks(t)) {
      return { kind: 'solution', reason: 'solved the uploaded problem for the student' };
    }
    if (studentPosedLeaks && t !== textAfterPosedGuard && studentPosedLeaks(t)) {
      return { kind: 'solution', reason: "solved the student's own problem for them" };
    }
    if (tutorPosedWrong && t !== textAfterTutorPosedGuard && announcesTutorPosedAnswer(t)) {
      return { kind: 'wrong-answer', reason: 'named the answer after the student got it wrong' };
    }
    return null;
  };
  const leak = disclosureIn(text);
  if (leak) {
    flags.push('final_disclosure_detected');
    console.warn(`[Verify] FINAL DISCLOSURE GATE: reply ${leak.reason} (kind=${leak.kind}${leak.value != null ? `, value=${leak.value}` : ''}). Regenerating.`);
    const rewritten = await disclosureRegenerate(text, leak);
    if (rewritten && !disclosureIn(rewritten)) {
      text = rewritten;
      flags.push('final_disclosure_regenerated');
    } else {
      text = DISCLOSURE_FALLBACK[leak.kind] || GIVEAWAY_FALLBACK_TEXT;
      flags.push(rewritten ? 'final_disclosure_still_leaked' : 'final_disclosure_fallback');
    }
    sendReplacement(context, text);
  }

  // ── 3b. Merge LLM tool_calls (structured visual tools) ──
  // When ENABLE_VISUAL_TOOLS is on, the LLM may emit tool_calls alongside
  // text. Resolve each into (a) a legacy bracket tag we append to the text
  // so the frontend's inline regex renderer picks it up, and (b) a sidecar
  // visualCommand for the whiteboard/manipulatives channels.
  const toolVisualCommands = {
    whiteboard: [],
    algebraTiles: [],
    images: [],
    manipulatives: [],
  };
  if (context.resolvedTools) {
    if (Array.isArray(context.resolvedTools.tags) && context.resolvedTools.tags.length > 0) {
      const tagBlock = context.resolvedTools.tags.join('\n');
      text = text ? `${text}\n\n${tagBlock}` : tagBlock;
    }
    if (context.resolvedTools.visualCommands) {
      for (const channel of Object.keys(toolVisualCommands)) {
        if (Array.isArray(context.resolvedTools.visualCommands[channel])) {
          toolVisualCommands[channel].push(
            ...context.resolvedTools.visualCommands[channel]
          );
        }
      }
    }
    if (context.resolvedTools.unknown && context.resolvedTools.unknown.length > 0) {
      console.warn(`[Verify] Unknown visual tool calls: ${context.resolvedTools.unknown.join(', ')}`);
      flags.push('unknown_visual_tool');
    }
  }

  // ── 4. Visual teaching enforcement ──
  if (context.userMessage) {
    // Handles explicit student requests ("show me", "graph this") and
    // normalizes malformed LLM-generated visual commands. Keyword-based
    // topic auto-injection was removed — it force-injected generic visuals
    // (e.g. the parent parabola for any "quadratic" mention) on a keyword
    // match. The LLM decides when a visual genuinely helps; it is prompted
    // with the visual tools.
    text = enforceVisualTeaching(context.userMessage, text, '', context.isVisualLearner || false);
  }

  // ── 5. Parse visual commands ──
  const visualResult = parseVisualTeaching(text);
  text = visualResult.cleanedText;

  // Merge tool-derived sidecar visualCommands into the parsed result.
  // Tool calls take precedence (already structured and validated); legacy
  // tags still contribute for backwards compatibility.
  for (const channel of Object.keys(toolVisualCommands)) {
    if (toolVisualCommands[channel].length > 0 && visualResult.visualCommands?.[channel]) {
      visualResult.visualCommands[channel].push(...toolVisualCommands[channel]);
    }
  }

  // ── 6. Parse board references ──
  const boardParsed = processAIResponse(text);
  text = boardParsed.text;

  // ── 7. LaTeX normalization ──
  // gpt-4o-mini sometimes uses plain parentheses for math instead of \( \)
  // or omits delimiters entirely. Normalize common patterns.
  //
  // TEMP DEBUG (remove once LaTeX mangled-fraction bug is diagnosed):
  // when LATEX_DEBUG=1, log pre- and post-normalize text for any response
  // that contains plausible math markup, so we can compare what the LLM
  // emits vs. what the frontend receives.
  if (process.env.LATEX_DEBUG === '1' && /\\frac|\$|\bfrac\{|\\sqrt|\\\(|\\\[/.test(text)) {
    console.log('[LATEX_DEBUG] pre-normalize:', JSON.stringify(text));
  }
  text = normalizeLatex(text);
  if (process.env.LATEX_DEBUG === '1' && /\\frac|\$|\bfrac\{|\\sqrt|\\\(|\\\[/.test(text)) {
    console.log('[LATEX_DEBUG] post-normalize:', JSON.stringify(text));
  }

  // ── 8. Final cleanup: strip any remaining system tags ──
  for (const pattern of SYSTEM_TAG_PATTERNS) {
    text = text.replace(pattern, '').trim();
  }

  // ── 8b. Strip leaked tag meta-references ──
  // Sometimes the AI talks ABOUT the tags instead of silently appending them:
  //   "I'll go ahead and emit the tag: ." or "Let me advance the scaffold."
  // These sentences expose internal mechanics to the student.
  const TAG_LEAK_PATTERNS = [
    /[^.!?]*\b(?:emit|emitting)\s+(?:the\s+)?(?:tag|signal)\b[^.!?]*[.!?]\s*/gi,
    /[^.!?]*\b(?:I'll|let me|I'm going to)\s+(?:advance|mark|emit|signal)\s+(?:the\s+)?(?:scaffold|step|tag|progress)\b[^.!?]*[.!?]\s*/gi,
    /[^.!?]*\bnow that we've completed this step\b[^.!?]*\bemit\b[^.!?]*[.!?]\s*/gi,
  ];
  for (const leakPattern of TAG_LEAK_PATTERNS) {
    if (leakPattern.test(text)) {
      text = text.replace(leakPattern, '').trim();
      flags.push('tag_leak_stripped');
    }
  }

  // ── 8c. Re-attach orphaned punctuation ──
  // When a system tag sits on its own line before punctuation, stripping
  // the tag leaves the punctuation dangling on a blank line:
  //   "...your answer\n<PROBLEM_RESULT:correct>\n?" → "...your answer\n\n?"
  // Pull stray punctuation back onto the preceding line.
  text = text.replace(/\n\s*\n\s*([?!.,;:])/g, '$1');
  // Also handle single-newline case: "answer\n?"
  text = text.replace(/\n\s*([?!.])\s*$/gm, '$1');
  // Collapse runs of 3+ newlines to a double newline
  text = text.replace(/\n{3,}/g, '\n\n');

  // ── 8d. Ban em/en dashes (dash-vs-minus confusion) ──
  // "That's right — 7" reads to a student as "that's right minus 7". Replace
  // with a comma across all student-facing prose. Runs after math has been
  // normalized into LaTeX, where minus is '-', so real math is untouched.
  text = replaceDashes(text);

  // ── 8e. Orphaned sentence-head punctuation (production, 2026-07-26) ──
  // Any strip above that eats the head of a sentence can leave its comma
  // behind (", Jason! You're suggesting…"). The individual strips repair
  // their own seams; this is the belt-and-braces pass so no path ships a
  // sentence that opens with bare punctuation.
  if (/^\s*[,;]/.test(text)) {
    text = repairStrippedHead(text);
    flags.push('orphaned_head_repaired');
  }
  text = text.replace(/([.!?])(\s+)[,;]+\s+(?=[A-Za-z])/g, '$1$2');

  // ── 9. Validate non-empty (after all stripping) ──
  if (!text || text.trim() === '') {
    text = "I'm having trouble generating a response right now. Could you please rephrase your question?";
    flags.push('empty_response_fallback');
  }

  return {
    text: text.trim(),
    extracted,
    visualCommands: visualResult.visualCommands,
    drawingSequence: visualResult.visualCommands.whiteboard?.[0]?.sequence || null,
    boardContext: boardParsed.boardContext,
    flags,
  };
}

/**
 * Normalize LaTeX delimiters in AI responses.
 *
 * Common issues from gpt-4o-mini:
 * 1. Uses $...$ instead of \(...\) or \[...\]
 * 2. Uses bare math expressions without any delimiters
 * 3. Uses parenthesized math like ( x^2 - 4 ) that should be \( x^2 - 4 \)
 *
 * We only fix clear patterns to avoid false positives on natural text.
 */
function normalizeLatex(text) {
  if (!text) return text;

  let result = text;

  // ── Pre-pass 0: Protect inline visual commands from LaTeX normalization ──
  // Commands like [FUNCTION_GRAPH:fn=x^2,...] contain ^ and other chars that
  // the LaTeX normalizer would incorrectly convert to \[...\] display math.
  const visualCmdBlocks = [];
  const VISUAL_CMD_NAMES = [
    'FUNCTION_GRAPH', 'NUMBER_LINE', 'FRACTION', 'PIE_CHART',
    'BAR_CHART', 'POINTS', 'SLIDER_GRAPH', 'UNIT_CIRCLE',
    'AREA_MODEL', 'COMPARISON', 'PYTHAGOREAN', 'ANGLE',
    'SLOPE', 'PERCENT_BAR', 'PLACE_VALUE', 'RIGHT_TRIANGLE',
    'INEQUALITY', 'ALGEBRA_TILES', 'MULTI_REP',
    'DERIVATIVE_GRAPH', 'RATIONAL_GRAPH', 'VELOCITY_GRAPH',
    // Missing until 2026-11-25: [SYSTEM_GRAPH:eqs="y=2x+1;y=-x+4"] came out as
    // \[SYSTEM_GRAPH:…\] — display math to the client, and unreadable to the
    // graph gate (its fn kept a trailing backslash, so nothing matched).
    'SYSTEM_GRAPH', 'GRAPH_3D', 'REGULAR_POLYGON', 'CIRCLE_DIAGRAM', 'COUNTERS',
  ];
  // Params can nest one level of brackets (points=[-3,3], jumps=[(0,3,"+3")]).
  // A bare [^\]]+ stops at the first inner "]", protecting only a truncated
  // prefix and leaving the tail exposed to the LaTeX normalizer.
  const NESTED_PARAM = '(?:[^\\[\\]]|\\[[^\\]]*\\])';
  const visualCmdRegex = new RegExp(
    `\\[(${VISUAL_CMD_NAMES.join('|')}):(${NESTED_PARAM}+)\\]`, 'g'
  );
  result = result.replace(visualCmdRegex, (match) => {
    visualCmdBlocks.push(match);
    return `@@VISUAL_CMD_${visualCmdBlocks.length - 1}@@`;
  });

  // ── Pre-pass 1: Replace unicode math symbols with LaTeX equivalents ──
  // gpt-4o-mini sometimes uses unicode symbols instead of LaTeX commands:
  //   "2×4" instead of "2 \times 4", "÷" instead of "\div", etc.
  result = result.replace(/×/g, '\\times ');
  result = result.replace(/÷/g, '\\div ');
  result = result.replace(/±/g, '\\pm ');
  result = result.replace(/√/g, '\\sqrt');
  result = result.replace(/≤/g, '\\leq ');
  result = result.replace(/≥/g, '\\geq ');
  result = result.replace(/≠/g, '\\neq ');
  result = result.replace(/≈/g, '\\approx ');
  result = result.replace(/π/g, '\\pi ');
  result = result.replace(/∞/g, '\\infty ');

  // ── Pre-pass 2: Normalize Unicode superscripts/subscripts ──
  // AI sometimes uses Unicode superscripts (a⁰, x², n⁻¹) instead of LaTeX
  result = result.replace(/⁰/g, '^0');
  result = result.replace(/¹/g, '^1');
  result = result.replace(/²/g, '^2');
  result = result.replace(/³/g, '^3');
  result = result.replace(/⁴/g, '^4');
  result = result.replace(/⁵/g, '^5');
  result = result.replace(/⁶/g, '^6');
  result = result.replace(/⁷/g, '^7');
  result = result.replace(/⁸/g, '^8');
  result = result.replace(/⁹/g, '^9');
  result = result.replace(/⁻/g, '^{-}');
  result = result.replace(/⁺/g, '^{+}');
  result = result.replace(/ⁿ/g, '^n');
  result = result.replace(/₀/g, '_0');
  result = result.replace(/₁/g, '_1');
  result = result.replace(/₂/g, '_2');
  result = result.replace(/₃/g, '_3');
  result = result.replace(/₄/g, '_4');
  result = result.replace(/₅/g, '_5');
  result = result.replace(/₆/g, '_6');
  result = result.replace(/₇/g, '_7');
  result = result.replace(/₈/g, '_8');
  result = result.replace(/₉/g, '_9');

  // ── Pre-pass 2.5: Heal mangled delimiters ──
  // Production, 2026-07-28: the model wrote "\( 2.9 \div 0.1)" — opened an
  // inline block, closed it with a bare ")". The client's delimiter scanner
  // finds no \) and renders the whole run as raw source. Repair ONLY the
  // unambiguous case: a "\(" whose content contains no parentheses at all,
  // terminated by a bare ")" (a correct "\( x \)" never matches — its content
  // ends with the closing backslash, which the pattern excludes). Content
  // carrying bare English words ("\( \frac{\pi}{6} radians)") is left for the
  // trailing-word repair further down, which closes BEFORE the word.
  result = result.replace(/\\\(([^()\n]*[^()\\\n])\)/g, (m, body) =>
    (/(?<!\\)\b[a-zA-Z]{2,}\b/.test(body) ? m : `\\(${body}\\)`));
  // "\." is a mangled sentence period, not a command — KaTeX has no "\." and
  // renders the whole expression as red source when it appears. The LaTeX
  // accent form "\.{x}" is left alone.
  result = result.replace(/\\\.(?!\{)/g, '.');

  // ── 0. Restore missing backslashes on common LaTeX commands ──
  // gpt-4o-mini frequently drops ALL backslashes, producing:
  //   "frac{3}{2sqrt{7}}" instead of "\frac{3}{2\sqrt{7}}"
  //   "[frac{x}{y}]" instead of "\[\frac{x}{y}\]"
  // Only restore when followed by { to avoid false positives on words.
  const LATEX_COMMANDS = [
    'frac', 'sqrt', 'cdot', 'times', 'div', 'pm', 'mp',
    'leq', 'geq', 'neq', 'approx', 'equiv',
    'left', 'right', 'text', 'mathrm', 'mathbf',
    'overline', 'underline', 'hat', 'bar', 'vec',
    'sum', 'prod', 'int', 'lim', 'infty', 'pi',
    'alpha', 'beta', 'gamma', 'delta', 'theta', 'lambda',
    'sin', 'cos', 'tan', 'log', 'ln',
  ];
  // Match command names NOT preceded by a backslash, followed by { or a space-then-{
  // The lookbehind must exclude LETTERS as well as the backslash: `frac`
  // preceded by `d` is the tail of \dfrac, not a bare command — the old
  // backslash-only lookbehind "repaired" \dfrac{5}{7} into \d\frac{5}{7}
  // (a red unknown-macro \d on every card; production, 2026-07-26). Same
  // class of bug for \tfrac/\cfrac/\arcsin/\arccos via their embedded
  // command-word tails.
  const cmdPattern = new RegExp(
    `(?<![\\\\a-zA-Z])(${LATEX_COMMANDS.join('|')})(?=\\s*\\{)`, 'g'
  );
  result = result.replace(cmdPattern, '\\$1');

  // ── 0a. Fix parentheses used as brace groups in LaTeX commands ──
  // AI writes \frac{a}(b) instead of \frac{a}{b}, or \sqrt(x) instead of \sqrt{x}
  result = result.replace(/\\frac\{([^{}]*)\}\(([^()]*)\)/g, '\\frac{$1}{$2}');
  result = result.replace(/\\sqrt\(([^()]*)\)/g, '\\sqrt{$1}');

  // ── 0b. Restore display math delimiters: bare [expr] → \[expr\] ──
  // Match [expr] where expr contains LaTeX commands (now backslash-restored)
  // and is NOT a markdown link [text](url) or array index.
  result = result.replace(/(?<![\\a-zA-Z])\[([^\[\]]{2,}?)\](?!\s*\()/g, (match, inner) => {
    // Only convert if inner content has LaTeX commands or math syntax
    if (/\\[a-zA-Z]/.test(inner) || /[{}^_]/.test(inner)) {
      return `\\[${inner}\\]`;
    }
    return match;
  });

  // ── 1. Convert $$...$$ (display math) to \[...\] ──
  result = result.replace(/\$\$([\s\S]+?)\$\$/g, '\\[$1\\]');

  // ── 2. Convert $...$ (inline math) to \(...\) ──
  // but not currency ($5, $10)
  result = result.replace(/(?<![\\$])\$([^$\n]+?)\$(?!\d)/g, (match, inner) => {
    if (/^\d+(\.\d+)?$/.test(inner.trim())) return match;
    if (/[a-zA-Z].*[+\-*/^=<>_{}\\]|\\[a-zA-Z]/.test(inner)) {
      return `\\(${inner}\\)`;
    }
    return match;
  });

  // ── 2a. Fix mismatched/unclosed \( delimiters ──
  // AI sometimes writes \( math ) instead of \( math \), or leaves \( unclosed
  // before trailing English text (e.g., "\( \frac{\pi}{6} radians)").
  // Scan for each \( and check whether it has a proper \) nearby.
  {
    let _pos = 0;
    while (_pos < result.length - 2) {
      const _open = result.indexOf('\\(', _pos);
      if (_open === -1) break;

      // Search ahead (up to 500 chars) for proper \) and bare )
      const _window = result.substring(_open + 2, Math.min(_open + 502, result.length));
      const _properIdx = _window.indexOf('\\)');

      if (_properIdx !== -1) {
        // Already properly closed — skip past it
        _pos = _open + 2 + _properIdx + 2;
        continue;
      }

      // No \) found — content between \( and end-of-line (or 500 chars)
      const _nlIdx = _window.indexOf('\n');
      const _lineRest = _nlIdx !== -1 ? _window.substring(0, _nlIdx) : _window;

      // Only attempt repair if content has LaTeX commands or math syntax
      if (!/\\[a-zA-Z]/.test(_lineRest) && !/[{}^_]/.test(_lineRest)) {
        _pos = _open + 2;
        continue;
      }

      // Strategy A: close before trailing English word(s) that follow LaTeX
      // e.g., "\( \frac{\pi}{6} radians)" → "\( \frac{\pi}{6} \) radians)"
      const _transMatch = _lineRest.match(
        /^(.*?(?:\}|[0-9]))\s+([a-zA-Z]{2,})/
      );
      if (_transMatch) {
        const _insertAt = _open + 2 + _transMatch[1].length;
        result = result.substring(0, _insertAt) + '\\)' + result.substring(_insertAt);
        _pos = _insertAt + 2;
        continue;
      }

      // Strategy B: convert the last bare ) on this line to \)
      // e.g., "\( x^2 + 1 )" → "\( x^2 + 1 \)"
      const _lastParen = _lineRest.lastIndexOf(')');
      if (_lastParen !== -1) {
        const _inner = _lineRest.substring(0, _lastParen);
        if (/\\[a-zA-Z]/.test(_inner) || /[{}^_]/.test(_inner)) {
          const _absIdx = _open + 2 + _lastParen;
          result = result.substring(0, _absIdx) + '\\)' + result.substring(_absIdx + 1);
          _pos = _absIdx + 2;
          continue;
        }
      }

      _pos = _open + 2;
    }
  }

  // ── 2b. Protect existing delimited math from step 3 ──
  // Without this, step 3 converts inner (expr) inside \(...\) to \(expr\),
  // creating broken nested delimiters: \(... \(expr\) ...\)
  const protectedBlocks = [];
  result = result.replace(/\\\[([\s\S]*?)\\\]/g, (match) => {
    protectedBlocks.push(match);
    return `@@PROTECTED_${protectedBlocks.length - 1}@@`;
  });
  result = result.replace(/\\\(([\s\S]*?)\\\)/g, (match) => {
    protectedBlocks.push(match);
    return `@@PROTECTED_${protectedBlocks.length - 1}@@`;
  });

  // ── 2c. Wrap bare operator math: "120 \div 4" → "\(120 \div 4\)" ──
  // Pre-pass 1 converts unicode ÷/×/± to \div/\times/\pm but nothing below
  // wraps them (step 4 only anchors on \frac-class commands), so the student
  // saw literal "\div" in chat (production screenshot, 2026-07-26) — our own
  // normalizer turned a readable "÷" into raw LaTeX source. Runs after the
  // protection pass, so math already inside delimiters is never re-wrapped.
  result = result.replace(
    /\b(\d+(?:\.\d+)?(?:\s*\\(?:div|times|cdot|pm)\s*\d+(?:\.\d+)?)+(?:\s*=\s*-?\d+(?:\.\d+)?)?)/g,
    '\\($1\\)'
  );

  // ── 3. Fix bare parenthesized math: ( expr ) → \( expr \) ──
  result = result.replace(/(?<![\\a-zA-Z])\(\s*([^()]+?)\s*\)(?!\s*[=<>])/g, (match, inner) => {
    const hasMathSyntax =
      /[\\^_{}]/.test(inner) ||           // LaTeX special chars
      /[a-z]\^?\d/i.test(inner) ||        // variable^digit: x2, x^2
      (/\d[a-z]/i.test(inner) && /[+\-=]/.test(inner)) ||  // coefficient+operator: 2x-4, 3y=9
      /[×÷±√]/.test(inner) ||             // unicode math operators
      (/[a-z]/i.test(inner) && /\d/.test(inner) && /=/.test(inner)); // variable+number+equals: x=5
    const isNaturalText = /^[a-z\s,]+$/i.test(inner) || inner.length > 60;
    if (hasMathSyntax && !isNaturalText) {
      return `\\(${inner.trim()}\\)`;
    }
    return match;
  });

  // ── 4. Wrap bare LaTeX command expressions not inside delimiters ──
  // Handles AI output like: \frac{3}{4} + \frac{1}{4} = 1
  // or: \lim_{x \to 2} (3x+1) = 7
  // Matches a \command with its arguments (braces, subscripts, superscripts),
  // then greedily captures adjacent math content (operators, more commands, numbers).
  const RENDER_CMDS = 'frac|sqrt|lim|sum|int|prod|vec|overline|underline|hat|bar';
  const ALL_CMDS = RENDER_CMDS + '|to|times|cdot|div|pm|mp|leq|geq|neq|approx|equiv|infty|pi|left|right|sin|cos|tan|log|ln';
  // Use (?=[_^{\\s(]|$) instead of \b because _ is a word char (so \lim_ fails with \b)
  const WB = '(?=[_^{\\\\s(]|$)';
  const cmdWithArgs = `\\\\(?:${RENDER_CMDS})${WB}(?:[_^](?:\\{[^{}]*\\}|\\w)|\\{[^{}]*\\})*`;

  // The tail may only absorb MATH-SHAPED atoms. It used to end with a
  // character-at-a-time catch-all, `[0-9a-zA-Z_^{}()\s](?![a-zA-Z]{3})`,
  // whose only brake was a lookahead for three consecutive letters — so it
  // walked out of the expression and ate the English sentence around it.
  // Everything it swallowed landed INSIDE \( … \), and KaTeX discards spaces
  // in math mode, which is how the ACT bootcamp showed a student (2026-09-21):
  //
  //   "0.8 is \frac{8}{10} or \frac{4}{5}."  →  "0.8 is 108or54."
  //   "So \frac{125}{100} is the same as 1.25."  →  "So 100125isthe same as 1.25."
  //
  // It also split numbers: "\frac{1}{2} of x is 0.5x" closed the delimiter
  // between the 0 and the .5, because the catch-all had no '.' in its class.
  //
  // Each atom below is self-delimiting, so the scan stops at the first real
  // word instead of guessing where the math ends. Leading space is already
  // handled by the \s* in front of each atom, so whitespace is deliberately
  // NOT an atom of its own — that was part of how the old class drifted.
  const mathAtom = [
    '[+\\-=*/<>,]',                                                       // operators and separators
    `\\\\(?:${ALL_CMDS})${WB}(?:[_^](?:\\{[^{}]*\\}|\\w)|\\{[^{}]*\\})*`,  // a further command
    '\\d+(?:\\.\\d+)?',                                                    // a whole number, decimal included
    '(?<![a-zA-Z])[a-zA-Z](?![a-zA-Z])',                                  // a LONE variable (x, P) — never a word
    '[_^{}()]',                                                           // structure
  ].join('|');
  const mathTail = `(?:\\s*(?:${mathAtom}))*`;
  const bareMathRegex = new RegExp(`(${cmdWithArgs}${mathTail})`, 'g');
  result = result.replace(bareMathRegex, (match) => {
    // A trailing separator or space belongs to the sentence, not the formula:
    // "\frac{1}{2}," must not render its comma in math mode.
    const trailing = (match.match(/[\s,]+$/) || [''])[0];
    const core = match.slice(0, match.length - trailing.length).trim();
    if (!core) return match;
    return `\\(${core}\\)${trailing}`;
  });

  // ── Restore protected math blocks ──
  protectedBlocks.forEach((block, index) => {
    result = result.replace(`@@PROTECTED_${index}@@`, block);
  });

  // ── Restore protected visual command blocks ──
  visualCmdBlocks.forEach((block, index) => {
    result = result.replace(`@@VISUAL_CMD_${index}@@`, block);
  });

  // ── 5. Strip LaTeX delimiters wrapping English prose ──
  // AI sometimes puts natural language inside \( \), e.g.:
  //   \(the coefficient of x\)  →  renders broken red text in KaTeX
  // Detect common English words inside delimiters and remove them.
  // Words like "the", "coefficient", "of" are never valid LaTeX.
  const ENGLISH_WORD = /\b(the|and|for|but|not|this|that|with|from|have|what|when|where|which|their|there|each|some|like|also|just|only|about|because|between|coefficient|constant|variable|number|value|equation|expression|term|multiply|divide|subtract|result|answer|solution|difference|product|quotient|means|called|gives|becomes|since|both|into|same|side|step|next|then|first|second|third|positive|negative)\b/i;
  result = result.replace(/\\\(([\s\S]*?)\\\)/g, (match, inner) => {
    // Keep blocks with LaTeX commands — those are intentional math
    if (/\\[a-zA-Z]/.test(inner)) return match;
    if (ENGLISH_WORD.test(inner)) {
      return inner.trim();
    }
    return match;
  });
  result = result.replace(/\\\[([\s\S]*?)\\\]/g, (match, inner) => {
    if (/\\[a-zA-Z]/.test(inner)) return match;
    if (ENGLISH_WORD.test(inner)) {
      return inner.trim();
    }
    return match;
  });

  return result;
}

// Ways a tutor affirms a correct answer. Bounded and conventional on purpose —
// unlike doubt, which has unlimited phrasings, affirmation is a small, stable
// vocabulary. That asymmetry is why we detect the ABSENCE of this rather than
// enumerate doubt. Keep this list generous; a missing entry only costs a
// low-harm regeneration (see leadsWithDoubtOnCorrect).
// Consolation dressed as praise. These read as affirmations to a word-level
// scan — "great", "nice", "good" are all in AFFIRMATION_OPENER — but they are
// the register a teacher uses for a WRONG answer, and a student hears them that
// way. "Great effort!" is what you say to someone who missed it.
//
// Observed live on the landing page 2026-09-07, on an answer that was correct:
//   "Great effort! Adding 3 to both sides is a solid step..."
//   "I see where you're going with x = 8, but let's take a closer look at the
//    steps you took... retracing our steps can help us spot any little mistakes."
// Checked BEFORE the affirmation scan, so praising the EFFORT never counts as
// affirming the ANSWER.
// Language that PRESUPPOSES a mistake. Not "you are wrong" — worse, because it
// is unfalsifiable: it takes the error for granted and asks the student to go
// find it. On a turn where the pipeline reached NO verdict, this tells a student
// who was right that they were wrong, and they have no way to argue.
//
// Sentence-scoped: each of these is removed as a whole sentence rather than
// regenerated, following the §2b false-affirmation strip. Cheaper than an LLM
// round-trip and deterministic, and what is left ("Can you walk me through how
// you got there?") is exactly the neutral ask the directives already order.
const PRESUPPOSES_ERROR = /\b(?:spot\s+(?:any|the)\s+(?:little\s+)?(?:mistakes?|errors?|slips?)|find\s+(?:the|any)\s+(?:mistakes?|errors?)|where\s+(?:it|things?|you)\s+(?:went|may\s+have\s+gone|might\s+have\s+gone)\s+(?:wrong|off|astray)|catch\s+(?:any|the)\s+(?:mistakes?|errors?)|went\s+off\s+track|slipped\s+up|see\s+where\s+(?:it|you)\s+(?:broke|slipped)|double-?check\s+(?:your|the)\s+(?:work|steps?)\s+for\s+(?:mistakes?|errors?)|take\s+a\s+(?:closer|another|second)\s+look\s+at\s+(?:that|your|the|it)|look\s+at\s+(?:that|it|this)\s+again|revisit\s+(?:that|your)\s+(?:step|work|answer))\b/i;

const CONSOLATION_OPENER = /\b(?:(?:great|good|nice|solid|valiant|decent)\s+(?:effort|try|attempt|start|thinking|instinct)|nice\s+try|good\s+thinking|i\s+(?:see|understand|get)\s+(?:where|what)\s+you(?:'?re|\s+are)\s+(?:going|coming\s+from|thinking)|i\s+appreciate\s+your\s+(?:effort|attempt|work)|you'?re\s+on\s+the\s+right\s+track,?\s+but)\b/i;

const AFFIRMATION_OPENER = /\b(right|correct(?:ly)?|exact(?:ly)?|nailed|perfect|yes|yep|yup|nice|great|awesome|excellent|boom|there\s+(?:it|you)\s+(?:is|go)|that'?s\s+(?:it|right|the\s+one)|you\s+(?:(?:got|nailed)\s+it|did\s+it)|spot\s+on|clean|love\s+it|beautiful|bingo|solid|well\s+done|good\s+(?:job|work|call)|way\s+to\s+go|bang\s+on|✓|💯)\b|^\s*(?:yeah|yea|yup|mm+-?hm+|ding)\b/i;

/**
 * On a turn we've VERIFIED correct, does the reply FAIL to affirm up front?
 *
 * The §2d false-rejection guard regenerates a CONFIRM_CORRECT turn whose text
 * implies the student is wrong. It used to match a fixed list of doubt openers
 * ("not quite", "are you sure", "hold up", "walk me back through") — brittle,
 * because the model expresses doubt in unlimited ways ("not so fast", "pump the
 * brakes", "really? show me") that no list can enumerate. Each novel phrasing
 * slipped through and made a student re-justify a correct answer — worse, it
 * invited the tutor to invent a mistake the student never made.
 *
 * So we INVERT the test. On a known-correct turn the rule is "confirm first,
 * then deepen", which gives a phrasing-agnostic signal: the opening clause must
 * AFFIRM. If it doesn't, the reply is leading with a question, a hedge, or
 * doubt — regardless of exact wording — and gets regenerated into a clean
 * confirmation.
 *
 * Scope guards against false positives:
 *   - Only the FIRST sentence/clause is checked (≤120 chars). A reply that
 *     affirms then legitimately asks a follow-up passes on the affirmation.
 *   - False positives are low-harm: regenerating an already-affirming reply
 *     just yields another affirming reply. Ways to affirm are conventional and
 *     bounded, so the miss rate on real confirmations is small.
 *
 * @param {string} text
 * @returns {boolean} true if the opening clause affirms nothing (→ regenerate)
 */
function leadsWithDoubtOnCorrect(text) {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  // First sentence/clause only — split on the first sentence break or newline.
  const opening = trimmed.split(/(?<=[.!?\n])\s/)[0].slice(0, 120);
  // Consolation first: "Great effort!" contains "great" and would otherwise
  // pass as an affirmation of the ANSWER when it is praise for the ATTEMPT.
  if (CONSOLATION_OPENER.test(opening)) return true;
  return !AFFIRMATION_OPENER.test(opening);
}

module.exports = {
  verify,
  extractSystemTags,
  normalizeLatex,
  leadsWithDoubtOnCorrect,
  invariantFallbackText,
  stripPresupposedError,
  repairStrippedHead,
};
