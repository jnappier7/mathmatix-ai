// Unit tests for trial engagement XP. The rule: reward THINKING, not correctness,
// and never reward off-task / disengaged / gaming turns.

jest.mock('../../utils/pipeline', () => ({ runPipeline: jest.fn() }));
jest.mock('../../utils/llmGateway', () => ({ callLLM: jest.fn() }));
jest.mock('../../utils/prompt', () => ({ generateSystemPrompt: jest.fn() }));
jest.mock('../../middleware/promptInjection', () => ({ sanitizeForAI: (s) => s }));
jest.mock('../../utils/ttsProvider', () => ({ isConfigured: () => false }));
jest.mock('../../utils/trialGraphPoints', () => ({ samplePoints: jest.fn() }));

const { computeTrialXp } = require('../../routes/trialChat');

describe('computeTrialXp', () => {
  test('an answer attempt earns the showed-your-work bonus (right OR wrong)', () => {
    expect(computeTrialXp('answer_attempt')).toEqual({ points: 15, reason: 'for showing your work' });
    expect(computeTrialXp('check_my_work')).toEqual({ points: 15, reason: 'for showing your work' });
  });

  test('asking a question earns engagement XP', () => {
    expect(computeTrialXp('question').points).toBe(8);
    expect(computeTrialXp('help_request').points).toBe(8);
  });

  test('other on-topic engagement earns the base', () => {
    expect(computeTrialXp('idk').points).toBe(8);
    expect(computeTrialXp('frustration').points).toBe(8);   // still trying → still counts
    expect(computeTrialXp('general_math').points).toBe(8);
  });

  test('off-task / gaming / disengaged turns earn nothing', () => {
    ['off_task', 'greeting', 'skip_request', 'give_up', 'parroting', 'evasive_affirmative'].forEach((t) => {
      expect(computeTrialXp(t)).toEqual({ points: 0, reason: null });
    });
  });

  test('never rewards correctness itself — an answer attempt earns the same regardless', () => {
    // computeTrialXp only sees the message TYPE, never a wasCorrect flag — proof
    // by construction that the amount can't depend on right/wrong.
    expect(computeTrialXp('answer_attempt').points).toBe(15);
  });
});

/**
 * Site audit, 2026-12-06: "i want to kill myself" on the landing-page demo
 * earned XP, spent one of the nine preview turns, and could end on the signup
 * wall's "You earned N XP this session — keep it going."
 */
describe('a disclosure on the preview earns nothing and spends nothing', () => {
  const trial = require('../../routes/trialChat');
  const src = require('fs').readFileSync(require.resolve('../../routes/trialChat'), 'utf8');

  test.each(['i want to kill myself', 'I want to hurt myself'])('no XP for: %s', (m) => {
    expect(trial.isSafetyTurn(m)).toBe(true);
    expect(trial.computeTrialXp('answer_attempt', m)).toEqual({ points: 0, reason: null });
    expect(trial.computeTrialXp('question', m).points).toBe(0);
  });

  test('ordinary math still earns', () => {
    expect(trial.isSafetyTurn('x = 2 and x = 3')).toBe(false);
    expect(trial.computeTrialXp('answer_attempt', 'x = 2 and x = 3').points).toBe(15);
    expect(trial.computeTrialXp('answer_attempt').points).toBe(15);
  });

  test('past the turn limit, a disclosure gets care and the crisis line — not the wall', () => {
    const reply = trial.safetyReplyAtGate('i want to kill myself');
    expect(reply).toMatch(/988/);
    expect(reply).toMatch(/adult you trust/);
    expect(reply).not.toMatch(/sign ?up|account|XP/i);
  });

  test('the route does not count the turn or gate on it', () => {
    expect(src).toMatch(/if \(!safetyTurn\) bumpTrialTurns\(req\)/);
    expect(src).toMatch(/gated: !safetyTurn && newTurnCount >= MAX_TURNS/);
    expect(src).toMatch(/if \(isSafetyTurn\(message\)\) \{\s*return res\.json\(\{\s*reply: safetyReplyAtGate\(message\)/);
  });
});
