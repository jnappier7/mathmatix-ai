// utils/actReview.js
//
// The ACT bootcamp "work" phase: after a practice test, the student's MISSED
// items become the material. This builds the ranked review queue from a scored
// session and the per-turn prompt that has the tutor coach one miss at a time —
// diagnose the miss, reteach ONLY if it's a real gap, teach the ACT move, then
// advance. Pure: session + problem lookup in, queue/prompt out (no DB, no LLM),
// so it's unit-testable and reused by both /complete (build) and the chat
// prompt path (present + advance).

const { CATEGORY_LABEL } = require('./actBootcampPlan');
const { normalizeOptions, resolveChoice, correctLabelOf, relabelByText, actDisplayLabel, LABELS } = require('./mcOptions');
const { remapChoiceLetters } = require('./actChoiceOrder');
const { getTestDef } = require('./practiceTests');
const { isModular, moduleRange } = require('./testModules');

// The exam a miss came from. Review items carry their testId (stamped by
// buildReviewQueue); items queued before that are the ACT's.
const examOf = (miss) => getTestDef(miss && miss.testId);
const catLabelOf = (miss, fallback) => {
  const def = examOf(miss);
  return (def.categoryLabel && def.categoryLabel[miss.category]) || CATEGORY_LABEL[miss.category] || miss.category || fallback;
};
// The letter the student saw: the ACT's F–G–H–J alias on even questions, the
// SAT's plain A–D.
const shownLetter = (miss, label) => (examOf(miss).letterAlias ? actDisplayLabel(miss.position, label) : label);

/**
 * The question as the student knew it. The ACT is one form, so "#12". The SAT
 * restarts numbering in each module, and its stored position 23 was "Module 2,
 * question 1" on their screen — "#23" would point at nothing they saw.
 */
function questionLabel(testId, position) {
  if (position == null) return null;
  const bp = getTestDef(testId).blueprint;
  if (isModular(bp)) {
    for (const m of bp.modules) {
      const r = moduleRange(bp, m.n);
      if (position >= r.first && position <= r.last) return `Module ${m.n}, question ${position - r.first + 1}`;
    }
  }
  return `#${position}`;
}

/**
 * Bank letter -> the letter the same choice had on this test, or null when the
 * two orders agree (the common case) or cannot be matched. The form builder
 * serves numeric choices sorted (utils/actChoiceOrder.js) whatever the bank's
 * order, so an explanation written against the bank's letters is remapped
 * before it is shown next to the test's choices.
 */
function bankToTestLetters(bankOptions, testOptions) {
  if (!Array.isArray(bankOptions) || !bankOptions.length || !Array.isArray(testOptions) || !testOptions.length) return null;
  const map = {};
  let moved = false;
  normalizeOptions(bankOptions).forEach((o, i) => {
    const to = relabelByText(LABELS[i], bankOptions, testOptions);
    if (to) { map[LABELS[i]] = to; if (to !== LABELS[i]) moved = true; }
  });
  return moved ? map : null;
}

// Higher category exam-weight => higher-leverage miss => reviewed first.
// Read from the blueprint rather than copied: this was a hardcoded duplicate of
// categoryWeights, so the moment the blueprint moved (IES 9 -> 19) the review
// queue would have gone on ranking misses by the retired exam shape, silently.
const DEFAULT_CATEGORY_WEIGHTS = require('../seeds/act-math-blueprint.json').categoryWeights;

// skillId -> human name ("act-ratios-proportions" -> "Ratios & proportions").
// The review list is grouped BY SKILL and now says so on screen, so the group
// needs a name a student recognizes; the broad category ("Essential Skills")
// is not one — 19 of the blueprint's 45 slots carry that label.
const SKILL_NAME = (() => {
  try { return require('../seeds/act-skill-names.json') || {}; } catch { return {}; }
})();

/** The name to head a review group with: the fine skill, else the category. */
function groupLabelFor(miss) {
  if (!miss) return 'Review';
  const def = examOf(miss);
  return SKILL_NAME[miss.skillId]
    || (def.testId !== 'act-math' && def.skillName(miss.skillId))
    || catLabelOf(miss, null)
    || (miss.category ? String(miss.category).replace(/-/g, ' ') : 'Review');
}

