/**
 * A session summary may say only what the session's record backs.
 *
 * Owner's admin screen, 2026-12-02: an account one minute old with 0 tutoring
 * minutes and 0 XP carried a stored summary saying the student "engaged in a
 * variety of mathematical concepts" and "demonstrated a solid grasp of some
 * concepts". Parents and teachers read these as a report on the child.
 *
 * Three generators write summaries (session end, the live feed, the archive
 * job); each is held to the same checks here, with the model mocked to say
 * the worst thing it has said.
 */

jest.mock('../../utils/llmGateway', () => ({ callLLM: jest.fn() }));

const { callLLM } = require('../../utils/llmGateway');
const {
  unsupportedClaims, factualSummary, isPlaceholderSummary,
} = require('../../utils/summaryText');
const { generateSessionSummary, generateLiveSummary } = require('../../utils/activitySummarizer');
const { generateSummary } = require('../../utils/summaryService');
const { shapeRecentSessions } = require('../../utils/parentSessionList');

// The summary from the screenshot, word for word.
const INVENTED = 'In this math tutoring session, Eliza engaged in a variety of mathematical concepts. '
  + 'The focus was on understanding foundational principles, and Eliza actively participated in discussions '
  + 'about problem-solving strategies. While Eliza demonstrated a solid grasp of some concepts, there were '
  + 'areas that required further clarification and practice.';

const reply = (text) => ({ choices: [{ message: { content: text } }] });
const promptOf = (call) => call[1].map(m => m.content).join('\n');

const GREETING_ONLY = [{ role: 'assistant', content: 'Hi Eliza! What are we working on today?' }];
const SMALL_TALK = [
  { role: 'assistant', content: 'Hi Eliza! What are we working on today?' },
  { role: 'user', content: 'hey whats up' },
  { role: 'assistant', content: 'Not much! Got any math to do?' },
];
const GRADED = [
  { role: 'assistant', content: 'Let us solve 2x + 3 = 7, Ana.' },
  { role: 'user', content: 'x = 2' },
  { role: 'assistant', content: 'Yes. Now try 3x - 5 = 10.', problemResult: 'correct' },
  { role: 'user', content: 'x = 3' },
  { role: 'assistant', content: 'Check that one: what is 3 times 3, minus 5?', problemResult: 'incorrect' },
];

