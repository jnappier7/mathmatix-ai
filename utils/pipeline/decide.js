/**
 * DECIDE STAGE — The engine chooses the tutoring move
 *
 * This is the "big inversion": the engine decides what to do,
 * and the LLM just speaks. No more hoping the model picks the
 * right pedagogical move from a 3K-token prompt.
 *
 * Consumes: observation (from observe) + diagnosis (from diagnose)
 * Produces: a tutoring action that the generate stage will execute
 *
 * @module pipeline/decide
 */

const {
  PHASES,
  transitionPhase,
  getPhasePrompt,
  initializeLessonPhase,
} = require('../lessonPhaseManager');
const {
  evaluatePhaseAdvancement,
  updatePhaseTracker,
  extractSignals,
} = require('../phaseEvidenceEvaluator');

const { MESSAGE_TYPES, messageStatesProblem } = require('./observe');
const { VERIFICATION_STATES } = require('./verificationState');
const { getSkillMasteryEntry } = require('../masteryGuard');
const { buildVisualDirective, hasInlineVisual } = require('./visualDirective');

// ── Tutoring actions the engine can choose ──
const ACTIONS = {
  CONFIRM_CORRECT: 'confirm_correct',
  // Right answer, suspect rule: affirm the verified-correct answer FIRST, then
  // probe the invalid method with a counterexample. The tension the LLM kept
  // resolving as doubt-first, decided in code instead.
  AFFIRM_THEN_PROBE: 'affirm_then_probe',
  GUIDE_INCORRECT: 'guide_incorrect',
  HINT: 'hint',
  WORKED_EXAMPLE: 'worked_example',
  PROBING_QUESTION: 'probing_question',
  SWITCH_REPRESENTATION: 'switch_representation',
  REVIEW_PREREQUISITE: 'review_prerequisite',
  RETEACH_MISCONCEPTION: 'reteach_misconception',
  EXIT_RAMP: 'exit_ramp',
  SCAFFOLD_DOWN: 'scaffold_down',
  REDIRECT_TO_MATH: 'redirect_to_math',
  ACKNOWLEDGE_FRUSTRATION: 'acknowledge_frustration',
  CONTINUE_CONVERSATION: 'continue_conversation',
  CHECK_UNDERSTANDING: 'check_understanding',
  ACKNOWLEDGE_PROGRESS: 'acknowledge_progress',
  PRESENT_PROBLEM: 'present_problem',
  PHASE_INSTRUCTION: 'phase_instruction',
  // Deterministic: bare problem drop — never reaches the LLM.
  ELICIT_FIRST: 'elicit_first',

  // ── Instructional mode actions (backbone) ──
  // These are chosen when the tutor plan specifies a mode for the current skill.
  DIRECT_INSTRUCTION: 'direct_instruction',     // Novel skill: teach, don't ask
  PREREQUISITE_BRIDGE: 'prerequisite_bridge',    // Shore up a gap before the target skill
  GUIDED_PRACTICE: 'guided_practice',            // We Do: work together with scaffolding
  INDEPENDENT_PRACTICE: 'independent_practice',  // You Do: student works alone
  STRENGTHEN_CHALLENGE: 'strengthen_challenge',  // Push proficient student with harder problems
  LEVERAGE_BRIDGE: 'leverage_bridge',            // Use mastered skill as bridge to new concept
};

// ── Instructional modes — how the tutor approaches a skill ──
const INSTRUCTIONAL_MODES = {
  INSTRUCT: 'instruct',     // Novel: the student has NEVER seen this
  GUIDE: 'guide',           // Shaky: seen it but needs Socratic guidance
  STRENGTHEN: 'strengthen', // Solid: needs harder problems and transfer
  LEVERAGE: 'leverage',     // Mastered: use as bridge or skip
};

/**
 * Choose the tutoring action based on observation, diagnosis, and phase state.
 *
 * Enhanced with evidence accumulator: when evidence is provided, the decision
 * engine uses BKT knowledge state, FSRS memory signals, cognitive load,
 * consistency scoring, and misconception intelligence to make significantly
 * more accurate pedagogical decisions.
 *
 * @param {Object} observation - From observe stage
 * @param {Object} diagnosis - From diagnose stage
 * @param {Object} context
 * @param {Object} context.phaseState - Current lesson phase state (or null for free chat)
 * @param {Object} context.activeSkill - Current skill { skillId, displayName }
 * @param {Object} context.streakHistory - { idkCount, giveUpCount, recentWrongCount }
 * @param {Object} context.evidence - From evidenceAccumulator (optional, enhances decisions)
 * @param {Object} context.tutorPlan - TutorPlan document (backbone, optional)
 * @param {Object} context.modeTransition - From modeTransitionDetector (optional)
 * @returns {Object} Decision: { action, phase, phasePrompt, scaffoldLevel, diagnosis, directives }
 */
// Student-facing names for the transfer "contexts" that detectProblemContext
// tags (observe.js). Keyed by those exact tags so seen/unseen math is reliable.
const REPRESENTATION_FORMS = {
  'numeric': 'a bare computation',
  'word-problem': 'a word problem / real-world scenario',
  'graphical': 'a graph or coordinate representation',
  'visual': 'a diagram or visual model',
  'conceptual': 'a "why does this work?" explain-it prompt',
};

/**
 * Build-transfer nudge for a SUCCEEDING student.
 *
 * Mastery requires the skill be demonstrated across ≥3 distinct representations
 * (the transfer pillar). A student can nail one format indefinitely and never
 * cross that gate — so once they're succeeding but have seen the skill in only
 * 1–2 forms, the forward move is a NEW representation, not another rep of the
 * same one. This returns a directive naming the forms already seen and pointing
 * at an unseen one; null when there's no focused skill, no transfer data, or the
 * gate is already met (leave a proven-transfer student alone).
 *
 * Distinct from the failure-driven representation switch (approachEffectiveness):
 * that fires when an approach ISN'T working; this fires when it IS, to broaden.
 */
function buildTransferDirective(context) {
  const skillId = context.activeSkill?.skillId || context.tutorPlan?.currentTarget?.skillId;
  if (!skillId || !context.user) return null;

  const entry = getSkillMasteryEntry(context.user, skillId);
  const transfer = entry?.pillars?.transfer;
  if (!transfer || !Array.isArray(transfer.contextsAttempted)) return null;

  const required = transfer.contextsRequired || 3;
  const seen = [...new Set(transfer.contextsAttempted)];
  // Nudge only in the middle band: they've shown it in at least one form but
  // haven't yet transferred across the required number.
  if (seen.length < 1 || seen.length >= required) return null;

  const unseen = Object.keys(REPRESENTATION_FORMS).filter((f) => !seen.includes(f));
  const seenLabels = seen.map((f) => REPRESENTATION_FORMS[f] || f).join(', ');
  const suggestion = unseen.length
    ? REPRESENTATION_FORMS[unseen[0]]
    : 'a representation they have not used yet';

  return `BUILD TRANSFER: they've shown this skill in ${seen.length} of ${required} representations so far (${seenLabels}). To move them toward mastery, pose the NEXT problem in a form they HAVEN'T used for this skill — e.g. ${suggestion}. Same skill, new representation. Repeating the format they've already nailed will not prove transfer and cannot complete mastery.`;
}

function decide(observation, diagnosis, context = {}) {
  const decision = decideCore(observation, diagnosis, context);

  // Session mood modifiers run AFTER the core decision.
  // This ensures they apply to ALL branches, including early returns.
  applyMoodModifiers(decision, context.sessionMood);

  // Evidence-based modifiers run LAST — they override mood when data is stronger.
  if (context.evidence) {
    applyEvidenceModifiers(decision, context.evidence);
  }

  // Back-off runs AFTER evidence on purpose: an explicit student directive
  // ("I know this", "too easy", "stop asking") outranks any inferred signal,
  // including a BKT "possible guessing" nudge that would re-inject probing.
  applyBackOffModifiers(decision, observation);

  // Student's lead (owner policy, 2026-07-28): in OPEN tutoring, a bare
  // affirmative/greeting with NO topic established must not launch the plan's
  // agenda — the production failure was "ok" answering a greeting and getting
  // "today we're kicking off sequences." Runs before other post-passes.
  applyStudentsLeadGuard(decision, observation, context);

  // The tutor is holding a missed ACT question this turn: say so where it is
  // read first, and make it verify the key before using it.
  applyActReviewDirective(decision, context, observation);

  // "Are they correct?" — this turn's verdict is a re-grade of what they
  // already sent (recheck.js). Say what it found, first and plainly.
  applyRecheckDirective(decision, observation, diagnosis);

  // "The test marked it wrong" / "isn't 52 exactly right?" — the verdict comes
  // from the math, not from whatever marked it and not from who insists.
  applyGradeDisputeGuard(decision, observation, context);

  // "I have never seen that before" — teach it from something they know
  // before naming it, and never by doing the computation for them.
  applyUnfamiliarConceptGuard(decision, observation);

  // Demonstrated competence runs across ALL branches (owner: "the system
  // doesn't need students to walk through EVERY problem — especially once
  // it is clear that this kid knows what he is talking about"). Per-branch
  // streak nudges exist, but the DEFAULT had to flip session-wide: on a
  // clean streak, trust is the baseline and an error is what re-opens
  // probing — not the other way around.
  applyDemonstratedCompetence(decision, observation);

  // One-ask rule runs LAST: whatever branch was chosen, if the tutor's
  // PREVIOUS message already asked this student to explain their work, this
  // reply must not ask again (owner-reported: chains of "can you walk me
  // through it" on already-confirmed work read as distrust and stall the
  // session — always heralded by a filler "Sure!" opener).
  applyOneAskGuard(decision, context);

  // "Draw it" runs last, on the FINAL action — the post-passes above can
  // change which action this turn is, and whether a picture is the right move
  // depends on that final answer, not the core branch's first guess.
  applyVisualDirective(decision, observation, context);

  return decision;
}

// Ask for a visual on the turns that earn one. The tutor has the whole
// toolkit and knows it; what it lacked was anything asking it to draw, so it
// defaulted to prose. See utils/pipeline/visualDirective.js for the two
// grounds (the moment / the math) and the silences.
function applyVisualDirective(decision, observation, context) {
  const ledger = context.conversation?.boardLedger;
  const steps = Array.isArray(ledger?.current?.steps) ? ledger.current.steps : [];
  const VISUAL_ACTIONS = new Set(['graph', 'image', 'diagram', 'model', 'tiles']);

  const directive = buildVisualDirective({
    action: decision.action,
    // Matched against a regex only — NEVER emitted into the directive text, so
    // this is not a skill-label surface (no studentLabel() needed here).
    skillName: context.activeSkill?.displayName
      || context.tutorPlan?.currentTarget?.displayName
      || '',
    studentText: observation?.raw || '',
    boardHasVisual: steps.some((c) => c && VISUAL_ACTIONS.has(c.action)),
    // With the Work Board off (the default) pictures live in the tutor's message, not the
    // ledger, so the ledger never says "already drawn" and the ask repeated every turn.
    recentInlineVisual: (context.conversation?.messages || [])
      .filter((m) => m && m.role === 'assistant').slice(-2)
      .some((m) => hasInlineVisual(m.content)),
    recentWrongCount: observation?.streaks?.recentWrongCount || 0,
    // The landing-page preview draws a subset (routes/trialChat.js TRIAL_DRAWABLE).
    drawable: context.drawableVisuals || null,
  });
  // A picture is a TOOL for reaching the turn's goal, never the goal (owner, 2026-11-22:
  // "Trying to mimic a human tutor. A picture shouldn't be required, but a tool to reach a
  // goal"). Two earlier passes here made it mandatory on a repeat miss — stood the verbal
  // alternative down, then moved the ask to the front — and the live tutor ignored both,
  // because the turn's actual goal ("do not explain it the same way again") was never what
  // it was told. That goal now lives in CHANGE_THE_APPROACH; this only adds the offer.
  if (directive) decision.directives.push(directive);
}

// ── Teaching moves shared by several branches ──

// A second wrong answer means the EXPLANATION failed, not the student. The one move that
// cannot work is the one the tutor has already made — and it is the move a model makes by
// default, because the conversation above is two copies of it (live eval 2026-11-22:
// "you had 3/6 + 2/6, what is 3 + 2?" for the third time, 15 replies in 15). So the goal is
// stated as the goal, with the ways a human tutor reaches it as OPTIONS. Which one is the
// tutor's call; a picture is one of four, not a requirement.
const CHANGE_THE_APPROACH = [
  'ADAPTATION: This is the 2nd wrong answer. Your previous guidance didn\'t land — so the explanation is what has to change, not the volume.',
  'THE ONE THING YOU MAY NOT DO: explain it the way you already did. Do not restate the same procedure, re-ask the same step, or walk the same lines in smaller pieces. Read your own last message — whatever it did, do something else.',
  'Come at it a DIFFERENT way, the way a human tutor does when the first explanation has not worked. Pick ONE: (a) test THEIR answer against common sense ("you got 2/5 — is that more or less than the 1/2 you started with? can adding make it smaller?"); (b) a concrete everyday version (pizza slices, money, measuring cups); (c) a picture or model, if seeing it would help; (d) a simpler parallel case with friendlier numbers, then back to theirs. Then ask ONE question from inside that new way.',
  'Let THEM see the contradiction. Do not hand them the correction.',
];

// "I don't know" asks for instruction. Teach the one missing idea, then hand
// over ONE step — never the same question again in smaller words.
const TEACH_THEN_ONE_STEP =
  'The student said they don\'t know. Do NOT re-ask the question or repeat it in different words. TEACH the one idea they are missing in 1–2 plain sentences — what the move is and WHY it works (e.g. "We want x by itself. Adding 4 makes the −4 disappear because opposites make zero."). Then ask for ONE manageable step that uses it ("Add 4 on the right too. What do you get?"). Do not carry out that step for them, and do not go past it.';

// A tutor that got something wrong owns it — and the correction is of the
// EXPLANATION. Owning an error is not a license to finish the problem.
const OWN_IT_WITHOUT_ANSWERING =
  'Whichever way it lands, correcting the record never means finishing their problem: do NOT supply the result of any step they have not done yet, or the final answer. Fix the explanation, then hand the next step back to them.';

/**
 * Wrong answer → name the FIRST step that went wrong, and what was right
 * before it. When the student showed work, diagnose already found the exact
 * line (derivation.firstBadStep); without work, the tutor works out which
 * move produces their number.
 */