function optionText(options, label) {
  // Was `find(x => x.label === label)`, which returned null on every bank that
  // stores the letter as `id`/`letter` or not at all — so the tutor's review
  // prompt named the choice as "undefined". resolveChoice reads the letter
  // positionally, the way the student saw it.
  const o = resolveChoice(options, label);
  return o ? o.text : null;
}

/**
 * Build the ranked missed-items review queue from a scored ActTestSession.
 * A "miss" is a wrong answer OR a skipped item — both are questions the student
 * didn't get right and should review.
 *
 * @param {Object} session  ActTestSession (needs items[] and responses[])
 * @param {Object} problemsById  problemId -> Problem doc (correctOption, answer, explanation, prompt, options)
 * @param {Object} [weights]  category -> exam weight (leverage)
 * @returns {Array} ranked queue of review items
 */
function buildReviewQueue(session, problemsById = {}, weights = null) {
  const def = getTestDef(session && session.testId);
  // Leverage comes from THIS exam's blueprint (ACT categories ≠ SAT domains).
  weights = weights || (def.blueprint && def.blueprint.categoryWeights) || DEFAULT_CATEGORY_WEIGHTS;
  const itemsById = {};
  (session.items || []).forEach((it) => { if (it && it.problemId) itemsById[it.problemId] = it; });

  const queue = (session.responses || [])
    .filter((r) => r && r.problemId && (r.correct === false || r.skipped === true))
    .map((r) => {
      const it = itemsById[r.problemId] || {};
      const p = problemsById[r.problemId] || {};
      const category = it.category || r.category || 'unknown';
      // Normalized so the letters in the review prompt are the ones the student
      // read on the test, and so nothing downstream sees a label-less option.
      // Keep the RAW array too: it still carries the stored letters, which is
      // what correctOption is named against.
      const rawOptions = (it.options && it.options.length) ? it.options : (p.options || []);
      const options = normalizeOptions(rawOptions);
      return {
        // The question number on THEIR test ("you missed #12") — drives the
        // on-screen number rail and the default review order.
        position: Number.isFinite(r.position) ? r.position : (Number.isFinite(it.position) ? it.position : null),
        // Which exam, and the question as the student knew it ("#12" on the
        // ACT, "Module 2, question 1" on the SAT) — for prompts and the rail.
        testId: def.testId,
        qLabel: questionLabel(def.testId, Number.isFinite(r.position) ? r.position : it.position),
        problemId: r.problemId,
        skillId: it.skillId || r.skillId || null,
        category,
        prompt: it.content || p.prompt || '',
        svg: it.svg || null,               // figure, when the item has one (card preview)
        // What the figure shows, in words. The tutor never sees the picture,
        // and a visual item is answered FROM it (seeds/act-visual), so without
        // this the tutor would be reviewing a graph it cannot read.
        figureAlt: (it.svg || p.svg) ? (it.figureAlt || p.figureAlt || null) : null,
        options,
        skipped: !!r.skipped,
        theirAnswer: r.skipped ? null : (r.answer || null),
        theirAnswerText: r.skipped ? null : optionText(options, r.answer),
        // The POSITIONAL label — `p.correctOption` is the stored letter, which
        // is a different slot on the bank that shuffles labels with options.
        // The options come off the session item, so pair them with the key
        // explicitly. With no options at all there is nothing to reposition
        // against, so the stored letter stands.
        // When the session froze its own copy of the choices, find the key by
        // TEXT in that copy: the bank may have reordered the item since the
        // test was taken (scripts/sortActNumericChoices.js).
        correctOption: (it.options && it.options.length && p.options && p.options.length
          && relabelByText(correctLabelOf(p), p.options, it.options))
          || correctLabelOf({ correctOption: p.correctOption, options: rawOptions })
          || p.correctOption || null,
        correctAnswer: (p.answer && p.answer.value) || null,
        explanation: remapChoiceLetters(p.explanation || '', bankToTestLetters(p.options, it.options)),
        // Drives transfer-item selection: practice has to sit at the difficulty
        // they actually missed, not a generic middle.
        difficulty: Number(it.difficulty) || Number(p.difficulty) || null,
        // Fresh items on this skill, filled in by the caller (which has DB
        // access). Ids only — the text is resolved server-side at prompt time
        // so the answers never ride to the browser.
        transferIds: [],
        leverage: weights[category] || 5,
        status: 'pending',
      };
    })
    .filter((m) => m.problemId);

  return clusterBySkill(queue);
}