beforeEach(() => {
  callLLM.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => console.warn.mockRestore());

describe('unsupportedClaims', () => {
  test('the screenshot summary fails on every count it can', () => {
    expect(unsupportedClaims(INVENTED, { transcript: 'Tutor: Hi Eliza!\nStudent: hey' })).toEqual([
      'praise_without_a_correct_answer',
      'trouble_without_a_wrong_answer',
      'names_nothing_specific',
    ]);
  });

  test('praise needs an answer graded correct', () => {
    const text = 'Ana showed a strong understanding of linear equations.';
    const ev = { transcript: '', topic: 'linear equations' };
    expect(unsupportedClaims(text, { ...ev, attempted: 0, correct: 0 })).toContain('praise_without_a_correct_answer');
    expect(unsupportedClaims(text, { ...ev, attempted: 2, correct: 0 })).toContain('praise_without_a_correct_answer');
    expect(unsupportedClaims(text, { ...ev, attempted: 2, correct: 2 })).toEqual([]);
  });

  test('trouble needs a wrong answer or a detected struggle', () => {
    const text = 'Ana struggled with negative coefficients.';
    expect(unsupportedClaims(text, { transcript: '' })).toContain('trouble_without_a_wrong_answer');
    expect(unsupportedClaims(text, { transcript: '', attempted: 3, correct: 3 })).toContain('trouble_without_a_wrong_answer');
    expect(unsupportedClaims(text, { transcript: '', attempted: 3, correct: 2 })).toEqual([]);
    expect(unsupportedClaims(text, { transcript: '', struggled: true })).toEqual([]);
  });

  test('a number must be one the summarizer was shown', () => {
    const ev = { transcript: 'Tutor: solve 2x + 3 = 7\nStudent: x = 2', attempted: 1, correct: 1, minutes: 12 };
    expect(unsupportedClaims('Ana solved 2x + 3 = 7 and found x = 2.', ev)).toEqual([]);
    expect(unsupportedClaims('Ana answered 1 of 1 in 12 minutes (100%).', ev)).toEqual([]);
    expect(unsupportedClaims('Ana completed 5 problems.', ev)).toEqual(['number_not_in_the_session']);
    // The counts are not known numbers when nothing was graded.
    expect(unsupportedClaims('Ana completed 0 problems.', { transcript: 'hi' })).toEqual([]);
    expect(unsupportedClaims('Ana got 1 right.', { transcript: 'hi' })).toEqual(['number_not_in_the_session']);
  });

  test('plain descriptions of real work pass', () => {
    const ev = { transcript: 'Student: how do I find the area of a rectangle 3 by 4?', topic: 'geometry' };
    expect(unsupportedClaims('Ana asked how to find the area of a rectangle that is 3 by 4.', ev)).toEqual([]);
    expect(unsupportedClaims('Ana greeted the tutor and did not start a problem.', { transcript: 'hey' })).toEqual([]);
    // "several topics" is allowed on the way to naming one.
    expect(unsupportedClaims('Ana covered several topics, mostly geometry.', ev)).toEqual([]);
  });
});

describe('factualSummary', () => {
  test('counts and topic only', () => {
    expect(factualSummary({ name: 'Eliza', topic: 'mathematics', studentTurns: 0 }))
      .toBe('Eliza opened a session but did not send a message.');
    expect(factualSummary({ name: 'Eliza', topic: 'mathematics', studentTurns: 1 }))
      .toBe('Eliza sent the tutor 1 message.');
    expect(factualSummary({ name: 'Eliza', topic: 'fractions', minutes: 4, studentTurns: 3 }))
      .toBe('Eliza worked on fractions for 4 minutes.');
    expect(factualSummary({ topic: 'mathematics', attempted: 6, correct: 3, studentTurns: 6 }))
      .toBe('The student worked on math problems. They answered 3 of 6 correctly (50%).');
  });

  test('every fallback passes its own checks', () => {
    for (const facts of [
      { name: 'Eliza', topic: 'mathematics', studentTurns: 0 },
      { name: 'Eliza', topic: 'mathematics', studentTurns: 2 },
      { name: 'Ana', topic: 'linear equation', minutes: 9, attempted: 2, correct: 1, studentTurns: 2 },
    ]) {
      const text = factualSummary(facts);
      // The turn count is the one number here that is not a graded count.
      expect(unsupportedClaims(text, { ...facts, transcript: String(facts.studentTurns) })).toEqual([]);
    }
  });
});

describe('generateSessionSummary (session end)', () => {
  test('a session the student never spoke in is not sent to a model', async () => {
    const out = await generateSessionSummary({ messages: GREETING_ONLY }, 'Eliza Day');
    expect(callLLM).not.toHaveBeenCalled();
    expect(out).toBe('Eliza opened a session but did not send a message.');
  });

  test('the invented summary is replaced by the facts', async () => {
    callLLM.mockResolvedValue(reply(INVENTED));
    const out = await generateSessionSummary({ messages: SMALL_TALK }, 'Eliza Day');
    expect(out).toBe('Eliza sent the tutor 1 message.');
  });

  test('the prompt no longer asks for what the transcript may not hold', async () => {
    callLLM.mockResolvedValue(reply('[Student] greeted the tutor and did not start a problem.'));
    const out = await generateSessionSummary({ messages: SMALL_TALK }, 'Eliza Day');
    const prompt = promptOf(callLLM.mock.calls[0]);

    expect(prompt).not.toMatch(/mastered or struggled/);
    expect(prompt).not.toMatch(/2-3 sentences/);
    expect(prompt).not.toMatch(/Topic: mathematics/);          // "no topic detected" is not a topic
    expect(prompt).not.toMatch(/learning activities/);
    expect(prompt).toMatch(/Say only what the transcript shows/);
    expect(prompt).toMatch(/If very little happened, say so in one short sentence/);
    expect(prompt).toMatch(/do not say the student understood, grasped, mastered or did well/);
    expect(prompt).toMatch(/do not say they struggled, were confused, made mistakes or need more practice/);
    expect(out).toBe('Eliza greeted the tutor and did not start a problem.');
  });

  test('a graded session may be described, verdicts included', async () => {
    const text = '[Student] solved 2x + 3 = 7 correctly and made an error on 3x - 5 = 10.';
    callLLM.mockResolvedValue(reply(text));
    const convo = { messages: GRADED, currentTopic: 'linear equations', problemsAttempted: 2, problemsCorrect: 1 };
    const out = await generateSessionSummary(convo, 'Ana Lopez');
    const prompt = promptOf(callLLM.mock.calls[0]);

    expect(prompt).toMatch(/You may say what the student got right/);
    expect(prompt).toMatch(/You may name what the student had trouble with/);
    expect(out).toBe('Ana solved 2x + 3 = 7 correctly and made an error on 3x - 5 = 10.');
  });

  test('a count the session does not hold is rejected even in a graded session', async () => {
    callLLM.mockResolvedValue(reply('[Student] worked through 8 linear equations.'));
    const convo = { messages: GRADED, currentTopic: 'linear equations', problemsAttempted: 2, problemsCorrect: 1, activeMinutes: 6 };
    const out = await generateSessionSummary(convo, 'Ana Lopez');
    expect(out).toBe('Ana worked on linear equations for 6 minutes. They answered 1 of 2 correctly (too few to judge accuracy).');
  });
});

describe('generateLiveSummary (teacher live feed)', () => {
  test('tutor-only messages are not sent to a model', async () => {
    const messages = [GREETING_ONLY[0], { role: 'assistant', content: 'Still there?' }];
    const out = await generateLiveSummary({ messages }, 'Eliza Day');
    expect(callLLM).not.toHaveBeenCalled();
    expect(out).toBe('Eliza Day just started a session');
  });

  test('an unsupported live line falls back', async () => {
    callLLM.mockResolvedValue(reply('[Student] is exploring various mathematical concepts and showing a solid grasp.'));
    const out = await generateLiveSummary({ messages: SMALL_TALK }, 'Eliza Day');
    expect(out).toBe('Eliza Day is in an active session');
    // The old prompt's example carried numbers ("3/5 problems") a model could copy.
    expect(promptOf(callLLM.mock.calls[0])).not.toMatch(/Sarah/);
  });
});

describe('generateSummary (archive job: the messages are dropped afterwards)', () => {
  const profile = { firstName: 'Eliza', lastName: 'Day', gradeLevel: '7' };

  test('no student message: no model call', async () => {
    const out = await generateSummary(GREETING_ONLY, profile);
    expect(callLLM).not.toHaveBeenCalled();
    expect(out).toBe('Eliza opened a session but did not send a message.');
  });

  test('an invented archive summary is replaced by the facts', async () => {
    callLLM.mockResolvedValue(reply(`Summary: ${INVENTED}\nNext Steps: Review foundational principles.`));
    const out = await generateSummary(SMALL_TALK, profile);
    expect(out).toBe('Eliza sent the tutor 1 message.');
    expect(promptOf(callLLM.mock.calls[0])).toMatch(/Graded answers in this session: none\./);
  });

  test('a grounded archive summary is kept', async () => {
    const text = 'Summary: The student solved 2x + 3 = 7 and missed 3x - 5 = 10.\nNext Steps: Practice two-step equations like 3x - 5 = 10.';
    callLLM.mockResolvedValue(reply(text));
    const out = await generateSummary(GRADED, { firstName: 'Ana', lastName: 'Lopez' });
    expect(out).toBe(text);
    expect(promptOf(callLLM.mock.calls[0])).toMatch(/Graded answers in this session: 1 of 2 correct\./);
  });
});

describe('the no-message line is a placeholder to parents', () => {
  test('hidden at 0 minutes, like "Session completed"', () => {
    const line = factualSummary({ name: 'Eliza', topic: 'mathematics', studentTurns: 0 });
    expect(isPlaceholderSummary(line)).toBe(true);
    const { sessions, hiddenShortSessions } = shapeRecentSessions({
      completed: [{ lastActivity: new Date(), summary: line, activeMinutes: 0 }],
      limit: 6,
    });
    expect(sessions).toHaveLength(0);
    expect(hiddenShortSessions).toBe(1);
  });
});
