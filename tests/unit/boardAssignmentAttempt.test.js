const { synthesizeBoardCommands, synthesizeFallbackPose, mergeWithLlmCommands } = require('../../utils/pipeline/boardSynthesizer');
const { settleBoardTurn } = require('../../utils/pipeline/boardSettle');
const { applyTurnToLedger } = require('../../utils/pipeline/boardLedger');

const message = 'I’m in Algebra 1 and I keep messing up negatives. Can you show me 3(x - 4) = 15 with a picture? I got 3x - 4 = 15.';
const tutorResponse = 'Distributing the 3 means it multiplies each term inside the parentheses.';
const pose = tex => ({ action: 'pose', tex });
const verify = tex => ({ action: 'verify', tex });
const compact = s => s.replace(/\s/g, '');

test.each([message, 'Solve 3(x-4)=15. I got 3x-4=15.', 'Show me 3(x-4)=15, I got 3x-4=15'])(
  'assignment wins over the attempted line: %s', studentMessage => {
    const input = { studentMessage, tutorResponse };
    const synth = synthesizeBoardCommands(input);
    expect(compact(synth.find(c => c.action === 'pose').tex)).toBe('3(x-4)=15');
    expect(compact(synthesizeFallbackPose(input).tex)).toBe('3(x-4)=15');
    const commands = mergeWithLlmCommands([pose('3x-4=15')], synth).all;
    const turn = settleBoardTurn({ message: studentMessage, commands });
    expect(turn.commands.filter(c => c.action === 'pose')).toHaveLength(1);
    expect(compact(turn.pin.tex)).toBe('3(x-4)=15');
    expect(turn.ledger.current.problemTex).toBe(turn.pin.tex);
    expect(turn.ledger.completed).toHaveLength(0);
    expect(JSON.stringify(turn.commands)).not.toContain('x=9');
  });

test('a restored bad pin cannot get a green check or seal as solved', () => {
  const pinTex = '3x-4=15';
  const ledger = applyTurnToLedger(null, [pose(pinTex), { action: 'resolve', tex: '3x=27' }]);
  const turn = settleBoardTurn({ ledger, pinTex, message: '9', lastBoardAction: 'resolve', commands: [verify('x=9')] });
  expect(turn.commands).toEqual([]);
  expect(turn.pin).toBe('keep');
  expect(turn.lastBoardAction).toBe('resolve');
  expect(turn.ledger.current.steps).toEqual(ledger.current.steps);
  const next = applyTurnToLedger(turn.ledger, [{ action: 'clear' }]);
  expect(next.completed[0].solved).toBe(false);
});

test.each(['9', '9=x', 'x=27/3'])('same-turn conflict: %s', tex => {
  const turn = settleBoardTurn({commands: [pose('3x-4=15'), verify(tex)]});
  expect(turn.commands).toEqual([pose('3x-4=15')]);
});

test('the actual assignment closes normally after a valid transformation', () => {
  const intro = settleBoardTurn({message, commands: synthesizeBoardCommands({studentMessage: message, tutorResponse})});
  const next = settleBoardTurn({ledger: intro.ledger, pinTex: intro.pin.tex, commands: [{action:'resolve',tex:'3x=27'}]});
  const done = settleBoardTurn({ledger: next.ledger, pinTex: intro.pin.tex, message:'9', commands:[verify('x=9')]});
  expect(done.pin).toBeNull();
  expect(done.ledger.current.steps.at(-1).action).toBe('verify');
});

test.each([['3(x-4)=15','x=27/3'], ['x^2=81','x=9'], ['2x+y=5','x=9'], ['x+4=13','9']])(
  'retain correct or out-of-scope judgments for %s and %s', (pinTex, tex) => {
    expect(settleBoardTurn({pinTex, commands:[verify(tex)]}).lastBoardAction).toBe('verify');
  });

test('a guarded model verify is still checked against the visible equation', () => {
  const { enforcePedagogyRule } = require('../../utils/boardCommandGuard');
  const pinTex = '3x-4=15';
  const { allowed } = enforcePedagogyRule({
    commands: [verify('x=9')], userMessage: '9', pinnedProblemTex: pinTex,
    focusProblemTex: pinTex, lastBoardActionInConversation: 'resolve',
  });
  expect(settleBoardTurn({ commands: allowed, pinTex }).commands).toEqual([]);
});

test('grouping survives merge and deduplication while typographic differences fold', () => {
  const { dropRedundantPoses } = require('../../utils/pipeline/boardSynthesizer');
  const given = pose('3(x-4)=15');
  const styled = pose('3\\left(x−4\\right) = 15');
  const work = pose('3x−4=15');
  const merged = mergeWithLlmCommands([work, styled], [given]).all;
  expect(merged).toEqual([work, styled]);
  expect(dropRedundantPoses(merged, '3x-4=15').kept).toEqual([styled]);
  expect(settleBoardTurn({message, commands: merged}).commands).toEqual([styled]);
});

test('the explicit request replaces a prior unrelated exercise', () => {
  const commands = synthesizeBoardCommands({
    studentMessage: message, tutorResponse, pinnedProblem: '4x=12', lastBoardAction: 'pose',
  });
  expect(commands[0].action).toBe('clear');
  expect(compact(commands[1].tex)).toBe('3(x-4)=15');
});

test('the guard does not upgrade a bare substep to solved', () => {
  const turn = settleBoardTurn({pinTex:'3(x-4)=15', commands:[{action:'resolve',tex:'9'}]});
  expect(turn.lastBoardAction).not.toBe('verify');
});