/**
 * Order the queue so misses on the SAME skill are worked back to back.
 *
 * Supersedes strict test order ("we go in order unless a student clicks on a
 * number", owner 2026-07-28). That rule was about the number rail, and the rail
 * still honors it — _numberRailHtml sorts its chips by position, so a student
 * sees #2, #4, #5… exactly as on their answer sheet. What changes is only which
 * miss the tutor picks up next.
 *
 * Why: six ratio misses scattered as #4, #9, #17, #23, #31, #38 get reviewed as
 * six unrelated accidents, and the student never sees that they have a ratio
 * problem — which is the single most useful thing the test told us. Worked
 * together they are one lesson with five confirmations, which is also how a
 * tutor with the answer sheet in front of them would actually run it.
 *
 * Groups are ordered by score opportunity — exam leverage x how many they
 * missed — so the biggest available gain comes first. Within a group the
 * original test order is kept.
 *
 * Entries with no position (queues built before positions were stamped) still
 * sort last within their group, so old data reviews fully.
 */
function clusterBySkill(queue) {
  const groups = new Map();
  queue.forEach((m, i) => {
    // Fall back to the category, then to the item itself: a miss with no skill
    // tag must not collapse into one giant "null" group with unrelated items.
    const key = m.skillId || m.category || `__${m.problemId || i}`;
    if (!groups.has(key)) groups.set(key, { key, items: [], leverage: m.leverage || 5, first: i });
    groups.get(key).items.push({ m, i });
  });

  const ordered = [...groups.values()].map((g) => {
    g.items.sort((a, b) => {
      const ap = a.m.position, bp = b.m.position;
      if (ap != null && bp != null) return ap - bp;
      if (ap != null) return -1;
      if (bp != null) return 1;
      return a.i - b.i;
    });
    g.score = g.leverage * g.items.length;
    // Earliest question in the group, for a stable tie-break.
    const positions = g.items.map((x) => x.m.position).filter((p) => p != null);
    g.firstPosition = positions.length ? Math.min(...positions) : Infinity;
    return g;
  }).sort((a, b) => (b.score - a.score) || (a.firstPosition - b.firstPosition) || (a.first - b.first));

  const out = [];
  ordered.forEach((g) => {
    g.items.forEach((x, idx) => {
      out.push({
        ...x.m,
        // Group identity, so the on-screen list can render THE QUEUE grouped
        // and named instead of re-sorting the same misses into a second,
        // contradictory order (see the rail in public/js/lessonTracker.js).
        groupKey: g.key,
        groupLabel: groupLabelFor(x.m),
        // Where this miss sits in its skill group — the prompt says "2 of 3
        // ratio questions you missed" so the student hears the pattern, and
        // the transfer check fires once at the end of the group rather than
        // after every miss (three misses on one skill would otherwise mean six
        // practice problems on that one skill).
        groupSize: g.items.length,
        groupIndex: idx + 1,
        groupLast: idx === g.items.length - 1,
      });
    });
  });
  return out;
}

/**
 * One transfer check per skill group, not per miss.
 *
 * pickTransferItems is chosen per entry (each miss knows its own difficulty),
 * but firing practice after every miss in a group means a student who missed
 * three percentage questions works six extra percentage problems. Keep the
 * practice on the LAST miss of each group — by then the skill has been retaught
 * and every instance seen, which is exactly when an independent attempt is
 * worth something.
 */
function keepGroupFinalTransfersOnly(queue) {
  return (queue || []).map((m) => (m && m.groupLast === false ? { ...m, transferIds: [] } : m));
}

/**
 * Pick the fresh items a student will attempt AFTER their miss is retaught.
 *
 * Reviewing the missed question teaches that question. Without attempting new
 * problems on the same skill, a student agrees with the explanation and then
 * misses the same skill on the re-test — understanding the worked example is
 * not the same as being able to do one. These are that check.
 *
 * Ordered easier-first: the first item should be winnable so the reteach lands,
 * the second sits at the difficulty they actually missed, which is the one that
 * proves the gap closed.
 *
 * @param {Array} candidates  Problem docs on the miss's skill, already excluding
 *                            everything this student has been served
 * @param {Object} miss       the queue entry (uses .difficulty)
 * @param {Number} n          how many to take
 * @returns {Array<String>} problemIds
 */