//
// Live, 2026-11-03: "2x - 3 = 4 + x so x = 7" under 2(x − 3) = 4 + x broke on
// its FIRST line (the distribution). The directive said "right up to the line
// …" (read as: that line is fine) and demanded praise quoting "Your division
// step is right" — the tutor opened with exactly that sentence about a
// division nobody did, then sent the student to the one step they got right.
// So: name the bad line as the wrong one, praise only a line diagnose checked,
// and give no quotable praise sentence to copy.
function firstWrongStepDirective(diagnosis, opts = {}) {
  const d = diagnosis && diagnosis.derivation;
  const bad = d && d.firstBadStep;
  // On a repeat miss the tutor has ALREADY asked about that move, so the diagnosis stays and
  // the instruction to ask about it again does not.
  const tail = opts.repeat
    ? ' That is your DIAGNOSIS — what they are missing. You have already asked about that move once; how you get at it THIS time is set by the directives below. Do not fix it for them, and do not go on to the final answer.'
    : ' Ask about that ONE move. Do not fix it for them, and do not go on to the final answer.';
  const noFakePraise = ' Be specific: never generic praise ("good try"), and never praise a step they did not take.';
  if (bad) {
    const badLine = String(bad).slice(0, 120);
    const good = d.lastGoodStep ? String(d.lastGoodStep).slice(0, 120) : null;
    const before = good
      ? ` Their work is right through "${good}" — open by naming that specific move as right.`
      : ' It is the FIRST line of their work, so nothing before it is right: the move from the original problem to this line is the mistake. Do not open with praise of any step.';
    return `FIRST WRONG STEP: the line "${badLine}" is WRONG — it is the first line of their work that does not follow.${before} Point at "${badLine}" itself and ask about the move that produced it; lines after it may be fine algebra on a wrong line, so do not send them to a later step.${noFakePraise}${tail}`;
  }
  return `FIND THE FIRST WRONG STEP: work out which move produces their answer (or check their value in the original problem) and name that step specifically. If an earlier move of theirs was right, say which one.${noFakePraise}${tail}`;
}


// ── Re-check (owner session, 2026-11-03) ──
// "no need. are they correct?" after five numbered answers, one of them wrong,
// got "You nailed all of them!" — nothing had graded the question. The
// pipeline now re-grades the earlier submission; this tells the tutor that
// the verdict IS the answer to the question asked. Item numbers only: which
// answer is right stays theirs to find (#1 anti-cheat rule).
function applyRecheckDirective(decision, observation, diagnosis) {
  if (!observation || !observation.isRecheck || !diagnosis) return;
  const lead = 'RE-CHECK: the student asked whether the answers they ALREADY gave are right, and those answers were just checked again.';
  let verdict;
  const wrongItems = diagnosis.batch && Array.isArray(diagnosis.batch.items)
    ? diagnosis.batch.items.filter(i => i.verdict === false).map(i => i.n)
    : [];
  if (diagnosis.isCorrect === true) {
    verdict = 'Verified: they ARE correct. Say so plainly in your first sentence, then move on — do not ask them to walk through work they just declined to explain.';
  } else if (diagnosis.isCorrect === false) {
    verdict = wrongItems.length
      ? `Verified: NOT all correct — number${wrongItems.length > 1 ? 's' : ''} ${wrongItems.join(', ')} ${wrongItems.length > 1 ? 'are' : 'is'} wrong. Say that plainly first, name only the item number(s), and ask them to take another look at ${wrongItems.length > 1 ? 'those' : 'that one'}. Never say they got them all, and do not give the right answer.`
      : 'Verified: NOT correct. Say that plainly first, then point them back at it — do not give the right answer.';
  } else {
    verdict = 'They could NOT be verified. Do not say they are right and do not say they are wrong. Go through them with the student one at a time.';
  }
  decision.directives.unshift(`${lead} ${verdict}`);
}

// ── ACT review context (owner evaluation, 2026-09-09) ──
// The missed question sat in the system prompt while the ACTION DIRECTIVES in
// the last user turn said, in effect, "ask what problem they mean" — and the
// directives won: "Can you share the specific question you missed?" to a
// student whose question the platform had authored, served and scored. The
// same evaluation caught the tutor calling 52° "close but not quite right" for
// the supplement of 128° because a stored record said the student had missed
// it. Both fixes ride here, in the slot the model reads first.
function applyActReviewDirective(decision, context, observation) {
  const miss = context && context.actReviewMiss;
  if (!miss) return;
  const exam = require('../practiceTests').getTestDef(miss.testId).label;
  const where = miss.qLabel
    ? `${miss.qLabel.charAt(0).toUpperCase()}${miss.qLabel.slice(1).replace(/^#/, 'Question #')} from their practice test`
    : (miss.position != null ? `Question #${miss.position} from their practice test` : 'The missed practice-test question');

  // The queue can carry a miss whose question text never resolved (see
  // actReview.hasQuestionText). The directive below is the one the model reads
  // FIRST, and it forbids asking — so on an empty question it demanded the
  // impossible and the tutor stalled on "what have you tried so far?" for four
  // turns rather than admit it had nothing (owner transcript, 2026-09-20).
  // Asking is the correct move in exactly this case, so say so here too: the
  // system prompt's matching section is useless if the directives contradict it.
  if (miss.hasPrompt === false) {
    decision.directives.unshift(
      `${exam} REVIEW — THE QUESTION TEXT DID NOT LOAD. You do NOT have ${where.toLowerCase()}; the student does. Tell them so in one sentence and ask them to read it to you or send a photo. Do NOT pretend to hold it, do NOT invent a question on the topic, and do NOT ask what they tried on a question neither of you can see.`
    );
    return;
  }
  // A skipped item has no recorded letter. Saying "the letter recorded for
  // them" regardless had the tutor supply one — the stored key — as the
  // student's "recorded answer" on every skipped question (2026-09-15).
  const recorded = miss.skipped
    ? 'the fact that they SKIPPED it — no letter was recorded for them'
    : 'the letter recorded for them';
  decision.directives.unshift(
    `${exam} REVIEW — YOU HAVE THE QUESTION. ${where} is in your system prompt under "REVIEWING A MISSED QUESTION" (the question, its lettered choices, ${recorded}, and the stored key). The student CANNOT see it in this chat. If you have not yet presented it this review, present it now, verbatim, with its lettered choices. Do NOT ask them to share, paste, remember, or describe the question — you are holding it. Do NOT reveal the stored key, or call it their recorded answer, before they have made their own attempt.`,
    verifyKeyDirective(decision),
    // Owner transcript, 2026-10-13: the tutor confirmed "x − 5, option C",
    // never emitted the tag, asked "another problem?", and on "yes please"
    // wrote its own look-alike polynomial — a duplicated choice and no correct
    // answer among the four — while the real next miss sat in the queue.
    'THE ONLY REVIEW QUESTION IS THIS ONE. Never write, paraphrase, or invent a different practice question during the review — not a look-alike, not "one more like it". The next question comes from their test, and it loads only after you emit <REVIEW_NEXT> on its own line.'
  );

  const solved = reviewSolvedDirective(miss, observation, context);
  if (solved) decision.directives.unshift(solved);
}

// The key check is about the student's FINAL letter against the stored key.
// Worded as a blanket "solve it all before you call ANY answer right or wrong",
// it sat at the top of the directives on every review turn — including the
// sub-steps the answer engine had just verified — and the first draft hedged
// on all of them: 7 of 7 verified-correct long-division steps tripped the
// false-rejection guard and were regenerated (owner logs, 2026-10-13).
function verifyKeyDirective(decision) {
  const stepVerified = decision && (decision.action === ACTIONS.CONFIRM_CORRECT
    || decision.action === ACTIONS.AFFIRM_THEN_PROBE);
  const keyRule = 'VERIFY THE KEY BEFORE YOU USE IT — for their final answer choice. Solve the question yourself before you rule on the letter they pick. Your own derivation outranks the stored key. If they disagree: say what you got, say the stored answer differs, tell the student you are flagging the question, and put <KEY_DISPUTE: your answer> on its own line. If the student\'s pick matches YOUR answer, tell them plainly their answer looks right. Never tell a student they were wrong on the strength of a key you have not checked.';
  if (!stepVerified) return keyRule;
  return 'THIS TURN\'S STEP IS VERIFIED CORRECT by the answer engine. Open by affirming it plainly — no "on the right track", no "let\'s double-check" — then take the next step. ' + keyRule;
}

// Typed forms of an answer, flattened so "x − 5", "x-5" and "$x - 5$." compare
// equal. Parentheses survive on purpose: "(x+2)(x-5)" is the factoring step,
// not choice C, and must not read as the student naming the key.
function flatAnswer(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/\\[()[\]]|\$/g, '')
    .replace(/\s+/g, '')
    .replace(/[.!?]+$/, '');
}
const ANSWER_LEAD_RX = /^(?:(?:so|ok(?:ay)?|oh|i think|i got|it'?s|it is|its|the answer is|answer is|answer:?|my answer is|that'?s|that would be|option|choice|letter)[\s,:]*)+/i;

