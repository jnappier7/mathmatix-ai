/**
 * Owner's phone, 2026-11-28, board on, a fractions session:
 *
 *   PROBLEM  5/6                      ← the problem was 5/6 + 1/4
 *     ↗ 1/4                           ← a "move" that names no move
 *     1  13/12                        ← the right answer, shown as a step
 *     ✓ 2/2   ANSWER · Solved         ← the reply to a side question
 *
 * and, a few turns earlier, the student's own answer −1/2 pinned as the
 * problem it was answering. The pin is the grader's anchor (board on or off),
 * so the correct 13/12 was graded against "5/6" and the tutor told the student
 * their conversion had a slip.
 *
 * One hole: anything that parsed as math could be posed, and a lone number
 * parses. A VALUE IS NOT A PROBLEM (utils/pipeline/boardValue.js).
 */
process.env.WORK_BOARD = 'on';

const fs = require('fs');
const path = require('path');
const V = require('../../utils/pipeline/boardValue');
const synth = require('../../utils/pipeline/boardSynthesizer');
const { enforcePedagogyRule } = require('../../utils/boardCommandGuard');
const { settleBoardTurn } = require('../../utils/pipeline/boardSettle');
const { rehydrateResponse } = require('../../utils/piiAnonymizer');

const F = String.raw;

// One turn through the stages the pipeline runs, in its order: synthesize →
// guard → merge with the model's cards → settle. `model` = cards the tutor
// model sent itself (they pass the same guard).
function makeSession(greeting) {
  const conv = { lastBoardAction: null, boardProblem: null, boardLedger: null };
  const users = []; const tutors = [greeting];
  return {
    conv,
    turn(message, reply, { isCorrect = null, model = [] } = {}) {
      const pin = conv.boardProblem && conv.boardProblem.tex;
      const guard = (commands) => enforcePedagogyRule({
        commands, userMessage: message,
        recentUserMessages: users.slice(-2).map((c) => ({ role: 'user', content: c })),
        lastBoardActionInConversation: conv.lastBoardAction, tutorReplyText: reply,
        pinnedProblemTex: pin, focusProblemTex: conv.boardLedger && conv.boardLedger.current && conv.boardLedger.current.problemTex,
        boardLines: ((conv.boardLedger && conv.boardLedger.current && conv.boardLedger.current.steps) || []).map((s) => s.tex).filter(Boolean),
      }).allowed;
      const made = synth.synthesizeBoardCommands({
        studentMessage: message, tutorResponse: reply, diagnosis: { isCorrect }, observation: {},
        lastBoardAction: conv.lastBoardAction, pinnedProblem: pin, recentAssistantMessages: tutors.slice(-3),
      });
      const cmds = synth.mergeWithLlmCommands(guard(model), guard(made)).all;
      const st = settleBoardTurn({ commands: cmds, message, tutorText: reply, pinTex: pin, lastBoardAction: conv.lastBoardAction, ledger: conv.boardLedger, now: new Date(0) });
      conv.lastBoardAction = st.lastBoardAction;
      if (st.pin !== 'keep') conv.boardProblem = st.pin ? { tex: st.pin.tex } : null;
      conv.boardLedger = st.ledger;
      users.push(message); tutors.push(reply);
      return st.commands;
    },
    pin: () => conv.boardProblem && conv.boardProblem.tex,
  };
}

const GREETING = F`Hey! Fractions were a little uneven last time, but those moments of clarity give us something to build on: what is \(-\frac{3}{4} + \frac{1}{2}\)? Or you can choose another topic; AP Calculus AB is there if you want to open it.`;
const T_WRONG = F`I see how you got \(-\frac{1}{2}\), and the negative sign makes sense. The key move is combining \(-\frac{3}{4}\) with \(\frac{1}{2}\): what denominator did you use to rewrite the halves as fourths?`;
const T_NEXT = F`Yes, \(-\frac{1}{4}\) is right. Now transfer that idea to a music scenario: a soundtrack is \(\frac{5}{6}\) complete, and you add \(\frac{1}{4}\) more. What fraction of the soundtrack is complete?`;
const S_ASKS = F`Do you mean \frac{1}{4} of the soundtrack or \frac{1}{4} of what is left after the \frac{5}{6}`;
const T_CLARIFIES = F`Good distinction: I meant add a fixed \(\frac{1}{4}\) of the whole soundtrack, not a quarter of what remains. So what is \(\frac{5}{6} + \frac{1}{4}\)?`;
const T_SIDE = F`You're right that the sum is longer than a whole. What do you multiply the numerator by when you multiply the denominator by 2?`;
const T_DONE = F`Exactly, 6 doubles to 12, so the numerator 5 must also be multiplied by 2.`;