function pickTransferItems(candidates, miss, n = 2) {
  if (!Array.isArray(candidates) || !candidates.length) return [];
  const target = Number(miss && miss.difficulty) || 3;
  const scored = candidates
    .filter((c) => c && c.problemId)
    .map((c) => {
      const d = Number(c.difficulty) || 3;
      // Same difficulty is the goal; one step below is the next best thing
      // (a rung down still demands the same idea). Anything above the miss is
      // last — a harder problem cannot show that THIS gap closed.
      const delta = d - target;
      const rank = delta === 0 ? 0 : delta === -1 ? 1 : delta < 0 ? 2 : 3 + delta;
      return { problemId: c.problemId, difficulty: d, rank };
    })
    .sort((a, b) => a.rank - b.rank || a.difficulty - b.difficulty);
  return scored.slice(0, n)
    .sort((a, b) => a.difficulty - b.difficulty)     // easier first
    .map((c) => c.problemId);
}

/**
 * Strip everything answer-bearing from a bootcamp payload bound for the browser.
 *
 * The review card shows the missed question and the student's own pick but
 * deliberately does NOT reveal the key — the tutor has them re-try first. The
 * endpoints, though, were sending `session.bootcamp` verbatim, so correctOption
 * / correctAnswer / explanation rode along in the JSON for anyone who opened the
 * network tab. That was already at odds with the card's design; with transfer
 * items — problems the student has NOT attempted yet — it would hand over the
 * answers to work they are about to be asked to do.
 *
 * Transfer ids stay (a bare problemId reveals nothing; the text is fetched
 * server-side when the prompt is built).
 */
function clientSafeBootcamp(bc) {
  if (!bc) return bc;
  const safe = { ...(typeof bc.toObject === 'function' ? bc.toObject() : bc) };
  if (Array.isArray(safe.queue)) {
    safe.queue = safe.queue.map((q) => {
      if (!q) return q;
      const { correctOption, correctAnswer, explanation, ...rest } = q;
      return rest;
    });
  }
  return safe;
}

/**
 * The prompt section for the current miss — injected into the course system
 * prompt while bootcamp.phase === 'review'. Tells the tutor exactly how to coach
 * this one question and when to advance.
 *
 * @param {Array} [transfer]  fresh problems on the same skill (Problem docs),
 *                            resolved server-side from miss.transferIds
 */
/**
 * Does this queued miss actually carry its question text?
 *
 * `prompt` is `it.content || p.prompt || ''` — the session item's stored copy,
 * else the bank problem's. Both are optional, so a miss whose item predates
 * content-stamping, or whose problemId no longer resolves in the bank (a
 * re-key, a deactivation), lands in the queue with an EMPTY question and
 * nothing anywhere says so.
 */
function hasQuestionText(miss) {
  return !!(miss && typeof miss.prompt === 'string' && miss.prompt.trim());
}

/**
 * The section for a miss we cannot actually show.
 *
 * The normal section ends with "YOU HAVE THE QUESTION; THE STUDENT DOES NOT …
 * never ask them to share, paste, remember, or describe the question". Handed
 * an empty prompt, that boxes the model in completely: it cannot present a
 * question that isn't there, and it is forbidden to ask for one. Owner
 * transcript, 2026-09-20 — the student asked for question 30 four times and got
 * four contentless variations of "what have you tried so far?", then gave up
 * with "I just know I got the wrong answer."
 *
 * So say the true thing instead. We still know which question it was, what
 * category it is, and what they answered; the tutor can open with that and ask
 * the student to read it out, which is an honest thirty seconds rather than a
 * silent deadlock.
 */
