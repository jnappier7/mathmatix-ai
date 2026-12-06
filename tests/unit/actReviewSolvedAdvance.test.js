/**
 * A solved review miss must ADVANCE — and the tutor must never invent the next one.
 *
 * Owner transcript, 2026-10-13 (sat-prep bootcamp seeded from a PSAT, miss
 * sat-math-p3q66 — "p(x) = x³ − 4x² − 7x + 10 has (x − 1) as a factor…", key C):
 *
 *   student: "x-5"
 *   tutor:   "Absolutely right! The answer is indeed x−5, which is option C! …
 *             Do you want to tackle another problem…?"           (no <REVIEW_NEXT>)
 *   student: "yes please"
 *   tutor:   "The polynomial q(x) = x³ + 2x² − 5x − 10 has (x + 2) as a factor…
 *             A) x−1  B) x+5  C) x−2  D) x+5"
 *   student: "we just did that one"
 *
 * The invented question is in no bank, lists x+5 twice, and none of its four
 * choices divides q(x) = (x+2)(x²−5). The queue never moved: 0 of 9 reviewed.
 */

const { decide } = require('../../utils/pipeline/decide');
const { keyForms } = require('../../utils/actReview');

const MISS = {
  testId: 'psat-math',
  position: 18,
  qLabel: 'Module 1, question 18',
  problemId: 'sat-math-p3q66',
  prompt: 'The polynomial p(x) = x³ − 4x² − 7x + 10 has (x − 1) as a factor. Which of the following is also a factor of p(x)?',
  options: [
    { label: 'A', text: 'x + 5' }, { label: 'B', text: 'x − 2' },
    { label: 'C', text: 'x − 5' }, { label: 'D', text: 'x + 1' },
  ],
  theirAnswer: 'D',
  correctOption: 'C',
};

const ctxMiss = (extra = {}) => ({
  position: MISS.position, testId: MISS.testId, qLabel: MISS.qLabel, problemId: MISS.problemId,
  theirAnswer: 'D', skipped: false, correctOption: 'C', hasPrompt: true,
  key: keyForms(MISS), transferOwed: false, ...extra,
});

function run(raw, { prev = null, miss = ctxMiss() } = {}) {
  const messages = prev ? [{ role: 'assistant', content: prev }] : [];
  return decide(
    { messageType: 'answer_attempt', raw, confidence: 0.8, streaks: { giveUpCount: 0, recentCorrectCount: 0, recentWrongCount: 0 } },
    { type: 'unknown' },
    { phaseState: null, activeSkill: null, isCourseMode: true, actReviewMiss: miss, conversation: { messages } },
  );
}
const first = (d) => d.directives[0];
const joined = (d) => d.directives.join('\n');

describe('keyForms', () => {
  test('carries the letter and the choice text', () => {
    expect(keyForms(MISS)).toEqual({ letters: ['C'], text: 'x − 5', others: ['x + 5', 'x − 2', 'x + 1'] });
  });
  test('a grid-in falls back to the value', () => {
    expect(keyForms({ testId: 'psat-math', correctAnswer: '12' })).toEqual({ letters: [], text: '12' });
  });
  test('no key at all → null', () => {
    expect(keyForms({ testId: 'psat-math' })).toBeNull();
  });
});

describe('the student names the key → this reply advances', () => {
  test.each(['x-5', 'x − 5', 'C', 'c.', 'option C', 'the answer is x-5', 'I think it\'s C'])('%s', (msg) => {
    const d = run(msg);
    expect(first(d)).toMatch(/REVIEW QUESTION SOLVED/);
    expect(first(d)).toMatch(/<REVIEW_NEXT>/);
    expect(first(d)).toMatch(/do NOT write a new question/);
  });

  test('a factoring step that CONTAINS the choice is not naming it', () => {
    expect(joined(run('(x+2)(x-5)'))).not.toMatch(/REVIEW QUESTION SOLVED/);
  });

  test('their original wrong pick does not count', () => {
    expect(joined(run('D'))).not.toMatch(/REVIEW QUESTION SOLVED/);
  });

  test('with a transfer check owed, it routes to the bank practice, not an invented one', () => {
    const d = run('x-5', { miss: ctxMiss({ transferOwed: true }) });
    expect(first(d)).toMatch(/TRANSFER CHECK/);
    expect(first(d)).toMatch(/never one you make up/);
  });

  test('a missing question text never claims a solve', () => {
    expect(joined(run('C', { miss: ctxMiss({ hasPrompt: false }) }))).not.toMatch(/SOLVED/);
  });
});