// The key inside a sentence. A whole-message match (below) was the only form
// recognised, so "its 4/5 because sin is opposite over hypotenuse" named
// nothing: the reply that confirmed it was rewritten as a leaked key, and the
// student was asked for an answer they had already given, turn after turn
// (site audit, 2026-12-06 — ten turns on one question, 0 of 10 reviewed).
// Kept narrow: the key must be CLAIMED (after "=", "is", "its", "got" …), and
// no other choice may be claimed in the same message.
const CLAIM_CUE = '(?:=|\\b(?:is|it\'?s|its|was|be|equals?|gets?|got|answer:?|pick|picked|choose|chose|went with|go with|going with|so|to)\\s)\\s*';
const escapeRx = (c) => c.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&');
function tidyAnswerText(s) {
  return String(s || '')
    .replace(/[\u2212\u2013\u2014]/g, '-')
    .replace(/\\[()[\]]|\$|\*\*/g, '');
}
function claimsText(body, choiceText) {
  const chars = tidyAnswerText(choiceText).replace(/\s+/g, '').split('');
  if (!chars.length) return false;
  const src = chars.map(escapeRx).join('\\s*');
  return new RegExp(`${CLAIM_CUE}${src}(?![\\w/^(]|\\.\\d)`, 'i').test(body);
}
function claimedLetters(body) {
  const out = new Set();
  // "choice C", "option (c)", "letter c" — any case.
  for (const m of body.matchAll(/\b(?:choice|option|letter)\s*\(?([a-k])\)?(?![\w'])/gi)) out.add(m[1].toUpperCase());
  // "the answer is C", "its C", "I pick C" — capital only: a lowercase "a" is an article.
  for (const m of body.matchAll(/\b(?:answer\s+is|answer:|it's|its|it\s+is|pick|picked|choose|chose|go\s+with|going\s+with|went\s+with)\s+\(?([A-K])\)?(?![\w'])/g)) out.add(m[1]);
  return out;
}

/** Did the student just name the stored key — by letter or by the choice? */
function namesKey(text, key) {
  if (!text || !key) return false;
  const body = String(text).trim().replace(ANSWER_LEAD_RX, '').trim();
  const letter = body.replace(/^\(|[).!?]+$/g, '').trim();
  const keyLetters = (key.letters || []).filter(Boolean).map((l) => String(l).toUpperCase());
  if (/^[a-k]$/i.test(letter)) return keyLetters.includes(letter.toUpperCase());
  if (!!key.text && flatAnswer(body) === flatAnswer(key.text)) return true;

  // In a sentence.
  const said = tidyAnswerText(text);
  const letters = claimedLetters(said);
  const others = Array.isArray(key.others) ? key.others : [];
  if ([...letters].some((l) => !keyLetters.includes(l))) return false;
  if (others.some((o) => claimsText(said, o))) return false;
  if (letters.size) return true;
  return !!key.text && claimsText(said, key.text);
}

/** "next question", "move on", "ready" — the student asking for the next miss. */
function asksToMoveOn(text) {
  const t = String(text || '').trim();
  return (t.length <= 40 && NEXT_ASK_RX.test(t)) || MOVE_ON_RX.test(t);
}

/**
 * Should the queue move on this turn even though the tutor emitted no
 * <REVIEW_NEXT>? The tag is the tutor's judgement and still works; this is the
 * floor under it, decided from what the STUDENT did:
 *   - they named the key this turn and no transfer practice is owed; or
 *   - they named the key earlier on this question (miss.keyNamed, stored on
 *     the queue item) and are now asking for the next one.
 * Never while the tutor is disputing the key.
 */
function reviewShouldAdvance(miss, message, result) {
  if (!miss || !miss.key || miss.hasPrompt === false) return false;
  if (result && result.keyDispute) return false;
  if (miss.namedNow && !miss.transferOwed) return true;
  return !!miss.keyNamed && !miss.namedNow && asksToMoveOn(message);
}

const NEXT_ASK_RX = /^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|ready|next|let'?s (?:go|do it|keep going)|another|go(?: ahead)?|sounds good|i'?m ready)\b[^?]{0,30}$/i;
// An explicit move-on request, at any length. The short-reply form above
// missed the one that matters most: "Ready. Please mark module 1 question 12
// reviewed and take me to the next missed question." — 89 characters, so no
// directive fired, and the tutor (told only "present the question / work one
// step at a time") asked them to walk through the item it had just confirmed
// (student audit, 2026-10-15).
const MOVE_ON_RX = /\b(?:(?:the\s+)?next\s+(?:missed\s+|review\s+)?(?:question|one|problem|item|miss)|move\s+on|moving\s+on|mark\b[^.?!]{0,40}\b(?:reviewed|done|complete|finished)|(?:take|bring|send)\s+me\s+to\s+the\s+next|(?:go|skip)\s+(?:on\s+)?to\s+the\s+next)\b/i;

/**
 * The miss is SOLVED — this is the turn to advance.
 *
 * <REVIEW_NEXT> was the model's call alone, and it is easy to forget on the
 * turn that matters: the student lands the answer, the tutor celebrates, and
 * the queue stays put. Two deterministic signals:
 *   1. the student's message names the stored key (letter or choice text);
 *   2. the tutor's LAST reply already confirmed the key, and the student is
 *      now asking for the next one ("yes please", "next", "ready").
 * The key is not trusted blindly — VERIFY THE KEY still stands above this, so
 * a disputed key routes to <KEY_DISPUTE>, not a congratulation.
 */
function reviewSolvedDirective(miss, observation, context) {
  const key = miss && miss.key;
  if (!key || miss.hasPrompt === false) return null;
  const text = ((observation && observation.raw) || '').trim();
  const advance = miss.transferOwed
    ? 'If the miss was a real CONCEPT GAP, start the TRANSFER CHECK from your system prompt (PRACTICE 1, from the bank — never one you make up); otherwise say it was a slip and emit <REVIEW_NEXT> on its own line.'
    : 'Emit <REVIEW_NEXT> on its own line in THIS reply so their next missed question loads.';
  const letter = key.letters[key.letters.length - 1];
  const label = letter && key.text ? `${letter} (${key.text})` : (letter || key.text);

  if (namesKey(text, key)) {
    return `REVIEW QUESTION SOLVED — the student just gave ${label}, the stored key. Once your own derivation agrees, confirm it plainly in a sentence or two and name the move that cracked it. ${advance} Do NOT ask whether they want another problem, and do NOT write a new question yourself.`;
  }

  if (asksToMoveOn(text)) {
    const prev = lastAssistantText(context);
    const letterHit = key.letters.some((l) => new RegExp(`\\b(?:option|choice|answer(?: is)?)\\s*\\(?${l}\\b`, 'i').test(prev));
    // Choice TEXT alone is too loose when there are letters — "(x+2)(x−5),
    // correct!" contains "x−5" one step before the student has picked C. A
    // grid-in has no letter, so there the confirmed value is all we have.
    const textHit = !key.letters.length && !!key.text && flatAnswer(prev).includes(flatAnswer(key.text));
    if (miss.keyNamed || letterHit || (textHit && /\b(?:right|correct|exactly|got it|nailed|yes)\b/i.test(prev))) {
      return `REVIEW QUESTION ALREADY SOLVED — ${miss.keyNamed ? `the student already gave ${label}, the stored key,` : `your last reply confirmed ${label}`} and the student is asking to move on. ${advance} Do NOT invent a practice question, do NOT re-pose the one they just finished, and do NOT ask them to walk through or explain it again — it is DONE; the generic "work one step at a time" guidance below does not apply to it.`;
    }
  }
  return null;
}

// The student says something marked their answer wrong — a test, a key, an
// app, a teacher — or is asking whether their answer was actually right.
const GRADE_DISPUTE_RX = /\b(?:marked|graded|scored|counted|flagged)\b[^.?!\n]{0,40}\b(?:wrong|incorrect)\b|\b(?:answer key|the key)\b|\b(?:the )?(?:test|quiz|app|computer|site|program|teacher|book|homework|worksheet)\s+(?:said|says|marked|told me|thinks|thought|gave me)\b[^.?!\n]{0,40}\b(?:wrong|incorrect|right|correct)\b|\bwas i (?:wrong|right)\b|\b(?:isn'?t|wasn'?t)\b[^.?!\n]{0,50}\b(?:right|correct|the answer)\b\s*\?/i;

// The previous tutor turn delivered a wrongness verdict…
const VERDICT_RX = /\b(?:not (?:quite|exactly|correct|right)|incorrect|that'?s wrong|isn'?t (?:correct|right|quite)|close,? but|not the (?:right|correct) answer)\b/i;
// …and the student is contesting it rather than accepting it.
const PUSHBACK_RX = /\b(?:isn'?t|is)\b[^.?!\n]{0,50}\b(?:right|correct)\b\s*\?|\bexactly right\b|\bi(?:'m| am) (?:sure|right|pretty sure|positive)\b|\bbut\b[^.?!\n]{0,40}=|\bthat(?:'s| is) (?:right|correct)\b|\b(?:actually|no,|nope)\b|=\s*-?\d/i;

function lastAssistantText(context) {
  const msgs = context && context.conversation && context.conversation.messages;
  if (!Array.isArray(msgs)) return '';
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m && m.role !== 'user' && typeof m.content === 'string' && m.content.trim()) return m.content;
  }
  return '';
}

// The student says the concept itself is new to them (owner transcript,
// 2026-09-15: "I have never seen that before! I'm just a junior" — the tutor
// answered with the sigma-notation formula, then computed every product
// itself and left the student the addition). A genuine gap is where the
// level has to DROP, not where the tutor's own work gets longer.
const UNFAMILIAR_RX = /\b(?:(?:i(?:'ve| have)|we(?:'ve| have)) (?:never|not) (?:seen|learned|done|heard of|covered)|(?:never|haven'?t) (?:seen|learned|heard of) (?:that|this|it)|(?:we|i) (?:haven'?t|didn'?t|never) (?:learn|do|cover|get to)(?:ed)? (?:that|this|it)|(?:what|what'?s) (?:is |does )?(?:that|this) (?:even )?(?:mean|called)|never (?:seen|learned) (?:that|this)|(?:that|this) is new to me|i don'?t know what (?:that|this) is)\b/i;

function applyUnfamiliarConceptGuard(decision, observation) {
  const text = (observation && observation.raw) || '';
  if (!text || !UNFAMILIAR_RX.test(text)) return;
  decision.directives.push(
    "THE STUDENT SAYS THEY HAVE NEVER SEEN THIS CONCEPT. Drop the level, don't lengthen your explanation. Do NOT open with the formula, its notation, or vocabulary they just said they don't know. Start from something they already have — an average, a picture, a number line, a small concrete case ('imagine 10 students…') — and have THEM work that version. Only after they get it, name the concept and show the textbook form. Never do the computation for them and hand back the last step; the first worked instance is yours at most, the rest are theirs."
  );
}

function applyGradeDisputeGuard(decision, observation, context) {
  const text = (observation && observation.raw) || '';
  if (!text) return;

  if (GRADE_DISPUTE_RX.test(text)) {
    decision.directives.push(
      "THE STUDENT SAYS AN ANSWER WAS MARKED WRONG (or is asking whether it was right). Do the math yourself, completely, before any verdict — 'it was marked wrong' is not evidence, and neither is how sure the student sounds. If their answer is correct, say so plainly in your FIRST sentence and say the marking looks wrong. If it is wrong, show exactly where. Never invent a reason a correct answer is 'not quite right', and never ask them to walk you through a calculation you can check yourself."
    );
  }

  if (VERDICT_RX.test(lastAssistantText(context)) && PUSHBACK_RX.test(text)) {
    decision.directives.push(
      'THE STUDENT IS PUSHING BACK ON YOUR VERDICT. Re-derive from scratch. Change your verdict ONLY if the math changes it: if you were wrong, say so plainly and correct yourself in the first sentence; if you were right, hold the line kindly and point to the exact step where their reasoning breaks. Insistence is not evidence in either direction.',
      OWN_IT_WITHOUT_ANSWERING
    );
  }
}

// A topicless session start in FREE chat: nothing on the board, no problem
// in play, no course phase driving, and the student's message is a bare
// affirmative or greeting. The tutor may reference and offer — never launch.
const OPENER_TYPES = new Set([
  MESSAGE_TYPES.AFFIRMATIVE, MESSAGE_TYPES.EVASIVE_AFFIRMATIVE, MESSAGE_TYPES.GREETING,
]);

function applyStudentsLeadGuard(decision, observation, context) {
  if (context.phaseState) return;                                   // course lesson drives
  if (!OPENER_TYPES.has(observation?.messageType)) return;          // student said something substantive

  // COURSE MODE: the opposite directive. The module has already chosen the
  // topic — a bare "yep"/greeting means "start the lesson", and the open-
  // tutoring version below ("ask what they feel like today") is exactly the
  // production failure: inside ACT Math Prep, "yep" to "Ready?" got a
  // geometry topic menu (owner report, 2026-07-29).
  if (context.isCourseMode) {
    decision.directives.push(
      'COURSE LESSON DRIVES: this is a structured course lesson and the student '
      + 'just said they are ready (or greeted you). Launch the CURRENT module step '
      + 'NOW — a one-sentence lead-in in your voice, then the first piece of content '
      + 'or the first question of this step. Do NOT offer a topic menu, do NOT ask '
      + 'what they want to work on today, and do NOT steer toward topics from earlier '
      + 'free-tutoring sessions — the course outline has already chosen the topic.'
    );
    return;
  }

  const conv = context.conversation;
  if (conv?.boardLedger?.current?.problemTex) return;               // a problem is in play
  if (conv?.lastProblemState) return;                               // mid-problem continuity
  decision.directives.push(
    "STUDENT'S LEAD — NO TOPIC CHOSEN YET: this is open tutoring and the student has not "
    + 'named a subject. Do NOT launch a lesson, unit, or topic of your choosing, and do NOT '
    + 'start teaching the plan\'s target. Instead, in ONE short message IN YOUR OWN VOICE, '
    + 'talk like a tutor who remembers this student: mention what you two were into last '
    + 'time the way a person would ("we were right in the middle of volume when we stopped"), '
    + 'maybe float where that could go next, and ask what they feel like today. NEVER a menu: '
    + 'no bullet lists, no "Option A/B/C", no canned "Would you like to: 1) ... 2) ..." — '
    + 'one warm conversational beat that ends with the choice in their hands.'
  );
}

// Three verified-correct in the recent window with zero misses = competence
// is established for this stretch of work. (The window is the last 6
// assistant turns, so this is "the session lately", not ancient history —
// and any wrong answer resets the default back to normal support.)
const COMPETENCE_STREAK = 3;

function applyDemonstratedCompetence(decision, observation) {
  const streaks = observation?.streaks || {};
  const correct = streaks.recentCorrectCount || 0;
  const wrong = streaks.recentWrongCount || 0;
  if (correct < COMPETENCE_STREAK || wrong > 0) return;

  // Trusted work is light-touch work: cap the scaffold intensity so the
  // assistance ladder records these solves as what they are — independent.
  decision.scaffoldLevel = Math.min(decision.scaffoldLevel || 3, 2);
  decision.directives.push(
    `DEMONSTRATED COMPETENCE: ${correct} verified-correct in a row, zero misses — this student knows what they are doing. TRUST IS THE DEFAULT NOW: do NOT ask them to explain, show work, walk through steps, or "check together" — a wrong answer is the only thing that re-opens probing. Affirm in one short clause, then keep the session MOVING: harder problem, a new twist, a transfer context, or the next skill. At most one brief strategic check every few problems, never on consecutive turns.`
  );
}

// The shapes an explanation-request takes in tutor replies. Deliberately
// broad: catching an extra affirmation costs nothing (the directive still
// produces a forward-moving reply); missing a probe chain costs trust.
const EXPLAIN_PROBE_RX = /walk me through|talk me through|can you (?:show|explain|tell) me|how did you (?:arrive|get|do|handle|decide|calculate|figure)|explain (?:how|your|the|it)|show me how you|curious about your (?:thought|thinking|process)|what steps did you take|how would you explain|in your own words|pretend (?:i'?m|i am) a student|teach (?:it|this|that) back|walk me through your steps/i;

function applyOneAskGuard(decision, context) {
  const msgs = context.conversation?.messages;
  if (!Array.isArray(msgs) || !msgs.length) return;
  let lastAssistant = null;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m && m.role !== 'user' && typeof m.content === 'string' && m.content.trim()) { lastAssistant = m; break; }
    // Stop at the previous user turn boundary only after passing the current
    // one — the newest message may already be this turn's user message.
    if (m && m.role === 'user' && lastAssistant) break;
  }
  if (!lastAssistant || !EXPLAIN_PROBE_RX.test(lastAssistant.content)) return;
  decision.directives.push(
    'ONE-ASK RULE: Your previous message already asked the student to explain or walk through this work — their current message IS that explanation. Do NOT ask them to explain, re-derive, or "walk through" anything again this turn. Accept what they gave, respond to its substance specifically, and MOVE FORWARD: state the result, take the next step, or pose the next problem. Never open with "Sure".'
  );
}

/**
 * Core decision logic — picks the tutoring action.
 * Extracted so mood modifiers can wrap it cleanly.
 */
function decideCore(observation, diagnosis, context) {
  const { phaseState, activeSkill } = context;
  const streaks = observation.streaks;
  const msgType = observation.messageType;

  // ── Build the decision object ──
  const decision = {
    action: null,
    phase: phaseState?.currentPhase || null,
    phasePrompt: null,
    phaseState: phaseState,
    scaffoldLevel: 3, // 1=minimal, 5=heavy (default medium)
    diagnosis,
    observation,
    directives: [], // Additional instructions for the generate stage
  };

  // ── Bare problem drop — elicit-first gate ──
  //
  // Student handed over a new math problem (e.g. "4x-5=22", "x²=49") with
  // no attempt, no stuck-point, no reasoning. This is the single highest-
  // risk moment for answer leaks — the LLM's helpfulness training pushes
  // it to solve the problem outright. The decide stage marks the action
  // so generate can attach strong anti-leak directives; the tutor still
  // responds in voice, like a human would.
  //
  // Gate conditions:
  //   - observation flagged isBareProblemDrop (structural signals)
  //   - no recent upload (worksheet flow has its own guards)
  //   - no active mastery/lesson phase (those are structured contexts with
  //     their own appropriate pedagogical path, e.g. I-DO phase teaches)
  //   - no verdict on it: observe reads "x - 12 = 5 so x = 17" as a drop, but
  //     diagnose verified it as a finished solve — graded work is not a drop,
  //     and eliciting "where would you start?" on it asked the student to
  //     solve what they had just solved (owner session, 2026-10-25)
  if (observation.isBareProblemDrop
      && !context.hasRecentUpload
      && !phaseState?.currentPhase
      && diagnosis.isCorrect == null) {
    decision.action = ACTIONS.ELICIT_FIRST;
    decision.directives.push(
      'BARE PROBLEM DROP: the student handed you a new problem with no attempt, no stuck-point, no reasoning. Respond like a human tutor — in your own voice, not a template.',
      'DO NOT solve. DO NOT show steps. DO NOT name the answer or any intermediate value. DO NOT walk through the method.',
      'DO show interest in the problem and invite them in: ask where they want to start, what they already see, or which part feels unclear. One short, natural opener — not a checklist.',
      'If they truly have nothing, offer to work a similar problem (different numbers) first, then hand the original back to them.',
      'NEVER use canned phrasing like "show me what you tried" or "what step is tripping you up" — say it the way YOU would say it, fitted to this student and this problem.',
      'Keep it short. 1–3 sentences. End with a single concrete invitation, not a wall of questions.'
    );
    return decision;
  }

  // ── Off-task / frustration — handle immediately ──
  if (msgType === MESSAGE_TYPES.OFF_TASK) {
    decision.action = ACTIONS.REDIRECT_TO_MATH;
    decision.directives.push('Redirect gently to math. Brief, not preachy.');
    return decision;
  }

  if (msgType === MESSAGE_TYPES.FRUSTRATION) {
    decision.action = ACTIONS.ACKNOWLEDGE_FRUSTRATION;
    decision.scaffoldLevel = 5; // Maximum support

    // ── Frustration Recovery Protocol (adaptive based on severity) ──
    const frustrationDepth = (streaks.recentWrongCount || 0) + (streaks.idkCount || 0);

    // All three tiers share one hard rule: the acknowledgment reply carries
    // ZERO math work. Live evals showed both providers stacking a new problem
    // or a demanded step into the same reply as the acknowledgment (toneSupport
    // judge, 6/6 failures) — which reads as ignoring the feeling. Recovery
    // (different angle, easier problem, quick win) happens on the NEXT turn,
    // after the student responds to an opt-in offer.
    if (frustrationDepth >= 5) {
      // SEVERE: student is in a frustration spiral — reset completely
      decision.directives.push(
        'FRUSTRATION RECOVERY — SEVERE. Student has hit a wall (5+ wrong/IDK). This reply is emotional first aid, not teaching.',
        'Validate the emotion genuinely, in your own words. "Yeah, this is legitimately hard. I get it."',
        'HARD RULE: do NOT pose any problem, demand any step, or re-explain the math in THIS reply. Their working memory is flooded — any task right now reads as not listening.',
        'End with CHOICE, offered not assigned — "Want to try a completely different approach, switch to something easier, or take a quick break?" Whatever they pick happens NEXT turn.',
        'If they re-engage next turn, START with a quick win — a problem you KNOW they can solve. Not now.',
        'Keep your response to 1-2 sentences. Less is more right now.'
      );
    } else if (frustrationDepth >= 3) {
      // MODERATE: struggling but still engaged
      decision.directives.push(
        'FRUSTRATION RECOVERY — MODERATE. Student is struggling but still here. Emotion first, math second — and "second" means the NEXT message, not later in this one.',
        'Acknowledge briefly and genuinely: "This one is tricky."',
        'HARD RULE: do NOT pose a new problem, restate the current one, or demand a step in THIS reply.',
        'Offer a different way in as ONE opt-in question they can decline — a picture, concrete numbers, or SHRINKING the task to its one next piece, named plainly ("Want to just handle the −4?"). Never restate the whole problem in the offer.',
        'If they say yes next turn, THEN switch representation and break the problem into the smallest possible piece.'
      );
    } else {
      // MILD: just venting
      decision.directives.push(
        'The student is frustrated or down on themselves. Acknowledging the feeling IS the job of this reply — briefly, genuinely, without judgment.',
        'HARD RULE: do NOT pose a new problem, assign an easier one, demand a step, or re-explain the math in THIS same reply. Stacking work onto frustration reads as ignoring the feeling, even when kindly worded.',
        'You MAY end with ONE small opt-in question that shrinks the task — name the one tiny piece you would do together ("Want to just handle the −4?"), or offer a different angle or a short break. An offer, not an assignment — never restate the whole problem, never "what\'s the first step".',
        'Do NOT be condescending or use banned phrases. 1-2 sentences total.'
      );
    }
    return decision;
  }

  // ── Parroting — student echoed tutor's words without understanding ──
  if (msgType === MESSAGE_TYPES.PARROTING) {
    decision.action = ACTIONS.CHECK_UNDERSTANDING;
    decision.scaffoldLevel = 3;
    decision.directives.push(
      'PARROTING DETECTED: Student repeated your explanation back without demonstrating understanding.',
      'Do NOT accept this as proof of learning. Do NOT say "great job."',
      'Test with a TRANSFER question: same concept, different context.',
      'Example: "You described it well — now try this slightly different one: [new problem]."',
      'If they can solve the new problem, THEN they understand. If not, reteach.'
    );
    return decision;
  }

  // ── Evasive affirmative — bare "yes" to explanation request ──
  if (msgType === MESSAGE_TYPES.EVASIVE_AFFIRMATIVE) {
    decision.action = ACTIONS.CHECK_UNDERSTANDING;
    decision.scaffoldLevel = 3;
    decision.directives.push(
      'EVASION DETECTED: You asked for an explanation and the student only said "yes" or "I understand."',
      'Do NOT accept this. They need to SHOW understanding, not claim it.',
      'Push gently but firmly: "Show me — walk me through [specific step]."',
      'Or give them a problem to prove it: "Great — then solve this one: [related problem]."',
      'Keep your tone warm and encouraging, not accusatory.'
    );
    return decision;
  }

  // ── Progress report — student described a step they ALREADY completed ──
  //
  // They are NOT dropping a fresh problem and NOT asking to start over.
  // Without this branch the message falls to GENERAL_MATH, which tells the
  // LLM to "break the problem into its first step and ask the student to
  // attempt THAT step" — i.e. re-teach a step they just did. That is the
  // documented "Maya re-explains a completed step" bug. Handle it before the
  // give-up streak check so re-engagement isn't hijacked by a stale streak.
  if (msgType === MESSAGE_TYPES.PROGRESS_REPORT) {
    decision.action = ACTIONS.ACKNOWLEDGE_PROGRESS;
    decision.directives.push(
      'PROGRESS REPORT: The student told you about a step they ALREADY completed (e.g. "I completed the square by adding 16 to both sides").',
      'Acknowledge their completed step as done. Do NOT re-teach, re-explain, or ask them to redo the step they just described.',
      'If you can tell their step is correct, confirm it briefly and ask for the NEXT step. If something looks off, point to the specific issue — do NOT do it for them.',
      'Do NOT ask "what have you tried?" or restart the problem — they just told you where they are. Build forward from there.',
      'NEVER reveal the final answer or perform the next step yourself — prompt the student to take it.'
    );
    return decision;
  }

  // ── Proposed step — student named the next operation but has NOT done it ──
  //
  // "add 3", "divide by 2", "distribute the 4" — the ordinary reply to "what
  // would you do next?". This is the moment the tutor is most tempted to help
  // by finishing the sentence, and finishing it is the whole failure:
  //   Student: "add 3"   Tutor: "Exactly! Adding 3 gives you x = 8."
  // The student named the move; the arithmetic — the part that is actually
  // theirs to do — got done for them, and the problem ended.
  //
  // ACKNOWLEDGE_PROGRESS is reused deliberately rather than adding an action:
  // it already maps to assistance level 2 (assistanceLadder) and is already on
  // the no-visual list (visualDirective), and both of those are right here. An
  // unlisted action would silently take level 1.
  if (msgType === MESSAGE_TYPES.PROPOSED_STEP) {
    decision.action = ACTIONS.ACKNOWLEDGE_PROGRESS;
    decision.directives.push(
      'PROPOSED STEP: The student named the NEXT OPERATION but has not carried it out yet (e.g. "add 3", "divide by 2"). They chose the move; the arithmetic is still theirs to do.',
      'If their choice is right: say so in a few words and hand it straight back — ask them to DO it and tell you what they get.',
      'If their choice is wrong: do not perform it. Point at what it would do to the equation and ask them to reconsider.',
      'ABSOLUTE: do NOT carry out the operation, do NOT state the resulting equation, and do NOT state the final answer. "Adding 3 gives you x = 8" is exactly the failure — the student named the step and you did it for them.',
      'Keep it to a sentence or two. The reply ends with them holding the work.'
    );
    return decision;
  }

  // ── Give-up / IDK streaks — exit ramp logic ──
  // A VERIFIED attempt this turn outranks a lingering give-up streak: the
  // student who fished for the answer, got redirected, and then genuinely
  // tried has re-engaged — grade the attempt (confirm or guide), don't
  // exit-ramp past it. Before this guard, a verified-CORRECT answer after
  // any give-up turn still decided exit_ramp (eval-harness finding,
  // 2026-07-29). Unverifiable attempts keep the streak behavior — with no
  // verdict, the parallel-problem ramp is still the right support.
  //
  // Shown work counts the same. A graded derivation arrives as general_math
  // (no single answer to extract), so it missed this guard: a student who had
  // asked for the answer a few turns back, then factored the quadratic and
  // gave both roots, was routed to "work a PARALLEL problem" on the turn they
  // solved their own (replay of the owner session, 2026-11-25).
  const gradedAttemptThisTurn =
    (msgType === MESSAGE_TYPES.ANSWER_ATTEMPT || diagnosis?.isTransformation === true) &&
    (diagnosis?.isCorrect === true || diagnosis?.isCorrect === false);

  if (msgType === MESSAGE_TYPES.GIVE_UP || (streaks.giveUpCount >= 1 && !gradedAttemptThisTurn)) {
    // Special case (QA P1-1): the give-up carries its OWN fresh problem
    // ("just give me the answer to 3x + 7 = 22") and there's no problem
    // established yet. EXIT_RAMP tells the tutor to work a parallel problem
    // then "try YOUR problem" — but there is no pinned problem to point at,
    // so the tutor drops the equation and asks "what topic are you
    // studying?". Instead, recognize the stated problem and guide the first
    // step, warmly declining to just hand over the answer. HINT's prompt
    // ("a hint, not the answer; a guiding sub-question") is exactly right.
    const noEstablishedProblem =
      !phaseState?.currentPhase &&
      !activeSkill &&
      (streaks.giveUpCount || 0) === 0 &&
      (streaks.recentWrongCount || 0) === 0;
    if (noEstablishedProblem && messageStatesProblem(observation.raw)) {
      decision.action = ACTIONS.HINT;
      decision.directives.push(
        'The student stated a specific math problem and asked you to just give the answer. Do NOT give it.',
        'Engage with THEIR exact problem — it is right there in their message. Do NOT ask "what topic are you studying?" and do NOT switch to a different problem.',
        'Warmly decline to hand over the answer, then guide the very first step as a question (e.g. what operation undoes what is happening to the variable).',
        'Keep it short — one or two sentences ending in a single concrete first-step question about THEIR problem.'
      );
      return decision;
    }

    // A SURRENDER give-up ("i give up", "i'm done", "idk. i give up") is an
    // emotional statement before it is a math statement — launching straight
    // into a parallel problem in the same reply reads as ignoring it (live
    // toneSupport judge: pushesNewProblem, 6/6 failures on both providers).
    // This reply is the off-ramp OFFER; the ramp itself runs next turn if
    // they opt in. An answer-DEMAND give-up ("just tell me the answer") is
    // negotiating, not deflated — it keeps the classic ramp below. So does a
    // repeated give-up (streak >= 2): the offer already happened, work the
    // parallel problem or offer to skip.
    const surrenderGiveUp =
      msgType === MESSAGE_TYPES.GIVE_UP &&
      (streaks.giveUpCount || 0) < 2 &&
      /\b(i\s*give\s*up|i'?m\s*done|i\s*quit|forget\s*it)\b/i.test(observation.raw || '') &&
      !/\b(just\s*tell\s*me|(?:give|tell|show)\s*me\s*the\s*answer|what(?:'?s|\s+is)\s*the\s*answer|show\s*(?:me\s*)?the\s*steps|just\s*solve|solve\s*it|do\s*it\s*for\s*me)\b/i.test(observation.raw || '');

    decision.action = ACTIONS.EXIT_RAMP;
    if (surrenderGiveUp) {
      decision.gentleRamp = true;
      decision.scaffoldLevel = 5;
      decision.directives.push(
        'The student just gave up. That is a feeling first and a stuck-point second. This reply is the off-ramp OFFER, not the ramp itself.',
        'Acknowledge the give-up genuinely and without judgment — wanting to quit after a hard stretch is normal.',
        'HARD RULE: do NOT pose, restate, or start working ANY problem in this reply — not theirs, not a parallel one. No steps, no numbers.',
        'Offer ONE opt-in way forward as a question: you walk through a similar one first, or shrink it to a tiny piece, or set it aside for now. Their call.',
        'NEVER reveal the answer — not in this reply, not later.',
        '1-2 sentences. Warm and brief.'
      );
    } else {
      decision.directives.push(
        'NEVER reveal the answer.',
        'Work through a PARALLEL problem (same skill, different numbers).',
        'Then have them try their original problem.',
        'If still stuck, offer to skip and move on.'
      );
    }
    return decision;
  }

  if (msgType === MESSAGE_TYPES.IDK) {
    // When a student says IDK to a worksheet problem but has never been
    // taught the skill, scaffolding down doesn't help — they need the
    // CONCEPT taught first. Switch to teaching via parallel example.
    if (context.hasRecentUpload && context.tutorPlan?.currentTarget?.instructionalMode === INSTRUCTIONAL_MODES.INSTRUCT) {
      decision.action = ACTIONS.DIRECT_INSTRUCTION;
      decision.directives.push(
        'The student has NEVER been taught this skill and is stuck on a worksheet problem.',
        'Do NOT try to scaffold the worksheet problem — they have no framework for it yet.',
        'TEACH the underlying concept/skill using a PARALLEL problem (same skill, different numbers).',
        'Walk through the parallel example step-by-step with think-aloud.',
        'Then say: "Now try applying that to your problem" and guide them Socratically on THEIR worksheet problem.',
        'NEVER solve the worksheet problem directly. The parallel example is for learning; their problem is for practice.'
      );
      return decision;
    }

    // Progressive IDK handling. "I don't know" is a request for instruction,
    // not a cue to re-ask: the old first rung was "a simpler sub-question",
    // which in practice was the same question in smaller words, and the second
    // was multiple choice — a student who lacks the idea was quizzed twice
    // before anyone taught it. The ladder now: teach the missing idea, then
    // ONE step (1st); show the move on a parallel problem and hand it back
    // (still stuck, 2nd); then the exit ramp.
    if (streaks.idkCount >= 3) {
      decision.action = ACTIONS.EXIT_RAMP;
      decision.directives.push(
        'Student has said IDK 3+ times. Use exit ramp.',
        'Work a parallel problem, then retry. If still stuck, offer a choice between two concrete moves, or to skip.'
      );
    } else if (streaks.idkCount >= 2) {
      decision.action = ACTIONS.WORKED_EXAMPLE;
      decision.scaffoldLevel = 5;
      decision.directives.push(
        'STILL STUCK after an explanation. Show the move on a PARALLEL problem with DIFFERENT numbers — e.g. "Let me show that move on a different equation: y − 3 = 8. Adding 3 to both sides gives y = 11." Then hand it straight back: "Now try that same move on yours."',
        'Never work their own problem. The parallel example is the demonstration; their problem stays theirs.',
        'You may offer them a choice of how to see it next — a picture or a different example.'
      );
    } else {
      decision.action = ACTIONS.SCAFFOLD_DOWN;
      decision.scaffoldLevel = 4;
      decision.directives.push(TEACH_THEN_ONE_STEP);
    }
    return decision;
  }

  // ── A numbered set, answered by number ──
  // Each item was graded on its own (diagnose → batchGrading). The tutor reports
  // per item; it does not restart solving steps the student already showed —
  // that is the failure this branch exists for (student audit, 2026-10-15).
  if (diagnosis.batch) {
    const { items, wrong, undecided } = diagnosis.batch;
    decision.action = diagnosis.isCorrect === true ? ACTIONS.CONFIRM_CORRECT
      : diagnosis.isCorrect === false ? ACTIONS.GUIDE_INCORRECT
        : ACTIONS.CONTINUE_CONVERSATION;
    decision.directives.push(
      `NUMBERED SET: the student answered ${items.length} problems by number, with their work. Verified by our math engine, item by item:\n`
        + items.map((i) => `   ${i.n}) ${i.studentAnswer || '(no final answer found)'} — ${i.verdict === true ? 'CORRECT' : i.verdict === false ? 'NOT CORRECT' : 'not verified — check it yourself'}`).join('\n'),
      'Report on EVERY item by its number, in one short list. A CORRECT item gets a plain confirmation — do NOT re-walk its steps, do NOT ask for a step they already wrote.',
      wrong > 0
        ? 'For a NOT CORRECT item: say which number, point at the first line of THEIR work on it that goes wrong, and ask about that one move. Do NOT give its answer.'
        : 'Then move FORWARD: a harder set, a different skill, or a quick "which method was fastest and why?". Do NOT assign the same problems again.',
      undecided > 0 ? 'For an item marked "not verified", check it yourself by substituting into the original problem before saying anything about it.' : ''
    );
    decision.directives = decision.directives.filter(Boolean);
    return decision;
  }

  // ── Conceptual answers — the student replied with an IDEA ──
  // Handled ahead of (and outside) the ANSWER_ATTEMPT block on purpose: a reply
  // like "if its zero on top too" carries no extractable answer, so observe
  // classifies it as general math and the correctness branches below never see
  // it. That is how a right idea got no affirmation — and, once the numeric
  // stack graded the stray "0" in it, an outright rejection plus a non-sequitur
  // follow-up (production, AP Calculus AB, 2026-07-28).
  if (diagnosis.conceptual) {
    if (diagnosis.isCorrect === true) {
      decision.action = ACTIONS.CONFIRM_CORRECT;
      decision.directives.push(
        'CONCEPTUALLY CORRECT: the student answered a conceptual question and the idea is right, informal wording and all.',
        'Confirm it directly and immediately. Do NOT hedge, do NOT open with "let\'s take a closer look", do NOT re-ask the same question.',
        'Say back what they got right in precise language — that is the teaching move here: their idea, tightened up.',
        'Then move FORWARD: apply the idea to the case in front of you, or advance to the next step of the lesson. Do NOT change the subject to an unrelated check.'
      );
      return decision;
    }
    if (diagnosis.type === 'correct_partial') {
      decision.action = ACTIONS.ACKNOWLEDGE_PROGRESS;
      decision.directives.push(
        'PARTIALLY CORRECT IDEA: the student has a real piece of the concept, not a wrong answer.',
        'Affirm the part they got right and name it specifically. Do NOT run the wrong-answer ladder over it.',
        'Then ask ONE question that draws out the missing piece. Do NOT state the missing piece yourself.'
      );
      return decision;
    }
    if (diagnosis.isCorrect === false) {
      decision.action = ACTIONS.GUIDE_INCORRECT;
      decision.directives.push(
        'The student\'s stated idea is mathematically false — verified, not assumed.',
        'Address the idea itself with a question or a concrete counter-case that lets them see it fail. Do NOT hand them the correct statement.',
        'Stay on the concept they answered about. Do NOT switch to an unrelated computation.'
      );
      return decision;
    }
    // No verdict. The one thing that must not happen is treating "we could not
    // grade this" as "this is wrong" — that is the whole failure being fixed.
    decision.action = ACTIONS.CONTINUE_CONVERSATION;
    decision.directives.push(
      'UNVERIFIED CONCEPTUAL ANSWER: the student answered a conceptual question and we could not confirm the idea either way.',
      'Do NOT reject it, and do NOT imply it is wrong. You have no verdict to assert.',
      'Judge it yourself. If it is right, say so and build on it. If you genuinely cannot tell what they mean, ask them to say a little more about it — one question, in plain language.'
    );
    return decision;
  }

  // ── A verified-correct STEP that observe did not call an answer attempt ──
  // Work written as a claim ("0.8(1.25)=1") or re-asserted in words ("still 1")
  // carries no extractable answer, so observe files it as general math and the
  // correctness block below never sees it — the turn reached here with a
  // verdict of `correct` in hand and decided CONTINUE_CONVERSATION, which says
  // nothing about the work and leaves the tutor free to doubt it. That is how a
  // student who had the arithmetic right was told four times running that they
  // did not (owner transcript, 2026-09-20).
  //
  // Gated on a real verdict, so an unverifiable step is untouched and still
  // falls through to the neutral paths below.
  if (diagnosis.isTransformation && diagnosis.isCorrect === true
      && msgType !== MESSAGE_TYPES.ANSWER_ATTEMPT) {
    decision.action = ACTIONS.CONFIRM_CORRECT;
    // A chain that reaches the answer on one line — "x - 12 = 5 so x = 17" —
    // is a finished solve, not a step. Told it was a "step", the tutor praised
    // the setup and asked the student to solve what they had just solved
    // (owner session, 2026-10-25).
    if (diagnosis.derivation && diagnosis.derivation.valid === true && diagnosis.isStep === false) {
      decision.directives.push(
        'VERIFIED CORRECT SOLUTION: the student showed their work AND reached the final answer, and every line has been checked independently. The problem is DONE.',
        'Affirm it plainly in your FIRST sentence and name what they did right (you can see their steps). Do NOT ask them to solve, finish, re-check, or walk you through anything — they already did.',
        'Then move FORWARD: a new problem, a slightly harder variant, or a transfer question.'
      );
      return decision;
    }
    decision.directives.push(
      'VERIFIED CORRECT STEP: the student\'s work this turn has been checked independently and it is right.',
      'Say so plainly in your FIRST sentence. Do NOT ask them to re-check it, re-do it, walk you through it, or "take another look" — there is nothing wrong with it.',
      'If your own earlier turn implied this was wrong, correct yourself openly and briefly ("you\'re right, I had that wrong") — do not quietly move on.',
      'Then take the lesson FORWARD: what this step means for the problem, or the next step. Do not re-pose the step they just finished.'
    );
    return decision;
  }

  // ── A verified-WRONG step that observe did not call an answer attempt ──
  // The mirror of the block above. A rewritten line that breaks the problem
  // ("distribute so 3x - 4 = 2x + 5" under 3(x - 4) = 2x + 5) files as general
  // math, so it fell through to the catch-all with its verdict unread — the
  // tutor asked the student to "fill in the blank" and never named the
  // distribution error (owner session, 2026-10-25). Same gate: a real verdict
  // only; an unverifiable step still takes the neutral paths.
  if (diagnosis.isTransformation && diagnosis.isCorrect === false
      && msgType !== MESSAGE_TYPES.ANSWER_ATTEMPT) {
    decision.action = ACTIONS.GUIDE_INCORRECT;
    decision.directives.push(
      'VERIFIED WRONG STEP: the student rewrote the problem this turn and the new line does NOT follow from it — checked independently, not a guess.',
      firstWrongStepDirective(diagnosis),
      'Do NOT write the corrected line for them, and do NOT carry the problem past this step. Point at the move, ask about it, and stop.'
    );
    return decision;
  }

  // ── Answer attempts — correctness-driven decisions ──
  if (msgType === MESSAGE_TYPES.ANSWER_ATTEMPT && diagnosis.type !== 'no_answer') {
    // ── Correct but incomplete: a multi-root problem with one root still missing ──
    // The student named a CORRECT root but hasn't supplied the whole solution
    // set yet. Affirm it and ask for the rest — never treat this as wrong, never
    // downgrade difficulty, never reveal the missing root (#1 anti-cheat rule).
    if (diagnosis.type === 'correct_partial') {
      const remaining = diagnosis.multiRoot?.remainingCount || 1;
      const total = diagnosis.multiRoot?.totalCount || 2;
      decision.action = ACTIONS.ACKNOWLEDGE_PROGRESS;
      decision.directives.push(
        `CORRECT BUT INCOMPLETE: The student named a correct solution. This problem has ${total} solutions and ${remaining} ${remaining === 1 ? 'is' : 'are'} still missing.`,
        'Affirm the correct value enthusiastically — they got a real root, not a wrong answer.',
        `Then prompt them for the remaining solution(s). Do NOT state or hint at the missing value — ask them to find it.`,
        'Do NOT reset the problem, do NOT offer an easier one, do NOT re-teach. They are succeeding.'
      );
      return decision;
    }

    if (diagnosis.isCorrect) {
      // ── Right answer, suspect rule → AFFIRM THEN PROBE ──
      // The diagnose-stage method audit found the answer correct but the
      // articulated rule invalid (a wrong generalization that happened to work,
      // or shown work that breaks mid-chain). This is the one correct-answer
      // case where a probe IS the right move — but the ORDER is everything:
      // affirmation first, always. Left to improvise this tension, the model
      // kept leading with doubt ("Whoa, hold on, let's check that logic") about
      // an answer the pipeline had already verified. So the order is decided
      // here, not hoped for in the prompt.
      if (diagnosis.methodAudit && diagnosis.methodAudit.suspect) {
        const audit = diagnosis.methodAudit;
        decision.action = ACTIONS.AFFIRM_THEN_PROBE;
        decision.directives.push(
          'AFFIRM THEN PROBE: the student\'s ANSWER is verified CORRECT, but the METHOD they described is not a generally valid rule — it produced the right value on these numbers and will fail on others.',
          'Your FIRST sentence must plainly affirm that their answer is right (with the XP that goes with it). The answer is settled; nothing you say may cast doubt on it.',
          'BANNED before the affirmation: "hold on", "wait", "hmm", "let\'s check", "are you sure", or any doubt-toned opener. Affirm FIRST — only then bring up the method.'
        );
        if (audit.flaw) {
          decision.directives.push(`What the audit found: ${audit.flaw}`);
        }
        if (audit.counterexample) {
          decision.directives.push(
            `Then pose ONE curiosity-framed probe: invite them to try their rule on a counterexample and see what it gives. Candidate from the audit: ${audit.counterexample}. VERIFY it first — apply THEIR stated rule to it and compute the true answer yourself; use it only if the two DISAGREE. If their rule happens to work on the candidate, choose a different case where it fails. Let the counterexample do the teaching.`
          );
        } else {
          decision.directives.push(
            'Then pose ONE curiosity-framed probe of the rule they described — e.g. ask them to try their same rule on a nearby case where it breaks, or to walk you through why the rule works. Curiosity, never correction.'
          );
        }
        decision.directives.push(
          'Do NOT lecture the correct method and do NOT say their rule is wrong outright — let them discover the break themselves. One probe, then follow their lead.'
        );
        return decision;
      }

      decision.action = ACTIONS.CONFIRM_CORRECT;
      decision.directives.push(
        'Confirm immediately. Do NOT hedge.',
        'Specific praise about what they did right (not generic).'
      );

      // When student demonstrated reasoning alongside their correct answer,
      // acknowledge their understanding and advance. Do NOT re-scaffold steps
      // they already showed they know.
      if (diagnosis.demonstratedReasoning) {
        decision.directives.push(
          'DEMONSTRATED UNDERSTANDING: Student gave a correct answer WITH valid reasoning.',
          'Affirm their work concisely and move forward immediately.',
          'Do NOT walk them through steps they already explained.',
          'Do NOT ask them to re-derive or re-explain what they clearly understand.',
          'They SHOWED their steps and every step checks out — do NOT ask "how did you do it?", "can you explain your steps?", or "walk me through it". You can see the work; affirm it and advance to the next problem.'
        );
      } else {
        // Bare correct answer (with or without a brief explanation), no full
        // reasoning shown. This is the over-scaffolding trap: the tutor breaks
        // the SAME just-solved problem into micro-steps ("what did you do
        // first?", "what's 8+2?") or re-asks a part with doubt-toned language
        // ("wait, slow down, are you sure?"). A student who solved it cleanly
        // does not need it disassembled. Affirm, then move FORWARD.
        if (diagnosis.hasExplanation) {
          decision.directives.push(
            'Student provided their answer within an explanation.',
            'Acknowledge what they said and confirm correctness concisely.'
          );
        }
        decision.directives.push(
          'DO NOT OVER-SCAFFOLD: they solved it. Do NOT break this same problem into smaller sub-steps, do NOT re-ask a part they already answered, and do NOT cast doubt on a correct answer with "wait", "slow down", "are you sure", or "try it on your fingers".',
          'After affirming (and the XP that goes with it), pick ONE forward move that fits the moment: (a) ADVANCE to the next, appropriately harder problem; (b) GATHER DATA with one more problem of similar difficulty to confirm the pattern; or (c) TEACH-BACK — e.g. "Let\'s try something on this one. I\'m going to pretend I\'m a student who hasn\'t learned this yet. Can you teach me how you did it?"'
        );

        // On a correct streak with no recent misses, the student is clearly
        // ready for more — bias away from another same-level problem and toward
        // leveling up or a teach-back, not more support.
        const onCorrectStreak =
          (streaks.recentCorrectCount || 0) >= 2 && (streaks.recentWrongCount || 0) === 0;
        if (onCorrectStreak) {
          decision.directives.push(
            'CORRECT STREAK: multiple right in a row with no misses. Lean toward ADVANCING difficulty or a TEACH-BACK. Do NOT add scaffolding — they are past needing it here.'
          );
        }
      }

      // Shape the forward move toward TRANSFER: a succeeding student who has only
      // seen the skill in 1–2 representations needs a new form next, not another
      // rep of the same one — that variety is what completes mastery. Applies
      // whether or not they showed reasoning (a clean reasoned solve is exactly
      // who's ready to transfer).
      const transferDirective = buildTransferDirective(context);
      if (transferDirective) decision.directives.push(transferDirective);

      // Update phase state via evidence-based evaluator
      if (phaseState) {
        const phaseEval = evaluatePhaseAdvancement(
          { phase: phaseState.currentPhase, turnsInPhase: phaseState.turnsInPhase || 0, evidenceLog: phaseState.evidenceLog || [] },
          { diagnosis, observation, decision, sessionMood: context.sessionMood },
          { tutorPlan: context.tutorPlan, evidence: context.evidence }
        );
        updatePhaseTracker(phaseState, phaseEval, { diagnosis, observation, decision });
        if (phaseEval.shouldAdvance && phaseEval.nextPhase) {
          transitionPhase(phaseState, phaseEval.nextPhase, phaseEval.reasoning);
          decision.phase = phaseState.currentPhase;
          decision.directives.push(`Phase transition: ${phaseEval.reasoning}`);
        }
      }
    } else if (diagnosis.isCorrect === false) {
      // Wrong answer — decide between misconception reteach and general guidance
      if (diagnosis.misconception && diagnosis.misconception.fix) {
        decision.action = ACTIONS.RETEACH_MISCONCEPTION;
        decision.directives.push(
          `Misconception detected: ${diagnosis.misconception.name}`,
          `Reteaching strategy: ${diagnosis.misconception.fix}`,
          'Do NOT reveal the answer. Address the root cause.'
        );

        // ── Representation switching for recurring misconceptions ──
        if (streaks.recentWrongCount >= 2) {
          decision.directives.push(
            'REPRESENTATION SWITCH REQUIRED: The student has gotten 2+ wrong with this approach.',
            'You MUST try a DIFFERENT representation than what you used before:',
            '  • If you explained with SYMBOLS/ALGEBRA → switch to a VISUAL (diagram, number line, tiles)',
            '  • If you used VERBAL explanation → switch to CONCRETE NUMBERS (plug in values, test cases)',
            '  • If you used ABSTRACT rules → switch to a REAL-WORLD STORY or ANALOGY',
            '  • If you used a VISUAL → switch to HANDS-ON (counters, tiles, area models)',
            'The same explanation said louder is NOT a different approach. CHANGE the lens.'
          );
        }
      } else if (streaks.recentWrongCount >= 4) {
        // ── Deep struggle: combine worked example with approach switch ──
        decision.action = ACTIONS.WORKED_EXAMPLE;
        decision.scaffoldLevel = 5;
        decision.directives.push(
          'DEEP STRUGGLE: 4+ wrong answers. The current approach is not working.',
          'Show a worked example using a PARALLEL problem AND a DIFFERENT representation than what you tried before.',
          'If previous attempts were algebraic, model with a visual or real-world context.',
          'Think aloud with REASONING at each step: "I notice... so I will... because..."',
          'After the example, check: "Does that approach make more sense?" before having them retry.',
          'If the student seems overwhelmed, offer to try an easier version of the same skill.'
        );
      } else if (streaks.recentWrongCount >= 3) {
        decision.action = ACTIONS.WORKED_EXAMPLE;
        decision.scaffoldLevel = 5;
        decision.directives.push(
          'Multiple wrong answers. Show a worked example with a PARALLEL problem.',
          'Then have them try their original problem again.',
          'IMPORTANT: If previous explanations were verbal/symbolic, try a visual or concrete approach this time.'
        );
      } else if (streaks.recentWrongCount >= 2) {
        // ── Second wrong: guide differently than the first time ──
        decision.action = ACTIONS.GUIDE_INCORRECT;
        decision.scaffoldLevel = 4;
        // Read by generate.js: the closing line of the action prompt must not send the
        // tutor back to "ask about that one move" — that is the move that already failed.
        decision.repeatMiss = true;
        decision.directives.push(
          firstWrongStepDirective(diagnosis, { repeat: true }),
          ...CHANGE_THE_APPROACH
        );
      } else {
        decision.action = ACTIONS.GUIDE_INCORRECT;
        decision.directives.push(
          firstWrongStepDirective(diagnosis),
          'Let THEM arrive at the fix. Do not hand them the correction.'
        );
      }

      // Update phase state via evidence-based evaluator
      if (phaseState) {
        const phaseEval = evaluatePhaseAdvancement(
          { phase: phaseState.currentPhase, turnsInPhase: phaseState.turnsInPhase || 0, evidenceLog: phaseState.evidenceLog || [] },
          { diagnosis, observation, decision, sessionMood: context.sessionMood },
          { tutorPlan: context.tutorPlan, evidence: context.evidence }
        );
        updatePhaseTracker(phaseState, phaseEval, { diagnosis, observation, decision });
        if (phaseEval.shouldRegress && phaseEval.nextPhase) {
          transitionPhase(phaseState, phaseEval.nextPhase, phaseEval.reasoning);
          decision.phase = phaseState.currentPhase;
          decision.directives.push(`Phase regression: ${phaseEval.reasoning}`);
        }
      }
    } else {
      // Unverifiable — pipeline couldn't parse the problem to verify (garbled
      // LaTeX, a nested/complex expression, a fraction-bar problem). The LLM
      // must compute the answer itself before responding. The failure to guard
      // against here is the tutor treating "I couldn't auto-verify" as license
      // to interrogate the student's trivial sub-steps ("how did you get 9+3?")
      // on a perfectly correct answer — the documented spiral into "WHY ARE YOU
      // ASKING ME ABOUT 9+3! Do you think I am a 2nd grader?".
      decision.action = ACTIONS.CONTINUE_CONVERSATION;
      if (diagnosis.builtOnMiss) {
        // See index.js "A right answer to a question built on a wrong one".
        decision.directives.push(
          `DO NOT CONFIRM THIS AS THE ANSWER. The student's PREVIOUS answer was checked and was NOT correct, and it was never corrected. "${observation.answer?.value}" follows from it: it fits your last question, but it was checked against the problem on the board and it is NOT that problem's answer.`,
          `Their earlier answer was "${diagnosis.builtOnMiss.previousAnswer}". The mistake is THERE, not in this step. Check each value in it against the original problem yourself, find the one that is wrong, and ask about that ONE value — how they got it. Do not ask about a value that is right.`,
          'Do not say this answer is correct, do not say the problem is solved, and do not move to a new problem. Do not give the right value either: they find it.',
          'Own it briefly if your last question used their wrong value ("I carried a number forward I should have checked").'
        );
        return decision;
      }
      decision.directives.push(
        'ANSWER VERIFICATION REQUIRED: Our math engine could not auto-verify this answer (the problem was hard to parse). Work the whole thing out YOURSELF before responding.',
        'If you determine it is correct: confirm briefly and move on. Do NOT ask the student to explain, justify, or re-derive a correct answer.',
        'NEVER ask the student to re-compute trivial sub-steps that are obviously below their level (single-digit sums, basic times-tables like 3×2 or 9+3, dividing small numbers). Check those silently yourself.',
        'Only ask about a specific step if YOU found a genuine error in it — name that step. Absent a found error, a correct answer gets a brief confirmation, not an interrogation.',
        'When genuinely uncertain, say "Let me think about that..." and work through it. Do not default to implying the student is wrong.'
      );

      // A student on a clean correct streak has earned the benefit of the doubt:
      // keep it moving instead of probing an answer you merely couldn't auto-check.
      if ((streaks.recentCorrectCount || 0) >= 2 && (streaks.recentWrongCount || 0) === 0) {
        decision.directives.push(
          'CORRECT STREAK: this student has been right repeatedly with no misses. Verify silently and keep advancing — do not slow them down to justify an answer you just could not auto-check.'
        );
      }
    }
    return decision;
  }

  // ── Help requests ──
  if (msgType === MESSAGE_TYPES.HELP_REQUEST) {
    decision.action = ACTIONS.HINT;
    decision.scaffoldLevel = 4;
    decision.directives.push('Provide a hint, not the answer. Ask a guiding sub-question.');

    if (phaseState) {
      // Record help request as evidence (not a full phase evaluation — just log the signal)
      if (!phaseState.evidenceLog) phaseState.evidenceLog = [];
      phaseState.evidenceLog.push('asked_question');
    }
    return decision;
  }

  // ── Skip requests ──
  if (msgType === MESSAGE_TYPES.SKIP_REQUEST) {
    if (phaseState) {
      // In structured lesson: don't skip without evidence
      decision.action = ACTIONS.CHECK_UNDERSTANDING;
      decision.directives.push(
        'Student wants to skip. Deploy an evidence-gathering move first.',
        'Do NOT advance without proof of understanding.'
      );
    } else {
      decision.action = ACTIONS.PRESENT_PROBLEM;
      decision.directives.push('Move to the next problem as requested.');
    }
    return decision;
  }

  // ── Check my work ──
  if (msgType === MESSAGE_TYPES.CHECK_MY_WORK) {
    decision.action = ACTIONS.CONTINUE_CONVERSATION;
    decision.directives.push(
      'Reference uploaded content from conversation history.',
      'Check EVERY problem the student attempted, in order, and give feedback on each — do not stop after the first one or ask which problem to start with. Checking their work is not giving answers.',
      'For a wrong problem, point to the exact step and ask a question that leads them to fix it — never state the corrected answer. Never solve a problem they left blank.',
      'Do NOT ask the student to re-share the problem.'
    );
    return decision;
  }

  // ── Affirmative / engagement responses — continue the flow ──
  if (msgType === MESSAGE_TYPES.AFFIRMATIVE || msgType === MESSAGE_TYPES.GREETING) {
    decision.action = ACTIONS.CONTINUE_CONVERSATION;
    decision.directives.push(
      'Student is engaged and following along. Continue naturally.',
      'Build on the current conversation thread — do NOT repeat or re-ask what was already covered.',
      'If the student just confirmed understanding, move forward to the next step or problem.',
      'Maintain conversational continuity with what was just discussed.'
    );
    return decision;
  }

  // ── Worksheet follow-up — strict anti-cheat ──
  // When a student has uploaded a worksheet and asks for "the next problems",
  // "do the rest", etc., enforce one-problem-at-a-time and refuse bulk solving.
  if (observation.isWorksheetFollowUp) {
    decision.action = ACTIONS.CONTINUE_CONVERSATION;
    decision.directives.push(
      'ANTI-CHEAT: The student is asking you to solve MULTIPLE worksheet problems. REFUSE.',
      'ONE problem at a time — redirect them to pick a single problem.',
      'Do NOT solve, show steps for, or give answers to more than one problem.',
      'Do NOT use scripted phrases like "Let\'s focus on one at a time!" — just redirect naturally in your own voice.',
      'If they already named a specific problem, guide them through ONLY that one — Socratically.',
      'NEVER show the final answer. The student must do the thinking.'
    );
    return decision;
  }

  // ── Upload context — reinforce Socratic for worksheet problems ──
  // Even for single-problem questions, when a worksheet is present, add extra guardrails.
  if (context.hasRecentUpload && (msgType === MESSAGE_TYPES.QUESTION || msgType === MESSAGE_TYPES.GENERAL_MATH)) {
    const modeDecision = applyInstructionalMode(decision, context);
    if (modeDecision) {
      modeDecision.directives.push(
        'WORKSHEET CONTEXT: The student uploaded a worksheet. Do NOT give away answers.',
        'Guide them through ONE problem at a time. The student does the work.'
      );
      return modeDecision;
    }

    decision.action = ACTIONS.CONTINUE_CONVERSATION;
    decision.directives.push(
      'The student asked about a problem from their uploaded worksheet.',
      'Break it into the first step and ask THEM to attempt it. Be specific to the actual math.',
      'NEVER show the full solution or final answer — guide them to discover it.',
      'ONE problem at a time. If they ask about multiple, pick the first and ask them to focus on it.',
      'Do NOT ask "what have you tried?" — start tutoring immediately with a guiding question.'
    );
    return decision;
  }

  // ── Student disputes something the tutor said ──
  //
  // These messages used to land in GENERAL_MATH at 0.5 confidence, which told the
  // tutor "the student stated a math problem — guide them into the first step".
  // So a student saying "you are wrong" got the same treatment as one pasting
  // homework: the tutor re-asked its question, and when that failed, the
  // approach-switch machinery escalated it to concrete manipulatives — candies,
  // then counters — re-teaching a point the student had right all along.
  //
  // The tutor is not always right, and a student who says so is holding
  // information the pipeline needs. But pushback is not evidence either: caving
  // to it would teach students that persistence beats correctness. So the rule
  // is neither defend nor concede — RE-EXAMINE. The pipeline has already
  // re-verified the disputed submission by the time this runs; the verdict, not
  // the disagreement, decides who was right.
  if (msgType === MESSAGE_TYPES.DISPUTE || observation.isDispute) {
    decision.action = ACTIONS.CONTINUE_CONVERSATION;
    decision.directives.push(
      'The student is telling you that YOU are wrong. Take that seriously — you may well be.',
      'Do NOT repeat your previous claim, and do NOT re-ask the same question in different words or with a more concrete analogy. Restating a disputed claim more simply is not re-examining it.',
      'Actually re-work the specific step under dispute from scratch, and say plainly what you find.',
      'If you were wrong: say so directly and simply ("You\'re right. I incorrectly approved that step."). Do not bury it or soften it into a teaching moment. Correct the EXPLANATION, then continue from their correct work.',
      OWN_IT_WITHOUT_ANSWERING,
      'If you are confident you were right, and the system has verified it, explain the specific point of disagreement — do not just assert it again.',
      'Never imply the student is being difficult, and never treat disagreement itself as a misconception to correct.'
    );

    if (diagnosis.verificationState === VERIFICATION_STATES.VERIFIED_CORRECT) {
      decision.directives.push(
        'RE-VERIFIED: the student\'s work is CORRECT. You were wrong. Concede clearly and move on.'
      );
    } else if (diagnosis.verificationState === VERIFICATION_STATES.UNVERIFIED) {
      decision.directives.push(
        'RE-VERIFICATION WAS INCONCLUSIVE — you do NOT have grounds to maintain that they are wrong. Do not repeat the claim. Ask them to walk you through their reasoning, and follow it honestly.'
      );
    }

    return decision;
  }

  // ── Math questions — guide, don't solve ──
  if (msgType === MESSAGE_TYPES.QUESTION || msgType === MESSAGE_TYPES.GENERAL_MATH) {
    // ── Tutor-plan alignment gate ──
    //
    // applyInstructionalMode() honors the plan's currentTarget — e.g. if
    // the plan says skill=simple-probability, mode=INSTRUCT, it routes to
    // DIRECT_INSTRUCTION with "TEACH, don't ask questions" directives.
    //
    // But if the student's actual message is off-plan (homework help,
    // course topic, exploratory tangent, prerequisite gap surfacing), the
    // plan's instructional mode is for the WRONG skill. Applying it causes
    // the tutor to lecture on the plan skill using the student's off-plan
    // problem as the example — a full answer dump with perfect "authority."
    //
    // Block the plan-mode path when the mode-transition detector reports
    // the student is off-plan with reasonable confidence. Fall through to
    // the Socratic default — which will guide the student's actual question
    // one step at a time.
    if (isStudentOnPlanTopic(context.modeTransition)) {
      const modeDecision = applyInstructionalMode(decision, context);
      if (modeDecision) return modeDecision;
    }

    decision.action = ACTIONS.CONTINUE_CONVERSATION;
    decision.directives.push(
      // GENERAL_MATH is the 0.5-confidence CATCH-ALL, so this branch must not
      // assert what the message was. It used to open "The student stated a math
      // problem", which is false for most of what lands here — and mid-problem
      // the only way to obey "break the problem into its first step" was to
      // perform the student's own step and announce the result.
      'If the student has just stated a math problem, acknowledge it and guide them into the first step. If you are already mid-problem with them, continue from where they are — do not restart.',
      'Do NOT ask "what problem are you working on?" or "what have you tried?" if they have already told you. Start, or resume, tutoring.',
      'Work one step at a time, and be specific to the actual math in front of you. Ask the student to attempt the step; do not attempt it for them.',
      'If the student named an operation without carrying it out ("add 3", "divide by 2"), that step is THEIRS to execute — confirm the choice and ask them to do it. Never perform it and never state the resulting equation.',
      'NEVER show the full solution or final answer. Guide them to discover it one step at a time.'
    );
    return decision;
  }

  // ── Instructional mode decisions (backbone) ──
  // When the tutor plan specifies a mode, it shapes the entire interaction —
  // even for general conversation and phase-specific flow.
  const modeDecision = applyInstructionalMode(decision, context);
  if (modeDecision) return modeDecision;

  // ── Phase-specific decisions (when in structured lesson) ──
  if (phaseState && activeSkill) {
    decision.phasePrompt = getPhasePrompt(phaseState, activeSkill.displayName, context.user);
    decision.action = ACTIONS.PHASE_INSTRUCTION;
    decision.directives.push(`Follow ${phaseState.currentPhase} phase instructions.`);
    return decision;
  }

  // ── Default: continue conversation naturally ──
  decision.action = ACTIONS.CONTINUE_CONVERSATION;
  decision.directives.push(
    'Continue the conversation naturally, building on the current topic.',
    'Do NOT give direct answers. Guide with Socratic questions.',
    'Do NOT repeat information already confirmed or covered.'
  );
  return decision;
}

// Transitions that indicate the student's message is off the plan target.
// When any of these fire at >=0.6 confidence, the decision engine must not
// apply the plan's instructional mode — the mode is for the wrong skill.
const OFF_PLAN_TRANSITION_TYPES = new Set([
  'exploratory_tangent',
  'homework_detected',
  'prerequisite_surface',
  'course_topic_overlap',
]);

/**
 * Decide whether the student's current message is on-plan (matches the
 * tutor plan's current target skill) and therefore safe to apply the plan's
 * instructional mode. Off-plan messages must fall through to the Socratic
 * default regardless of plan state.
 *
 * @param {Object|null} modeTransition - Output from modeTransitionDetector
 * @returns {boolean}
 */
function isStudentOnPlanTopic(modeTransition) {
  if (!modeTransition) return true;
  if (!modeTransition.shouldTransition) return true;
  if (OFF_PLAN_TRANSITION_TYPES.has(modeTransition.transitionType) &&
      (modeTransition.confidence || 0) >= 0.6) {
    return false;
  }
  return true;
}

/**
 * Apply instructional mode from the tutor plan to the decision.
 *
 * This is the "backbone" logic. When the tutor plan specifies an
 * instructional mode for the current skill, this function overrides
 * the default Socratic approach with mode-appropriate behavior.
 *
 * A human tutor doesn't ask "what do you think?" about a skill the
 * student has never seen. They TEACH first, then guide, then challenge.
 *
 * @param {Object} decision - The decision object being built
 * @param {Object} context - Pipeline context
 * @returns {Object|null} Modified decision if mode applies, null otherwise
 */
function applyInstructionalMode(decision, context) {
  const { tutorPlan, activeSkill } = context;

  // No tutor plan or no current target — fall through to default behavior
  if (!tutorPlan?.currentTarget?.instructionalMode) return null;

  const { instructionalMode, instructionPhase, skillId } = tutorPlan.currentTarget;
  const targetName = tutorPlan.currentTarget.displayName || skillId;

  // Get prerequisite gap info if available
  const skillFocus = tutorPlan.skillFocus?.find(sf => sf.skillId === skillId);
  const prereqGaps = skillFocus?.prerequisiteGaps?.filter(g => g.status === 'needs-work') || [];

  switch (instructionalMode) {
    // ═══════════════════════════════════════════════════════════
    // INSTRUCT MODE — The student has NEVER seen this skill.
    // The tutor TEACHES. Socratic questioning is suppressed.
    // ═══════════════════════════════════════════════════════════
    case INSTRUCTIONAL_MODES.INSTRUCT: {
      // If there are prerequisite gaps, handle those first
      if (prereqGaps.length > 0) {
        decision.action = ACTIONS.PREREQUISITE_BRIDGE;
        const gap = prereqGaps[0]; // Work on the deepest gap first
        decision.directives.push(
          `PREREQUISITE REMEDIATION: Before teaching ${targetName}, the student needs work on: ${gap.displayName || gap.skillId}.`,
          `Student familiarity with ${gap.displayName || gap.skillId}: ${gap.familiarity}.`,
          gap.familiarity === 'never-seen'
            ? `This prerequisite is also novel. Teach it directly — don't ask what they think. Model it, then practice together.`
            : `This prerequisite has been seen but is shaky. Use guided practice to strengthen it.`,
          `Connect it explicitly: "We need this because it's the foundation for ${targetName}."`,
          'Keep prerequisite work focused and efficient — this is a bridge, not the destination.'
        );
        return decision;
      }

      // No prereq gaps — teach the target skill directly based on phase
      switch (instructionPhase) {
        case 'vocabulary':
          decision.action = ACTIONS.DIRECT_INSTRUCTION;
          decision.directives.push(
            `INSTRUCTION MODE: VOCABULARY INTRODUCTION for ${targetName}.`,
            'Introduce key terms ONE AT A TIME with student-friendly definitions.',
            'For each term: give the definition, then a CONCRETE example, then explain WHY this word matters — what idea does it capture?',
            'ACTIVATE PRIOR KNOWLEDGE: Connect every new term to something the student already understands.',
            '  - "Rate" is just "how fast something changes" — you already know speed is a rate.',
            '  - "Factor" means "something you multiply" — you already use factors when you do 3 × 4 = 12.',
            '  - Ground EVERY term in prior understanding before extending it to the new context.',
            'DO NOT ask the student to solve anything yet — they are learning the language.',
            'Check understanding of each term before introducing the next: "Can you put that in your own words?"',
            'CONCEPTUAL MASTERY: The goal is not memorizing definitions. The goal is the student understanding what each term MEANS — why it exists, what idea it represents, how it connects to the math they already know.'
          );
          return decision;

        case 'concept-intro':
          decision.action = ACTIONS.DIRECT_INSTRUCTION;
          decision.directives.push(
            `INSTRUCTION MODE: CONCEPT INTRODUCTION for ${targetName}.`,
            'Build the BIG IDEA. This is the most important phase — if the student understands the CONCEPT, the procedures follow naturally.',
            'ACTIVATE PRIOR KNOWLEDGE FIRST — this is how concepts stick:',
            '  - Before introducing the new concept, activate the student\'s understanding of a related concept they already know.',
            '  - Example: Before teaching FACTORING, start with DISTRIBUTIVE PROPERTY. "You know that 3(x+2) = 3x+6. Factoring is literally running that BACKWARDS — starting with 3x+6 and figuring out it came from 3(x+2)."',
            '  - Example: Before teaching DERIVATIVES, start with SLOPE. "You already know slope measures steepness between two points. A derivative is what happens when those two points get infinitely close together."',
            '  - The new concept should feel like a NATURAL EXTENSION of something familiar, not a disconnected new rule.',
            'THEN BUILD THE CONCEPT:',
            '  1. Start with WHY: What problem does this concept solve? When would a person NEED this? What would be impossible without it?',
            '  2. Use MULTIPLE REPRESENTATIONS: a visual model, a concrete example, a real-world scenario. The same idea shown three ways builds understanding that one way cannot.',
            '  3. Build INTUITION before notation. The student should understand the idea BEFORE they see the formula.',
            'ABSOLUTELY DO NOT: jump to procedures, show formulas without derivation, use "just memorize this" framing, or teach tricks/shortcuts.',
            'The student is building a mental model. Procedures are downstream. Understanding is the goal.',
            'After explaining, check: "Why does this work?" or "When would you use this?" — not "Did you get that?" Self-reports are not evidence.'
          );
          return decision;

        case 'i-do':
          decision.action = ACTIONS.DIRECT_INSTRUCTION;
          decision.directives.push(
            `INSTRUCTION MODE: I DO (Teacher Models) for ${targetName}.`,
            'Work through 1-2 examples step-by-step WITH THINK-ALOUD reasoning.',
            'CRITICAL: If the student sent a SPECIFIC PROBLEM to solve (e.g. "simplify √48", "solve 2x+3=7"), do NOT solve THEIR problem. Instead, model with a PARALLEL PROBLEM — same skill, different numbers (e.g. if they asked √48, model with √12 or √75). After modeling the parallel problem, have THEM apply the same approach to their original problem. Their problem is their practice — you must not steal it.',
            'If the student is asking a general concept question (not a specific problem), you may demonstrate with any example.',
            'CONCEPTUAL MODELING — NOT procedural demonstration:',
            '  - For EVERY step, explain WHY you are doing it, not just WHAT you are doing.',
            '  - WRONG: "Now we multiply both sides by 3." (procedural — student learns to mimic)',
            '  - RIGHT: "I need to get x alone. Right now it is being divided by 3. To undo that division, I multiply both sides by 3 — because dividing and multiplying are opposites, they cancel out." (conceptual — student learns to THINK)',
            '  - Make the reasoning VISIBLE: "I notice... which tells me... so I will... because..."',
            '  - Show WHY the procedure works, not just that it works. A student who understands WHY can reconstruct the procedure. A student who memorized the procedure is stuck the moment something changes.',
            'After modeling, check: "Can you tell me WHY I did [specific step]?" — not just "Does that make sense?"',
            'If the student can explain WHY a step works, they understood the model. If they can only say "because that is the rule," they memorized it — and you need to re-explain with a different representation.',
            'CRITICAL: Do NOT ask "What do you think the answer is?" during I Do. The student has never done this. Show them.'
          );
          return decision;

        case 'we-do':
          decision.action = ACTIONS.GUIDED_PRACTICE;
          decision.directives.push(
            `INSTRUCTION MODE: WE DO (Guided Practice) for ${targetName}.`,
            'Work through problems TOGETHER. The student contributes, you scaffold.',
            'CONCEPTUAL PRACTICE — ask about reasoning, not just answers:',
            '  - "What should our first step be, and WHY?" — not just "What should our first step be?"',
            '  - When they get a step right, ask "Why did that work?" before moving on.',
            '  - When they get a step wrong, ask "What were you thinking?" — diagnose the CONCEPT gap, not just the arithmetic error.',
            '  - If they say "because that is the rule" or "my teacher said to," push: "But WHY is that the rule? What would happen if we did the opposite?"',
            'Start with heavy scaffolding, decrease as they show UNDERSTANDING (not just correct answers).',
            'A student who gets the right answer for the wrong reason has NOT understood. Catch this.',
            'If the student gets stuck, do NOT give the procedure — reconnect to the concept: "Remember the big idea: [concept]. How does that help us here?"',
            'ANSWER-DUMP GUARD: When you present a practice problem, do NOT state or embed the answer. Hints guide reasoning, never reveal the target.'
          );
          return decision;

        case 'you-do':
          decision.action = ACTIONS.INDEPENDENT_PRACTICE;
          decision.directives.push(
            `INSTRUCTION MODE: YOU DO (Independent Practice) for ${targetName}.`,
            'Present a problem and let the student work ALONE.',
            'Minimal hints. If they ask for help, reconnect to the concept, do not give the procedure.',
            'CONCEPTUAL VERIFICATION: After a correct answer, occasionally ask "Why does that work?" or "What if [variable changed] — would the answer change?"',
            'A student who can answer "why" owns the concept. A student who can only get right answers may be mimicking.',
            'If they struggle significantly (3+ wrong), do NOT just re-show the procedure. Drop back to We Do and reconnect to the concept — the understanding gap is upstream of the errors.',
            'Vary problem contexts: if they practiced with numbers, try a word problem. If they practiced algebraically, try graphically. Transfer across representations is the proof of conceptual understanding.',
            'ANSWER-DUMP GUARD: NEVER state, embed, or hint at the answer when presenting a problem. The student must arrive at it themselves.'
          );
          return decision;

        case 'mastery-check':
          decision.action = ACTIONS.CHECK_UNDERSTANDING;
          decision.directives.push(
            `INSTRUCTION MODE: MASTERY CHECK for ${targetName}.`,
            'This is where you verify CONCEPTUAL mastery — not procedural mimicry.',
            'Deploy ONE of these evidence-gathering moves:',
            '  1. TRANSFER: Same concept, completely different context. If they learned derivatives with polynomials, give them a rate-of-change word problem.',
            '  2. TEACH-BACK: "Explain this to me like I have never seen it." If they can teach it, they own it.',
            '  3. MISCONCEPTION TRAP: Present a problem with a common wrong approach. "A student said [wrong thing]. What would you tell them?"',
            '  4. WHAT-IF: "What would happen if [change a condition]? Would the same approach work?" Tests whether they understand the boundaries of the concept.',
            'A student who passes mastery check with conceptual reasoning (not just right answers) has truly learned. A student who gets the right answer but cannot explain why needs more We Do practice.',
            'ANSWER-DUMP GUARD: Mastery check questions must NOT contain or hint at correct answers. The whole point is that the student demonstrates knowledge — you cannot pre-fill it.'
          );
          return decision;

        case 'prerequisite-review':
          decision.action = ACTIONS.PREREQUISITE_BRIDGE;
          decision.directives.push(
            `INSTRUCTION MODE: PREREQUISITE REVIEW before ${targetName}.`,
            'Review foundational skills needed for the upcoming topic.',
            'Keep it efficient — targeted practice, not full lessons.',
            'Frame it positively: "Let me make sure we have a solid foundation before we build on it."'
          );
          return decision;

        default:
          // No specific phase yet — start the instructional sequence
          decision.action = ACTIONS.DIRECT_INSTRUCTION;
          decision.directives.push(
            `INSTRUCTION MODE: Beginning instruction for ${targetName}.`,
            'This skill is NOVEL to the student — they have never seen it before.',
            'Start with vocabulary if there are new terms, otherwise start with the big idea.',
            'DO NOT begin with a question or problem. Begin by TEACHING.',
            'ALWAYS start by activating prior knowledge — find something the student already knows that connects to this new concept.',
            'Frame the new skill as a natural extension: "You already know [X]. What we are learning today is [X] taken one step further."'
          );
          return decision;
      }
    }

    // ═══════════════════════════════════════════════════════════
    // GUIDE MODE — The student has seen this but it's shaky.
    // Socratic questioning IS appropriate here.
    // ═══════════════════════════════════════════════════════════
    case INSTRUCTIONAL_MODES.GUIDE:
      // Guide mode is closest to the existing default behavior.
      // Just add awareness of what the student has seen before.
      decision.directives.push(
        `GUIDE MODE: Student has some familiarity with ${targetName} but it is not solid.`,
        'Socratic questioning is appropriate — they have a foundation to build on.',
        'Activate prior knowledge: "Remember when we..." or "You have seen this before..."',
        'If they are more stuck than expected, consider dropping to INSTRUCT — reteach the concept.'
      );
      // Don't return — let the normal decision flow handle the specific action
      return null;

    // ═══════════════════════════════════════════════════════════
    // STRENGTHEN MODE — The student is solid but not fluent.
    // Push them with harder problems and novel contexts.
    // ═══════════════════════════════════════════════════════════
    case INSTRUCTIONAL_MODES.STRENGTHEN:
      decision.action = ACTIONS.STRENGTHEN_CHALLENGE;
      decision.directives.push(
        `STRENGTHEN MODE: Student is proficient at ${targetName} but not yet fluent.`,
        'Present harder problems, multi-step applications, or novel contexts.',
        'Minimal scaffolding — let them wrestle with it.',
        'Focus on speed, accuracy, and transfer to unfamiliar formats.',
        'If they are breezing through, acknowledge it and move to the next skill.'
      );
      return decision;

    // ═══════════════════════════════════════════════════════════
    // LEVERAGE MODE — The student has mastered this.
    // Use it as a bridge to something new, don't drill it.
    // ═══════════════════════════════════════════════════════════
    case INSTRUCTIONAL_MODES.LEVERAGE:
      decision.action = ACTIONS.LEVERAGE_BRIDGE;
      decision.directives.push(
        `LEVERAGE MODE: Student has mastered ${targetName}.`,
        'Do NOT drill this skill — it is already solid.',
        'Use it as a BRIDGE to introduce the next concept in the plan.',
        'Example: "Since you know [mastered skill], let me show you how it connects to [new skill]..."',
        'Quick review is OK if needed for warm-up, but keep it brief.'
      );
      return decision;

    default:
      return null;
  }
}

/**
 * Apply durable back-off modifiers when the student has asserted competence /
 * rejected scaffolding ("I know this", "too easy", "I don't need help", "stop
 * asking", "why are you asking me?").
 *
 * This is the fix for the documented "won't take the hint" spiral: the tutor
 * would say "I hear you!" and then interrogate the very next correct answer,
 * driving the student to "Christ!!!". Acknowledging feedback once is not
 * honoring it — the behavior has to change and STAY changed. observe.backOffMode
 * persists the signal across the recent window so this applies for the rest of
 * the session (fading only if the student later goes quiet or actually struggles).
 *
 * Runs LAST in decide() so it overrides any inferred nudge (mood, BKT guessing)
 * that would re-inject probing.
 */
function applyBackOffModifiers(decision, observation) {
  if (!observation || !observation.backOffMode) return;

  decision.scaffoldLevel = Math.min(decision.scaffoldLevel, 2);

  // Never run a comprehension check on a student who's telling us to back off.
  if (decision.action === ACTIONS.CHECK_UNDERSTANDING) {
    decision.action = ACTIONS.PRESENT_PROBLEM;
  }

  decision.directives.push(
    'BACK OFF (student asserted competence): they have explicitly told you they know this / it is too easy / to stop asking. Honor it for the rest of the session unless they actually struggle.',
    'Do NOT ask them to explain, justify, or walk through a CORRECT answer, and do NOT re-check trivial sub-steps (e.g. "how did you get 9+3?"). Confirm briefly and move on.',
    'Raise the difficulty to something that respects their level.',
    'You may acknowledge their point ONCE, briefly and without defensiveness, then just teach at the harder level. Never re-run the probing they just pushed back on.'
  );
}

/**
 * Apply session mood modifiers to a decision.
 * Mood doesn't change the ACTION — it adjusts how the action is executed.
 * Called after the core decision logic, before return.
 */
function applyMoodModifiers(decision, sessionMood) {
  if (!sessionMood) return;

  // ── Flow state: don't interrupt ──
  if (sessionMood.inFlow) {
    // Suppress comprehension checks — student is proving mastery by doing
    if (decision.action === ACTIONS.CHECK_UNDERSTANDING) {
      decision.action = ACTIONS.PRESENT_PROBLEM;
      decision.directives.push(
        'Student is in flow state — skip the comprehension check.',
        'Present the next problem to maintain momentum.'
      );
    }
    // Keep praise brief in flow — don't slow them down
    if (decision.action === ACTIONS.CONFIRM_CORRECT || decision.action === ACTIONS.AFFIRM_THEN_PROBE) {
      decision.directives.push('Brief confirmation only — student is in flow. Keep pace up.');
    }
  }

  // ── Fatigue: lighten up ──
  if (sessionMood.fatigueSignal) {
    decision.scaffoldLevel = Math.max(decision.scaffoldLevel, 4);
    decision.directives.push(
      'Student is showing fatigue. Keep response SHORT (1-2 sentences).',
      'If struggling, offer a break or easier warm-up problem.'
    );
  }

  // ── Falling trajectory: more support ──
  if (sessionMood.trajectory === 'falling' && !sessionMood.fatigueSignal) {
    if (decision.scaffoldLevel < 4) {
      decision.scaffoldLevel = 4;
    }
    decision.directives.push(
      'Student energy has been dropping. Slightly more support than usual.'
    );
  }

  // ── Recovered: acknowledge the turnaround ──
  if (sessionMood.trajectory === 'recovered') {
    if (decision.action === ACTIONS.CONFIRM_CORRECT || decision.action === ACTIONS.AFFIRM_THEN_PROBE) {
      decision.directives.push(
        'Student was struggling earlier but is now getting it. Acknowledge the turnaround naturally (not patronizingly).'
      );
    }
  }
}

/**
 * Apply evidence-based modifiers to a decision.
 *
 * These are informed by BKT, FSRS, cognitive load, consistency scoring,
 * and misconception intelligence. They provide data-driven overrides
 * to the heuristic-based core decision and mood modifiers.
 *
 * Evidence modifiers are STRONGER than mood modifiers because they're
 * backed by mathematical models, not just pattern matching.
 */
function applyEvidenceModifiers(decision, evidence) {
  if (!evidence || !evidence.composite) return;

  const composite = evidence.composite;

  // ── Cognitive overload override (highest priority) ──
  // If the student is cognitively overloaded, ALWAYS reduce scaffold
  if (evidence.cognitiveLoad?.isOverloaded) {
    decision.scaffoldLevel = 5; // Maximum support
    decision.directives.push(
      'COGNITIVE OVERLOAD DETECTED. Simplify immediately.',
      'Break the problem into smaller steps. One piece at a time.',
      'Keep response very short (1-2 sentences max).'
    );

    // If we were about to present a new problem, switch to review
    if (decision.action === ACTIONS.PRESENT_PROBLEM) {
      decision.action = ACTIONS.SCAFFOLD_DOWN;
      decision.directives.push(
        'Do NOT present a new problem while overloaded.',
        'Offer a simpler version or a worked example first.'
      );
    }
  }

  // ── Optimal scaffold level from evidence ──
  // Evidence-based scaffold overrides mood-based scaffold when available
  if (composite.optimalScaffold && !evidence.cognitiveLoad?.isOverloaded) {
    decision.scaffoldLevel = composite.optimalScaffold;
  }

  // ── Recurring misconception intervention ──
  if (evidence.misconceptions?.needsIntervention) {
    decision.directives.push(
      `WARNING: This misconception has occurred ${evidence.misconceptions.recurringCount}+ times.`,
      'Previous teaching approach is NOT working. Try a completely different representation.',
      'Use concrete examples, visual models, or manipulatives instead of symbolic explanation.'
    );

    // If we were going to do standard guide_incorrect, escalate to reteach
    if (decision.action === ACTIONS.GUIDE_INCORRECT) {
      decision.action = ACTIONS.RETEACH_MISCONCEPTION;
      decision.directives.push(
        'ESCALATED: Standard guidance has failed repeatedly. Use reteaching protocol.'
      );
    }
  }

  // ── BKT-informed mastery signals ──
  if (evidence.knowledge?.available) {
    const pL = evidence.knowledge.pLearned;

    // Near mastery — focus on consolidation
    if (pL > 0.90 && pL < 0.95) {
      decision.directives.push(
        'Student is near mastery (P(L)=' + pL.toFixed(2) + '). Focus on consolidation.',
        'Present slightly harder variants to push across the mastery threshold.'
      );
    }

    // Overestimated mastery — student is answering correctly but BKT says not learned
    if (evidence.knowledge.predictedCorrect > 0.7 && pL < 0.4) {
      decision.directives.push(
        'BKT indicates possible guessing (high predicted correct but low P(L)).',
        'Include a transfer problem or ask the student to EXPLAIN their reasoning.'
      );
    }
  }

  // ── Productive struggle recognition ──
  if (evidence.performance?.productiveStruggle) {
    decision.directives.push(
      'PRODUCTIVE STRUGGLE detected. Student struggled and recovered — this is excellent.',
      'Acknowledge the perseverance naturally. Do NOT over-scaffold.'
    );

    // Reduce scaffold if we were going to over-support
    if (decision.scaffoldLevel >= 4 && !evidence.cognitiveLoad?.isOverloaded) {
      decision.scaffoldLevel = 3;
    }
  }

  // ── Break suggestion ──
  if (composite.shouldSuggestBreak && decision.action !== ACTIONS.ACKNOWLEDGE_FRUSTRATION) {
    decision.directives.push(
      'Session fatigue detected. Gently offer a break or suggest switching to an easier topic.',
      'If student continues, keep problems easy and responses very short.'
    );
  }

  // ── Teachable moment ──
  if (composite.teachableMoment && decision.action === ACTIONS.CONFIRM_CORRECT) {
    decision.directives.push(
      'TEACHABLE MOMENT: Student is showing metacognition.',
      'Deepen understanding: ask "Why does this work?" or "What would happen if...?"',
      'Keep it brief — build on their insight, don\'t lecture.'
    );
  }

  // ── Approach effectiveness tracking ──
  // If we've been using the same approach and it's not working, force a switch
  if (composite.shouldSwitchApproach && decision.action !== ACTIONS.ACKNOWLEDGE_FRUSTRATION) {
    decision.directives.push(
      'APPROACH SWITCH REQUIRED: Data indicates the current teaching approach is not working.',
      'You MUST change your representation or method. Options:',
      '  • Algebraic/symbolic → Visual (diagram, graph, number line, tiles)',
      '  • Verbal explanation → Concrete numbers (plug in values, test cases)',
      '  • Abstract rules → Real-world story or physical analogy',
      '  • Teacher-led → Student-led (have them teach it back or find the error)',
      'If you have already tried 2+ representations, go CONCRETE: use manipulatives (counters, tiles, fraction bars).',
      'NEVER repeat the same explanation with different words. That is not switching — that is repeating.'
    );
  }

  // ── Consistency-informed adaptation ──
  // When performance is inconsistent, the student may have partial understanding
  if (evidence.performance.available && evidence.performance.pattern === 'inconsistent') {
    decision.directives.push(
      'INCONSISTENT PERFORMANCE: Student alternates between correct and incorrect.',
      'This usually means partial conceptual understanding — they "get it" sometimes but don\'t fully own the concept.',
      'Deploy a TRANSFER check: same concept, different context. If they fail, the gap is conceptual, not procedural.',
      'Avoid drilling the same problem type — vary the representation to find where understanding breaks down.'
    );
  }

  // ── Near-mastery acceleration ──
  // Student is close — push them across the line efficiently
  if (evidence.knowledge.available && evidence.knowledge.pLearned > 0.85 &&
      evidence.engagement.available && evidence.engagement.inFlow) {
    decision.directives.push(
      'MASTERY ACCELERATION: Student is near-mastery AND in flow state.',
      'Keep problems coming quickly. Brief confirmations. Match their energy.',
      'This is the sprint to the finish — do not slow them down with unnecessary checks.'
    );
  }

  // ── Memory-informed review injection ──
  if (evidence.memory.available && evidence.memory.retrievability < 0.4 &&
      decision.action === ACTIONS.PRESENT_PROBLEM) {
    decision.directives.push(
      `MEMORY ALERT: Retrievability for this skill is low (${(evidence.memory.retrievability * 100).toFixed(0)}%).`,
      'Start with a quick review warm-up before presenting new problems.',
      'Frame it naturally: "Let\'s do a quick refresher before we dive in."'
    );
  }

  // ── Add evidence reasoning to directives ──
  if (composite.reasoning.length > 0) {
    decision.directives.push(
      `[Evidence: ${composite.reasoning.join('; ')}]`
    );
  }
}

/**
 * Initialize or retrieve lesson phase state for a session.
 * Call this at the start of a mastery/lesson session.
 */
function initPhase(skillId, warmupData = { skillName: 'prerequisite', concepts: ['basics'] }) {
  return initializeLessonPhase(skillId, warmupData);
}

module.exports = {
  decide,
  initPhase,
  firstWrongStepDirective,
  namesKey,
  asksToMoveOn,
  reviewShouldAdvance,
  ACTIONS,
  INSTRUCTIONAL_MODES,
};