function missingQuestionSection(miss, index, total) {
  const cat = catLabelOf(miss, `${examOf(miss).label} Math`);
  const ql = miss.qLabel || questionLabel(miss.testId, miss.position);
  const where = ql ? `${ql} from their test` : 'a question from their test';
  return `

====================================================================
REVIEWING A MISSED QUESTION — ${where}  ·  ${index + 1} of ${total}  ·  ${cat}
====================================================================
THE QUESTION TEXT DID NOT LOAD on our side. You do NOT have it. This is the one
case where you must ask the student for it.
${groupLine(miss)}
What you DO know: it was ${where}, the topic is ${cat}${miss.skipped
    ? ', and they SKIPPED it — no answer was recorded'
    : (miss.theirAnswer ? `, and they answered ${shownLetter(miss, miss.theirAnswer)}` : '')}.

Say so plainly and in ONE sentence — "I've got ${where} on your list as ${cat},
but the question text didn't come through on my end" — then ask them to read it
to you or snap a photo. Do NOT pretend to hold it, do NOT invent a question that
fits the topic, and do NOT ask them what they tried on a question neither of you
has in front of them. Once they give it to you, coach it normally.
====================================================================`;
}

/**
 * The figure, described for the tutor. The student sees the picture on the
 * review card (public/js/lessonTracker.js); the tutor gets its description,
 * which for the visual bank states the data in full. Without it a "read the
 * slope off the graph" miss was unreviewable: the tutor had the question and
 * none of what it is answered from.
 */
function figureLine(miss) {
  if (!miss || !(miss.svg || miss.figureAlt)) return '';
  if (!miss.figureAlt) {
    return 'FIGURE: this question has a figure the student can see on their review card. You do not have a description of it; ask them what it shows rather than guessing.\n';
  }
  return `FIGURE (on the student's review card — refer to it, don't re-describe it all; this is what it shows): ${miss.figureAlt}\n`;
}

function reviewPromptSection(miss, index, total, transfer = []) {
  if (!miss) return '';
  if (!hasQuestionText(miss)) return missingQuestionSection(miss, index, total);
  const def = examOf(miss);
  const cat = catLabelOf(miss, `${def.label} Math`);
  const ql = miss.qLabel || questionLabel(miss.testId, miss.position);
  // Letters shown to the tutor must be the letters the student SAW on their
  // form — the real ACT letters even questions F–G–H–J, and the runner
  // displays the same alias; the SAT is A–D throughout. Stored labels stay A–D.
  const disp = (label) => shownLetter(miss, label);
  const opts = (miss.options || []).map((o) => `${disp(o.label)}) ${o.text}`).join('   ');
  // A skipped item has NO recorded answer. Say so in words the model cannot
  // repurpose: told to "remind them which letter they picked" and handed a
  // STORED KEY, the tutor opened a skipped question with "you skipped it but
  // the recorded answer was J (42)" — the key, leaked before the first attempt
  // (owner transcript, 2026-09-15, questions 6 and 10).
  const chose = miss.skipped
    ? 'They SKIPPED it — NO answer was recorded for them. There is no "recorded answer" to remind them of; never present the stored key as one.'
    : `RECORDED ANSWER: ${disp(miss.theirAnswer)}${miss.theirAnswerText ? ` (${miss.theirAnswerText})` : ''} — marked wrong against the stored key.`;
  const correct = miss.correctOption
    ? `${disp(miss.correctOption)}${optionText(miss.options, miss.correctOption) ? ` (${optionText(miss.options, miss.correctOption)})` : ''}`
    : (miss.correctAnswer || '(see explanation)');

  return `

====================================================================
REVIEWING A MISSED QUESTION — ${ql ? `${ql} from their test  ·  ` : ''}${index + 1} of ${total}  ·  ${cat}
====================================================================
The student is going over a question the test marked wrong on their ${def.testName}.
Work THIS one question with them, then advance. Do not move to a different topic.
${groupLine(miss)}

QUESTION: ${miss.prompt}
${figureLine(miss)}${opts ? `OPTIONS: ${opts}` : ''}
${chose}
STORED KEY: ${correct}.
The stored key is for YOUR reference only. Do not state it, hint at it, or call it
their "recorded answer" before they have made their own attempt in this chat.
WORKED SOLUTION (for YOUR reference — never just read it aloud): ${miss.explanation || '(none stored)'}

YOU HAVE THE QUESTION; THE STUDENT DOES NOT. It is not shown in this chat. Your
first message about it must present it to them verbatim — the question and its
lettered choices — and remind them which letter they picked (or that they
skipped it). Never ask them to
share, paste, remember, or describe the question; you are holding it.

VERIFY THE KEY BEFORE YOU USE IT. Solve the question yourself, completely, before
you rule on the answer CHOICE they make. (This is about their final letter, not
the steps on the way: when the ACTION DIRECTIVES say a step is verified correct,
affirm it plainly.) Your own derivation outranks the stored key
and the worked solution — keys can be wrong, and a recorded answer can differ from
what the student actually chose.
- If your work AGREES with the stored key: coach the miss as below.
- If your work DISAGREES with the stored key: do NOT tell the student they were
  wrong. Say what you got, say the stored answer is different, tell them you are
  flagging this question for review, and put <KEY_DISPUTE: your answer> on its own
  line (never describe the tag). If the student's pick matches YOUR answer, say
  plainly that their answer looks right and move on.
- If the student says they picked a different letter than the one recorded,
  believe them, work from their letter, and say the recording will be looked at.

IF THEY PUSH BACK ON A VERDICT: re-derive from scratch and show the derivation.
Change your verdict only if the math changes it. Insistence is not evidence in
either direction — a student who is right must hear it plainly the FIRST time,
and a student who is confidently wrong must still be shown the step that breaks.
Never call a correct answer "close but not quite right".

How to coach it:
1. Ask them to walk through how they got their answer, or to re-try it — do NOT lead with the answer.
2. DIAGNOSE the miss: concept gap, careless slip, or a pacing/strategy problem?
3. RETEACH the underlying concept ONLY if it's a genuine gap — and briefly. A slip earns a caution, not a full lesson.
   If they say they have NEVER SEEN the concept, do not open with the formula or its
   notation. Build it from something they already know — an average, a class of 10,
   a picture, a number line — have THEM do that version, and only then name it and
   show the textbook form. (Expected value is a weighted average: "2 students got 0,
   3 got 1, 4 got 2, 1 got 3 — what's the class average?" — not Σ x·P(x).)
4. ${def.strategy}
${transferBlock(transfer)}
${transfer && transfer.length
    ? '6. Emit the control tag <REVIEW_NEXT> on its own line to move to the next missed question — once the transfer check above is settled. NEVER emit it while they still owe you a practice attempt; never describe the tag.'
    : '5. When they can do it on their own, emit the control tag <REVIEW_NEXT> on its own line to move to the next missed question. NEVER emit it until they\'ve shown they\'ve got THIS one; never describe the tag.'}
====================================================================`;
}

