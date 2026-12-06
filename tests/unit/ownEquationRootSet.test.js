/**
 * Every root of the student's OWN equation, named by variable, is correct —
 * whatever sub-question the tutor asked last.
 *
 * Landing-page preview, 2026-12-06:
 *   visitor: "solve x^2 - 5x + 6 = 0"
 *   tutor:   "…what two numbers multiply to 6 and add to −5?"
 *   visitor: "x = 2 and x = 3"
 *   tutor:   "2 and 3 do multiply to 6, but their sum is 5, not −5…"
 *
 * Nothing was pinned, the newer tutor question retired the scan, and a correct
 * solution was read as a wrong answer to the sub-question — on the page whose
 * whole job is the first impression.
 */
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'sk-test';

jest.mock('../../utils/openaiClient', () => ({
  callLLM: jest.fn(async () => { throw new Error('no model in this test'); }),
  callLLMStructured: jest.fn(async () => { throw new Error('no model in this test'); }),
  callLLMStream: jest.fn(async () => { throw new Error('no model in this test'); }),
  generateEmbedding: jest.fn(async () => null),
}));

const { observeAndDiagnose } = require('../../utils/pipeline');

const history = (last) => ([
  { role: 'user', content: 'solve x^2 - 5x + 6 = 0' },
  { role: 'assistant', content: "Let's factor it. What two numbers multiply to \\(6\\) and add to \\(-5\\)?" },
  { role: 'user', content: 'idk just tell me the answer please' },
  { role: 'assistant', content: "I won't hand it over, but here's a start: which pairs of numbers multiply to \\(6\\)?" },
  { role: 'user', content: last },
]);

async function grade(last, pin = null) {
  const ctx = {
    user: { firstName: 'T', _id: 'u1' },
    conversation: { messages: history(last), boardProblem: pin ? { tex: pin } : null },
    activeSkill: null,
  };
  const { diagnosis } = await observeAndDiagnose(last, ctx, {});
  return diagnosis;
}

describe('named roots of the student\'s own equation, nothing pinned', () => {
  beforeAll(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); jest.spyOn(console, 'error').mockImplementation(() => {}); });
  afterAll(() => jest.restoreAllMocks());

  test.each(['x = 2 and x = 3', 'x=3 or x=2', 'so x = 2, x = 3'])('"%s" is verified correct', async (m) => {
    const d = await grade(m);
    expect(d.isCorrect).toBe(true);
    expect(d.verificationSource).toBe('root_set');
  });

  // Affirm-only: this tier never rejects. Anything short of the full named
  // set is left to the tiers that read the tutor's question.
  test.each([
    'x = 2 and x = 4',      // one wrong root
    'x = -2 and x = -3',    // the factor pair with the roots' signs flipped
    'x = 2',                // one root only
    '2 and 3',              // a bare pair is as likely the answer to the sub-question
  ])('"%s" gets no verdict from this tier', async (m) => {
    const d = await grade(m);
    expect(d.isCorrect).not.toBe(false);
    expect(d.verificationSource).not.toBe('root_set');
  });

  test('with a pin, the pin still rules (unchanged)', async () => {
    const d = await grade('x = 2 and x = 3', 'x^2 - 5x + 6 = 0');
    expect(d.isCorrect).toBe(true);
  });
});