describe('the session, replayed', () => {
  test('the problem is the question the tutor asked — never the answer the student gave', () => {
    const s = makeSession(GREETING);
    const cards = s.turn(F`-\frac{1}{2}`, T_WRONG, { isCorrect: false });
    expect(cards).toEqual([{ action: 'pose', tex: '-3/4 + 1/2' }]);
    expect(V.valueOf(s.pin())).toEqual({ n: -1, d: 4 });
  });

  test('the right answer closes that card, however the keyboard spelled it', () => {
    const s = makeSession(GREETING);
    s.turn(F`-\frac{1}{2}`, T_WRONG, { isCorrect: false });
    const cards = s.turn(F`-\frac{1}{4}`, T_NEXT, { isCorrect: true });
    expect(cards.map((c) => c.action)).toEqual(['verify']);
    expect(cards[0].tex).toBe(F`-3/4 + 1/2 = -\frac{1}{4}`);
    expect(s.pin()).toBeNull();
  });

  test('"what is left after the 5/6" is not a new problem called 5/6', () => {
    const s = makeSession(GREETING);
    s.turn(F`-\frac{1}{2}`, T_WRONG, { isCorrect: false });
    s.turn(F`-\frac{1}{4}`, T_NEXT, { isCorrect: true });
    const cards = s.turn(S_ASKS, T_CLARIFIES);
    expect(cards).toEqual([{ action: 'pose', tex: '5/6 + 1/4' }]);
    for (const c of cards) expect(V.isBareValue(c.tex)).toBe(false);
  });

  test('13/12 solves 5/6 + 1/4; the reply to a side question does not', () => {
    const s = makeSession(GREETING);
    s.turn(F`-\frac{1}{2}`, T_WRONG, { isCorrect: false });
    s.turn(F`-\frac{1}{4}`, T_NEXT, { isCorrect: true });
    s.turn(S_ASKS, T_CLARIFIES);
    expect(s.turn(F`But \frac{5}{6}+\frac{1}{4} is langer than a whole`, 'Can you show me the step you used?')).toEqual([]);
    const solved = s.turn(F`\frac{13}{12}`, T_SIDE, { isCorrect: true });
    expect(solved).toEqual([{ action: 'verify', tex: F`5/6 + 1/4 = \frac{13}{12}` }]);
    expect(s.turn('2/2', T_DONE, { isCorrect: true })).toEqual([]);
    const led = s.conv.boardLedger;
    expect(led.completed.map((p) => p.problemTex)).toEqual(['-3/4 + 1/2']);
    expect(led.current.problemTex).toBe('5/6 + 1/4');                // the card on screen…
    expect(JSON.stringify(led.current)).toContain(F`\\frac{13}{12}`); // …holds the real answer
    expect(JSON.stringify(led)).not.toContain('2/2');
  });

  test('the same holds when the MODEL sends the bad cards itself', () => {
    const s = makeSession(GREETING);
    s.turn(F`-\frac{1}{2}`, T_WRONG, { isCorrect: false });
    s.turn(F`-\frac{1}{4}`, T_NEXT, { isCorrect: true });
    // a pose of the lone 5/6, a "move" that is only a number
    const cards = s.turn(S_ASKS, T_CLARIFIES, { model: [{ action: 'clear' }, { action: 'pose', tex: '5/6' }, { action: 'apply', op: F`\frac{1}{4}` }] });
    expect(cards.filter((c) => c.action === 'pose').map((c) => c.tex)).toEqual(['5/6 + 1/4']);
    expect(cards.some((c) => c.action === 'apply')).toBe(false);
    // "2/2" sent as the ANSWER while the real one has not been given
    const side = s.turn('2/2', T_DONE, { isCorrect: true, model: [{ action: 'verify', tex: '2/2' }] });
    expect(side.some((c) => c.action === 'verify')).toBe(false);
    expect(s.pin()).toBe('5/6 + 1/4');
  });
});