/**
 * Name the pattern out loud when a miss is one of several on the same skill.
 *
 * This is the most useful thing the test result contains and the student cannot
 * see it themselves — the misses are scattered across their answer sheet. A
 * tutor holding that sheet would open with "you missed three ratio questions,
 * let's do them together", so say so.
 */
function groupLine(miss) {
  if (!miss || !miss.groupSize || miss.groupSize < 2) return '';
  const cat = catLabelOf(miss, 'this topic');
  const first = miss.groupIndex === 1
    ? ` TELL THEM the pattern before you start this one — they cannot see it themselves, the questions were scattered across their test.`
    : '';
  const last = miss.groupLast
    ? ` This is the LAST of the group, so the transfer check below covers the whole set.`
    : '';
  return `
PATTERN: this is question ${miss.groupIndex} of ${miss.groupSize} they missed on the SAME skill (${cat}).${first}${last}
They are grouped deliberately — work them as one connected set, not as ${miss.groupSize} unrelated accidents.`;
}

/**
 * The transfer-practice step: 2 fresh problems on the skill they just missed.
 *
 * Gated on the tutor's own diagnosis rather than always fired. A careless slip
 * does not need two more problems — that turns a 20-miss review into a slog and
 * teaches the student that getting one wrong costs them a worksheet. A genuine
 * concept gap is exactly where re-explaining feels like understanding and isn't,
 * so that is where the student has to produce the work themselves.
 */
function transferBlock(transfer) {
  if (!Array.isArray(transfer) || !transfer.length) return '';
  const items = transfer.map((p, i) => {
    const opts = (p.options || []).map((o) => `${o.label}) ${o.text}`).join('   ');
    return `  PRACTICE ${i + 1}: ${p.prompt}
${opts ? `    OPTIONS: ${opts}\n` : ''}    ANSWER (yours, not theirs): ${p.answerValue || p.correctOption || '(see solution)'}${p.explanation ? `\n    SOLUTION: ${p.explanation}` : ''}`;
  }).join('\n\n');
  return `5. TRANSFER CHECK — only if step 2 found a real CONCEPT GAP (skip it for a
   careless slip or a pacing problem, and say so: "that was a slip, not a gap —
   moving on"). Understanding your explanation is not the same as being able to
   do one. Give them PRACTICE 1 and have them work it themselves. If they get
   it, give them PRACTICE 2. If they miss one, coach that attempt and stay here.
   Present ONE at a time, never both at once, and never paste the answer.

${items}
`;
}