test('the recorded sequence stays on one card through guard, merge, dedupe, verification and archive', () => {
  const { enforcePedagogyRule } = require('../../utils/boardCommandGuard');
  const { dropRedundantPoses } = require('../../utils/pipeline/boardSynthesizer');
  let ledger = null, pinTex = null, lastBoardAction = null;
  function turn(text, model, synthesized = []) {
    const guard = commands => enforcePedagogyRule({
      commands, userMessage: text, lastBoardActionInConversation: lastBoardAction,
      pinnedProblemTex: pinTex, focusProblemTex: ledger?.current?.problemTex,
    }).allowed;
    const merged = mergeWithLlmCommands(guard(model), guard(synthesized)).all;
    const commands = dropRedundantPoses(merged, pinTex).kept;
    const result = settleBoardTurn({ message: text, commands, ledger, pinTex, lastBoardAction });
    ledger = result.ledger;
    lastBoardAction = result.lastBoardAction;
    if (result.pin !== 'keep') pinTex = result.pin?.tex || null;
  }
  turn(message, [pose('3x-4=15')], synthesizeBoardCommands({ studentMessage: message, tutorResponse }));
  turn('I think -12 so 3x - 12 = 15.', [{ action: 'resolve', tex: '3x-12=15' }]);
  turn('add 12 to both sides so 3x = 27 and x = 27/3. is that right?', [
    { action: 'apply', op: 'add 12 to both sides' }, { action: 'resolve', tex: '3x=27' },
  ]);
  expect(compact(pinTex)).toBe('3(x-4)=15');
  turn('9', [verify('x=9')]);
  expect(pinTex).toBeNull();
  expect(ledger.completed).toHaveLength(0);
  expect(compact(ledger.current.problemTex)).toBe('3(x-4)=15');
  expect(ledger.current.steps.map(c => c.action)).toEqual(['resolve', 'apply', 'resolve', 'verify']);
  const archived = applyTurnToLedger(ledger, [{ action: 'clear' }]);
  expect(archived.completed[0].solved).toBe(true);
});

describe('live workspace and restored ledger agree', () => {
  const { ledgerToTurns } = require('../../public/js/living-workspace/core/ledgerReplay');
  test.each([
    ['My homework is 5(x+2)=20. I got 5x+2=20.', '5(x+2)=20', '5x+2=20'],
    ['I got 3x-4=15 but the question was 3(x-4)=15.', '3(x-4)=15', '3x-4=15'],
    ['I wrote -2x-6=10. The original equation is -2(x-3)=10.', '-2(x-3)=10', '-2x-6=10'],
    ['Solve 2(x+5)=18. I wrote 2x+5=18.', '2(x+5)=18', '2x+5=18'],
    ['Show me -2(x-3)=10. I tried -2x-6=10.', '-2(x-3)=10', '-2x-6=10'],
    ['Solve 4(x-2)=12. I found 4x+8=12.', '4(x-2)=12', '4x+8=12'],
  ])('%s', (studentMessage, given, attempt) => {
    const input = { studentMessage, tutorResponse };
    const generated = synthesizeBoardCommands(input);
    expect(compact(synthesizeFallbackPose(input).tex)).toBe(given);
    const commands = mergeWithLlmCommands([pose(attempt)], generated).all;
    const result = settleBoardTurn({ message: studentMessage, commands });
    const replay = ledgerToTurns(JSON.parse(JSON.stringify(result.ledger))).flat();
    for (const batch of [result.commands, replay]) {
      expect(batch.filter(c => c.action === 'pose').map(c => compact(c.tex))).toEqual([given]);
    }
    expect(compact(result.pin.tex)).toBe(given);
    expect(result.ledger.completed).toHaveLength(0);
  });

  test('unlabelled consecutive steps are not a new assignment', () => {
    const { assignmentAndAttempt } = require('../../utils/pipeline/boardSynthesizer');
    expect(assignmentAndAttempt('I got 3x=27 then x=9')).toBeNull();
  });

  test.each([
    ['3(x-4)=15', '9', 'x=9'],
    ['-2(x-3)=10', '-2', 'x=-2'],
    ['4y+3=11', '2', 'y=2'],
    ['2x=1', '1/2', 'x=\\frac{1}{2}'],
  ])('one answer only for %s', (pinTex, answer, expected) => {
    const synth = synthesizeBoardCommands({
      pinnedProblem: pinTex, lastBoardAction: 'resolve', studentMessage: answer,
      tutorResponse: 'Yes, that checks out!', diagnosis: { isCorrect: true, correctAnswer: answer },
    });
    expect(synth.map(c => compact(c.tex))).toEqual([expected]);
    const commands = mergeWithLlmCommands([verify(expected)], synth).all;
    const ledger = applyTurnToLedger(null, [pose(pinTex)]);
    const result = settleBoardTurn({ pinTex, ledger, commands, message: answer, lastBoardAction: 'resolve' });
    expect(result.pin).toBeNull();
    for (const batch of [result.commands, ledgerToTurns(result.ledger).flat()]) {
      expect(batch.filter(c => c.action === 'verify').map(c => compact(c.tex))).toEqual([expected]);
    }
  });
});

test('a model cannot close a card by appending an answer to the pinned equation', () => {
  const pinTex = '3(x - 4) = 15';
  const chain = verify('3(x−4)=15=9');
  const settle = commands => settleBoardTurn({ pinTex, commands, lastBoardAction: 'resolve', message: '9' });
  expect(settle([chain]).commands).toEqual([]);
  expect(settle([chain]).pin).toBe('keep');
  expect(settle([chain, verify('x=9')]).commands).toEqual([verify('x=9')]);
  expect(settle([verify('3(9-4)=15')]).lastBoardAction).toBe('verify');
});