describe('the tutor already confirmed it and the student asks for the next one', () => {
  const PREV = 'Absolutely right! The answer is indeed x−5, which is option C! Great job! Do you want to tackle another problem?';

  test('"yes please" after the confirmation advances', () => {
    const d = run('yes please', { prev: PREV });
    expect(first(d)).toMatch(/ALREADY SOLVED/);
    expect(first(d)).toMatch(/<REVIEW_NEXT>/);
    expect(first(d)).toMatch(/Do NOT invent a practice question/);
  });

  test('"ready" at the START of the review does not', () => {
    const d = run('ready', { prev: "Just say \"ready\" when you're set to pull up the first one!" });
    expect(joined(d)).not.toMatch(/SOLVED/);
  });

  test('confirming a factoring step that contains the choice text is not a solve', () => {
    const d = run('yes', { prev: "¡Excelente! That's correct! The factors (x+2)(x−5) expand back to x²−3x−10." });
    expect(joined(d)).not.toMatch(/SOLVED/);
  });
});

test('every review turn forbids inventing a question', () => {
  expect(joined(run('i didn\'t know it was a guess'))).toMatch(/THE ONLY REVIEW QUESTION IS THIS ONE/);
});

describe('an explicit move-on request at any length (student audit, 2026-10-15)', () => {
  // The tutor had just said "…which corresponds to option C. Great job! Now,
  // let's move on to the next question." The student asked to move on in a
  // full sentence; the ≤40-char check missed it and the tutor asked them to
  // walk through the item it had just confirmed.
  const CONFIRMED = 'That\'s exactly right! … which corresponds to option C. Great job! Now, let\'s move on to the next question.';
  const ASK = 'Ready. Please mark module 1 question 18 reviewed and take me to the next missed question.';

  test('advances, and forbids re-probing the finished item', () => {
    const d = run(ASK, { prev: CONFIRMED });
    expect(first(d)).toMatch(/^REVIEW QUESTION ALREADY SOLVED/);
    expect(first(d)).toMatch(/<REVIEW_NEXT>/);
    expect(first(d)).toMatch(/do NOT ask them to walk through or explain it again/);
  });

  test.each([
    'Can we move on to the next question now please, I think I understand it',
    'OK I get it — go on to the next one',
  ])('other phrasings: %s', (ask) => {
    expect(first(run(ask, { prev: CONFIRMED }))).toMatch(/^REVIEW QUESTION ALREADY SOLVED/);
  });

  test('asking to move on BEFORE the key was confirmed does not advance', () => {
    const d = run(ASK, { prev: 'What do you think the first step is? How can we write 32 as a power of 2?' });
    expect(joined(d)).not.toMatch(/ALREADY SOLVED/);
  });
});

/**
 * Site audit, 2026-12-06 (act-prep bootcamp, miss act-fable-topup1q281 — sin D
 * in a 9-12-15 triangle, key C = 4/5). Ten turns, 0 of 10 reviewed:
 *
 *   student: "its 4/5 because sin is opposite over hypotenuse so 12/15"
 *   tutor:   "Which trigonometric ratio uses the opposite side and the hypotenuse?…"
 *   student: "sin D = 12/15 = 4/5, choice C. can we go to the next missed question now?"
 *   tutor:   "…Which choice shows the same fraction as 12/15?"
 *
 * The key was recognised only when it was the WHOLE message, so an answer
 * given in a sentence named nothing, its confirmation was rewritten as a
 * leaked key, and only the model's tag could move the queue.
 */