/**
 * The prompt section once every miss has been worked (bootcamp.phase ===
 * 'reassess'). Closes the loop: the tutor offers a FRESH full practice ACT to
 * measure improvement, reusing the existing launch flow (which now serves only
 * unseen items). Emitting <LAUNCH_PRACTICE_ACT> after the student confirms opens
 * the runner — same mechanism as the first baseline.
 */
function reassessPromptSection(bootcamp) {
  const reviewed = (bootcamp && Array.isArray(bootcamp.queue)) ? bootcamp.queue.length : 0;
  const def = getTestDef((bootcamp && bootcamp.testId) || ((bootcamp && bootcamp.queue && bootcamp.queue[0]) || {}).testId);
  return `

====================================================================
BOOTCAMP — TIME TO RE-TEST
====================================================================
The student has now worked through all ${reviewed} question(s) they missed on
their last ${def.testName}. Close the loop: it's time to measure whether it stuck.
- Congratulate them briefly on finishing the review.
- Offer a FRESH ${def.testName} — ${def.testShape} — that draws all-new
  questions (nothing they've seen), so the score is a real comparison to last time.
- ONLY after they confirm they want to start it, emit <LAUNCH_PRACTICE_ACT> on
  its own line to open the test. Never emit it without confirmation.
====================================================================`;
}

/**
 * Advance the review pointer to the next PENDING miss. Jump-aware: a student
 * who clicked ahead to #35 and finished it still owes #2 and #4, so advancing
 * scans forward from the current spot and wraps once — done only when nothing
 * in the queue is pending anymore. (Pre-jump behavior is unchanged: with no
 * jumps, the next pending item IS index+1.)
 */
function advanceReview(bootcamp) {
  const queue = (bootcamp && Array.isArray(bootcamp.queue)) ? bootcamp.queue : [];
  const total = queue.length;
  const from = ((bootcamp && bootcamp.index) || 0) + 1;
  for (let step = 0; step < total; step++) {
    const i = (from + step) % total;
    if (queue[i] && queue[i].status !== 'reviewed') {
      return { index: i, done: false, total };
    }
  }
  return { index: total, done: true, total };
}

/**
 * Point the review at a specific queue slot (the student clicked a number on
 * the rail). Pure bounds-check — the caller mutates and saves. Clicking an
 * already-reviewed number is allowed (revisiting a miss is legitimate); its
 * status flips back to pending so the queue doesn't instantly skip past it.
 */
function jumpToReview(bootcamp, target) {
  const queue = (bootcamp && Array.isArray(bootcamp.queue)) ? bootcamp.queue : [];
  // Number(null) and Number('') are 0 — reject anything that isn't an actual
  // integer (or its string form) before the bounds check.
  const i = (typeof target === 'number' || (typeof target === 'string' && target.trim() !== '')) ? Number(target) : NaN;
  if (!Number.isInteger(i) || i < 0 || i >= queue.length) return { ok: false, index: (bootcamp && bootcamp.index) || 0 };
  return { ok: true, index: i };
}

/**
 * The key as the student would say it: every letter that names it (the stored
 * one and, on the ACT's even questions, the F–J alias they saw) and the
 * choice's text. decide matches the student's message against this to know
 * the miss is SOLVED — the turn the tutor has to emit <REVIEW_NEXT>.
 */
function keyForms(miss) {
  if (!miss) return null;
  // A grid-in (the SAT's student-produced response) has no letter — its key
  // is the value itself.
  if (!miss.correctOption) return miss.correctAnswer ? { letters: [], text: String(miss.correctAnswer) } : null;
  const letters = [...new Set([miss.correctOption, shownLetter(miss, miss.correctOption)].filter(Boolean))];
  const text = optionText(miss.options, miss.correctOption) || null;
  // The other choices' text — so "is it 3/5 or 4/5?" is not read as naming the key.
  const others = (Array.isArray(miss.options) ? miss.options : [])
    .map((o) => (o && o.text != null ? String(o.text) : ''))
    .filter((t) => t && t !== text);
  return { letters, text, others };
}