describe('a value is not a problem', () => {
  test('what counts as one value', () => {
    for (const t of ['5/6', '-1 / 2', F`-\frac{1}{2}`, F`3\frac{1}{2}`, '3 1/2', '0.75', '12', '-7', 'x']) expect(V.isBareValue(t)).toBe(true);
    for (const t of ['5/6 + 1/4', F`\frac{5}{6}+\frac{1}{4}`, '2x = 4', F`\sqrt{50}`, '2^3', '(3)(4)', '3 - 5', F`\text{What is the area?}`, '']) expect(V.isBareValue(t)).toBe(false);
  });

  test('a value is posed only when the words ask for something to be done to it', () => {
    expect(V.isPosable('12/18', 'simplify 12/18')).toBe(true);
    expect(V.isPosable('3/4', 'write 3/4 as a decimal')).toBe(true);
    expect(V.isPosable('5/6', 'of what is left after the 5/6')).toBe(false);
    expect(V.isPosable('-1/2', '-1/2')).toBe(false);
    expect(V.isPosable('5/6 + 1/4', 'anything')).toBe(true);
    expect(synth._detectStudentStatedProblem('simplify 12/18')).toMatchObject({ tex: expect.stringMatching(/12\s*\/\s*18/) });
    expect(synth._detectStudentStatedProblem('-1/2')).toBeNull();
    expect(synth._detectStudentStatedProblem('7')).toBeNull();
  });

  test('exact arithmetic on what a card prints', () => {
    expect(V.valueOf(F`\frac{5}{6}+\frac{1}{4}`)).toEqual({ n: 13, d: 12 });
    expect(V.valueOf(F`3\frac{1}{2} \times 2\frac{2}{7}`)).toEqual({ n: 8, d: 1 });
    expect(V.valueOf('-3/4 + 1/2')).toEqual({ n: -1, d: 4 });
    expect(V.valueOf('0.1 + 0.2')).toEqual({ n: 3, d: 10 });
    expect(V.valueOf(F`\frac{2}{3} \div \frac{4}{9}`)).toEqual({ n: 3, d: 2 });
    for (const t of ['2x + 1', 'x = 3', '1/0', F`\sqrt{2}`, '2^3', '', '3 +']) expect(V.valueOf(t)).toBeNull();
  });

  test('answersArithmetic: yes, no, or no opinion — never a guess', () => {
    expect(V.answersArithmetic(F`\frac{13}{12}`, '5/6 + 1/4')).toBe(true);
    expect(V.answersArithmetic('1 1/12', '5/6 + 1/4')).toBe(true);
    expect(V.answersArithmetic('-0.25', '-3/4 + 1/2')).toBe(true);
    expect(V.answersArithmetic('2/2', '5/6 + 1/4')).toBe(false);
    expect(V.answersArithmetic('13/12', '5/6')).toBeNull();          // a lone value is not a problem
    expect(V.answersArithmetic('x = 6', '2x = 12')).toBeNull();      // an equation: the other rule's job
    expect(V.answersArithmetic('6', '2x = 12')).toBeNull();
  });

  test('"what is" opens a problem only when math follows it', () => {
    const next = (msg) => synth.synthesizeBoardCommands({ studentMessage: msg, tutorResponse: 'Ok.', diagnosis: {}, observation: {}, lastBoardAction: 'pose', pinnedProblem: '2x + 3 = 11' });
    expect(next('what is left after the 5/6')).toEqual([]);
    expect(next('what is the next step')).toEqual([]);
    expect(next('what is 3/4 + 1/8').map((c) => c.action)).toEqual(['clear', 'pose']);
  });
});

describe('beside the board, same screenshots', () => {
  test('a placeholder the model wrote back damaged still becomes the name', () => {
    expect(rehydrateResponse('Hey, [Student. Late Saturday, so let’s keep this low-pressure.', 'Jo')).toBe('Hey, Jo. Late Saturday, so let’s keep this low-pressure.');
    expect(rehydrateResponse('Hi [Student]!', 'Jo')).toBe('Hi Jo!');
    expect(rehydrateResponse('Great job [Student', 'Jo')).toBe('Great job Jo');
    expect(rehydrateResponse('group [Student 3] with [Student 7]', 'Jo')).toBe('group [Student 3] with [Student 7]');   // a roster label is not ours
    expect(rehydrateResponse('[Students] all', 'Jo')).toBe('[Students] all');
  });

  test('the run of right answers is shown once, and not on top of the send button', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../public/css/gamification-surfacing.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const chip = css.match(/\.combo-chip\s*\{[^}]*\}/)[0];
    expect(chip).toMatch(/bottom:\s*calc\(var\(--mm-composer-top/);       // above the composer, wherever it ends
    expect(css).not.toMatch(/\.combo-chip\s*\{[^}]*bottom:\s*\d+px/);      // no flat offset, at any width
    const js = fs.readFileSync(path.join(__dirname, '../../public/js/script.js'), 'utf8').replace(/\/\/[^\n]*/g, '');
    expect(js).not.toMatch(/streak-badge|heating-up|on-fire/);             // the send button is a send button
  });
});