describe('a key named in a sentence, and the advance that does not wait for the tag', () => {
  const { namesKey, reviewShouldAdvance } = require('../../utils/pipeline/decide');
  const TRIG = {
    options: [
      { label: 'A', text: '3/5' }, { label: 'B', text: '3/4' },
      { label: 'C', text: '4/5' }, { label: 'D', text: '4/3' },
    ],
    correctOption: 'C',
  };
  const key = keyForms(TRIG);
  const poly = keyForms(MISS);

  test.each([
    'its 4/5 because sin is opposite over hypotenuse so 12/15',
    'sin D = 12/15 = 4/5, choice C. can we go to the next missed question now?',
    'the answer is C',
    'so its 4/5 right?',
    'C',
    '4/5',
  ])('names the key: %s', (t) => expect(namesKey(t, key)).toBe(true));

  test.each([
    '3/5',
    'is it 3/5 or 4/5?',
    'i think its 3/5 not 4/5',
    'oh wait its out of the ones who went, so 24/54 = 4/9, B',
    'choice a',
    'its 3/4',
    'divide by 4/5',
    'what is a ratio',
    'ready',
  ])('does not name the key: %s', (t) => expect(namesKey(t, key)).toBe(false));

  test('the factoring step is still not the choice', () => {
    expect(namesKey('(x+2)(x-5)', poly)).toBe(false);
    expect(namesKey('x-5', poly)).toBe(true);
    expect(namesKey('so the other factor is x - 5', poly)).toBe(true);
  });

  const miss = (extra) => ({ hasPrompt: true, key, transferOwed: false, namedNow: false, keyNamed: false, ...extra });

  test('named this turn, nothing owed: advance with or without the tag', () => {
    expect(reviewShouldAdvance(miss({ namedNow: true, keyNamed: true }), 'C', {})).toBe(true);
  });
  test('named this turn but transfer practice is owed: the tutor runs it first', () => {
    expect(reviewShouldAdvance(miss({ namedNow: true, keyNamed: true, transferOwed: true }), 'C', {})).toBe(false);
  });
  test('named earlier, now asking to move on: advance even with practice owed', () => {
    const m = miss({ keyNamed: true, transferOwed: true });
    expect(reviewShouldAdvance(m, 'ok next question', {})).toBe(true);
    expect(reviewShouldAdvance(m, 'ready', {})).toBe(true);
    expect(reviewShouldAdvance(m, 'why is it not cosine?', {})).toBe(false);
  });
  test('never named: asking to move on advances nothing here', () => {
    expect(reviewShouldAdvance(miss(), 'next question', {})).toBe(false);
  });
  test('a disputed key holds the queue', () => {
    expect(reviewShouldAdvance(miss({ namedNow: true, keyNamed: true }), 'C', { keyDispute: { claimed: 'D' } })).toBe(false);
  });

  test('named earlier + "next": the directive says it is done', () => {
    const d = decide(
      { messageType: 'general_math', raw: 'ok next question', streaks: {}, contextSignals: [] },
      { type: 'no_answer', isCorrect: null },
      { actReviewMiss: { ...ctxMiss(), keyNamed: true }, conversation: { messages: [{ role: 'assistant', content: 'Which letter matches?' }] } }
    );
    expect(d.directives.join('\n')).toMatch(/ALREADY SOLVED/);
  });

  test('the progress payload bound for the browser carries no key', () => {
    const { buildProgressUpdate } = require('../../utils/progressState');
    const src = require('fs').readFileSync(require.resolve('../../utils/progressState'), 'utf8');
    expect(typeof buildProgressUpdate).toBe('function');
    expect(src).toMatch(/bootcamp:\s+require\('\.\/actReview'\)\.clientSafeBootcamp\(/);
  });
});