function currentMiss(bootcamp) {
  if (!bootcamp || !Array.isArray(bootcamp.queue)) return null;
  return bootcamp.queue[bootcamp.index || 0] || null;
}

/**
 * The review list as the student should see it: the QUEUE, in queue order,
 * cut into its skill groups.
 *
 * There used to be two orderings on screen at once. The queue is clustered by
 * skill (clusterBySkill) and `bootcamp.index` points into it, but the number
 * rail re-sorted the same misses by test position and told the student "just
 * keep going in order" — which was the one order review does NOT use. So the
 * highlighted chip sat mid-rail with un-worked numbers to its left, and
 * "up next: #30" contradicted a list that started at #2.
 *
 * One ordering now: this. The clustering stops being invisible machinery and
 * becomes the label — "Ratios & proportions · #4, #9, #17" — which is the most
 * useful thing the test result contains and the thing a student cannot see for
 * themselves, because the questions were scattered across their answer sheet.
 *
 * `queueIndex` is the true index into bootcamp.queue: it is what /jump and
 * /advance take, so display order can never desync from what a tap selects.
 *
 * @returns {Array<{key, label, items: Array<{queueIndex, position, status, current}>, total, reviewed, allDone}>}
 */
function reviewGroups(bootcamp) {
  const queue = (bootcamp && Array.isArray(bootcamp.queue)) ? bootcamp.queue : [];
  const cur = (bootcamp && bootcamp.index) || 0;
  const groups = [];
  const byKey = new Map();
  queue.forEach((m, i) => {
    if (!m) return;
    const key = m.groupKey || m.skillId || m.category || `__${m.problemId || i}`;
    let g = byKey.get(key);
    if (!g) {
      g = { key, label: m.groupLabel || groupLabelFor(m), items: [], total: 0, reviewed: 0, allDone: false };
      byKey.set(key, g);
      groups.push(g);           // push order === queue order, which is the point
    }
    g.items.push({
      queueIndex: i,
      position: m.position != null ? m.position : null,
      status: m.status || 'pending',
      current: i === cur,
    });
  });
  groups.forEach((g) => {
    g.total = g.items.length;
    g.reviewed = g.items.filter((x) => x.status === 'reviewed').length;
    g.allDone = g.total > 0 && g.reviewed === g.total;
  });
  return groups;
}

/**
 * Mark the current miss reviewed and move on — the STUDENT's advance.
 *
 * <REVIEW_NEXT> from the tutor was the only thing that could advance the queue
 * or mark anything reviewed, which made the model the sole keyholder: a turn
 * where it simply forgot the tag left the student re-reading a question they
 * were already done with, with no control on screen that could move them. The
 * tag still works and still means what it meant (the tutor's judgement that the
 * student has it). This is the same transition, available to the student.
 */
function markReviewedAndAdvance(bootcamp) {
  const queue = (bootcamp && Array.isArray(bootcamp.queue)) ? bootcamp.queue : [];
  if (!queue.length) return { ok: false, index: 0, done: false, total: 0 };
  const cur = queue[(bootcamp && bootcamp.index) || 0];
  if (cur) cur.status = 'reviewed';
  const { index, done, total } = advanceReview(bootcamp);
  // Move the pointer here too. Marking the status but leaving `index` to the
  // caller is half a transition: call it twice without copying `index` back and
  // it re-marks the same entry forever, which is exactly the stuck-on-one-
  // question failure this function exists to end.
  bootcamp.index = index;
  return { ok: true, index, done, total };
}

module.exports = {
  questionLabel,
  buildReviewQueue,
  reviewGroups,
  groupLabelFor,
  markReviewedAndAdvance,
  clusterBySkill,
  keepGroupFinalTransfersOnly,
  pickTransferItems,
  clientSafeBootcamp,
  reviewPromptSection,
  hasQuestionText,
  reassessPromptSection,
  advanceReview,
  jumpToReview,
  currentMiss,
  keyForms,
  DEFAULT_CATEGORY_WEIGHTS,
};
