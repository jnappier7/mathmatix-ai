/**
 * PIPELINE INTEGRATION TEST — End-to-end runPipeline with mocked LLM + DB
 *
 * Tests the 5 most common paths through the full pipeline:
 *   1. Correct answer → confirm + XP
 *   2. Incorrect answer → guide + no tier2 XP
 *   3. Help request → scaffold down
 *   4. Off-topic message → redirect
 *   5. Student in flow → maintain pace
 *
 * Mocks: LLM calls, DB saves, email alerts.
 * Exercises: observe → diagnose → decide → generate → verify → persist
 */

// ── Mocks ──

jest.mock('../../utils/llmGateway', () => ({
  callLLM: jest.fn(),
  callLLMStream: jest.fn(),
  callLLMStructured: jest.fn(),
}));

jest.mock('../../utils/openaiClient', () => ({
  chat: { completions: { create: jest.fn() } },
}));

jest.mock('../../utils/mathSolver', () => ({
  extractEquationAroundEquals: jest.requireActual('../../utils/mathSolver').extractEquationAroundEquals,
  processMathMessage: jest.fn(() => ({ hasMath: false, problem: null, solution: null })),
  parseCleanProblem: jest.fn(() => ({ hasMath: false, problem: null, solution: null })),
  verifyAnswer: jest.fn(() => null),
  isEquationSideFragment: jest.fn(() => false),
  hasVariableEquation: jest.fn(() => false),
}));

jest.mock('../../utils/misconceptionDetector', () => ({
  analyzeError: jest.fn(() => null),
  findKnownMisconception: jest.fn(() => null),
  recordMisconception: jest.fn(() => Promise.resolve()),
  MISCONCEPTION_LIBRARY: {},
}));

jest.mock('../../utils/worksheetGuard', () => ({
  // Pure regex, read by observe and recheck — keep the real one.
  isCheckWorkIntent: jest.requireActual('../../utils/worksheetGuard').isCheckWorkIntent,
  filterAnswerKeyResponse: jest.fn((text) => ({ text, wasFiltered: false })),
  detectAnswerKeyResponse: jest.fn(() => ({ isAnswerKey: false, problemCount: 0 })),
  detectWorkedSolution: jest.fn(() => ({ isWorkedSolution: false, signalCount: 0, breakdown: {} })),
  detectAnswerAnnouncement: jest.fn(() => ({ detected: false, pattern: null })),
}));

jest.mock('../../utils/readability', () => ({
  checkReadingLevel: jest.fn(() => ({ passed: true })),
  buildSimplificationPrompt: jest.fn(() => ''),
}));

jest.mock('../../utils/visualCommandEnforcer', () => ({
  enforceVisualTeaching: jest.fn((_userMsg, text) => text),
  autoVisualizeByTopic: jest.fn((_userMsg, text) => text),
}));

jest.mock('../../utils/visualTeachingParser', () => ({
  parseVisualTeaching: jest.fn((text) => ({ cleanedText: text, visualCommands: {}, drawingSequence: null })),
}));

jest.mock('../../utils/chatBoardParser', () => ({
  processAIResponse: jest.fn((text) => ({ text, boardContext: null })),
}));

jest.mock('../../utils/emailService', () => ({
  sendSafetyConcernAlert: jest.fn(() => Promise.resolve()),
}));

jest.mock('../../utils/activitySummarizer', () => ({
  detectTopic: jest.fn(() => 'Algebra'),
  detectStruggle: jest.fn(() => ({ isStruggling: false })),
}));

jest.mock('../../utils/unlockTutors', () => ({
  getTutorsToUnlock: jest.fn(() => []),
}));

jest.mock('../../utils/promptCompressor', () => ({
  calculateXpBoostFactor: jest.fn(() => ({ factor: 1.0, isNewUser: false, guidance: 'none' })),
  determineTier: jest.fn(() => 'tier1'),
  buildSystemPrompt: jest.fn(() => 'system prompt'),
}));

const { callLLM, callLLMStructured } = require('../../utils/llmGateway');
const { runPipeline } = require('../../utils/pipeline');

// ── Helpers ──

function mockUser(overrides = {}) {
  return {
    _id: 'user123',
    firstName: 'Test',
    lastName: 'Student',
    username: 'teststudent',
    gradeLevel: '8th',
    level: 5,
    xp: 200,
    iepPlan: null,
    skillMastery: new Map(),
    learningProfile: {},
    xpLadderStats: { lifetimeTier1: 0, lifetimeTier2: 0, lifetimeTier3: 0, tier3Behaviors: [] },
    masteryProgress: null,
    weeklyAISeconds: 0,
    totalAISeconds: 0,
    activeCourseSessionId: null,
    unlockedItems: [],
    markModified: jest.fn(),
    save: jest.fn(() => Promise.resolve()),
    ...overrides,
  };
}

function mockConversation(messages = [], overrides = {}) {
  return {
    _id: 'conv123',
    userId: 'user123',
    messages: [...messages],
    problemsAttempted: 0,
    problemsCorrect: 0,
    lastActivity: new Date(),
    currentTopic: null,
    strugglingWith: null,
    alerts: [],
    createdAt: new Date(Date.now() - 5 * 60 * 1000), // 5 minutes ago
    startDate: new Date(Date.now() - 5 * 60 * 1000),
    sessionMood: {},
    save: jest.fn(() => Promise.resolve()),
    ...overrides,
  };
}

// ── LLM call routing ──
// The pipeline now fires a parallel LLM verifier (two calls) alongside the
// main generate call whenever the student attempts an answer. Route those
// calls to safe unverifiable defaults so the test's `text` still reaches
// the main generate step in the order tests expect.
const __mainTextQueue = [];
const __installMockRouter = () => {
  callLLM.mockImplementation((_model, messages) => {
    const sys = messages.find(m => m.role === 'system')?.content || '';
    // These side calls must never consume the next scripted tutor turn.
    if (sys.includes('CONCEPTUAL question') || sys.startsWith('You classify a math tutor')) {
      const verdict = sys.includes('CONCEPTUAL question') ? 'unclear' : 'neither';
      return Promise.resolve({
        choices: [{ message: { content: JSON.stringify({ verdict, confidence: 0 }) } }],
      });
    }
    if (sys.includes('math answer engine')) {
      return Promise.resolve({
        choices: [{ message: { content: '{"answer":"unknown","form":"unknown"}' } }],
      });
    }
    if (sys.includes('math equivalence judge')) {
      // Low confidence → pipeline treats verdict as unverifiable, no effect.
      return Promise.resolve({
        choices: [{ message: { content: '{"matches":false,"confidence":0.3,"rationale":"mocked"}' } }],
      });
    }
    const next = __mainTextQueue.length > 0 ? __mainTextQueue.shift() : '';
    return Promise.resolve({ choices: [{ message: { content: next } }] });
  });
};

function mockLLMResponse(text) {
  __mainTextQueue.push(text);
}

function buildCtx(user, conversation, extras = {}) {
  return {
    user,
    conversation,
    systemPrompt: 'You are a friendly math tutor.',
    formattedMessages: conversation.messages.map(m => ({ role: m.role, content: m.content })),
    activeSkill: null,
    phaseState: null,
    hasRecentUpload: false,
    stream: false,
    res: null,
    aiProcessingStartTime: Date.now(),
    ...extras,
  };
}

// ============================================================================
// INTEGRATION TESTS
// ============================================================================

describe('Pipeline Integration: runPipeline', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __mainTextQueue.length = 0;
    __installMockRouter();
  });

  test('a conceptual grading call cannot consume the combined-step tutor response', async () => {
    const { applyTurnToLedger } = require('../../utils/pipeline/boardLedger');
    const tex = '3(x-4)=15';
    const student = 'add 12 to both sides so 3x = 27 and x = 27/3. is that right?';
    const conversation = mockConversation([
      { role: 'assistant', content: 'What would you undo next?' },
      { role: 'user', content: student },
    ], {
      boardProblem: { tex }, lastBoardAction: 'resolve',
      boardLedger: applyTurnToLedger(null, [
        { action: 'pose', tex }, { action: 'resolve', tex: '3x-12=15' },
      ]),
    });
    mockLLMResponse('How can you isolate x? <BOARD action="apply" op="add 12 to both sides" /> <BOARD action="resolve" tex="3x=27" />');
    const result = await runPipeline(student, buildCtx(mockUser(), conversation));
    expect(result.boardCommands).toEqual([
      { action: 'apply', op: 'add 12 to both sides' }, { action: 'resolve', tex: '3x=27' },
    ]);
    expect(conversation.boardProblem.tex).toBe(tex);
    expect(conversation.boardLedger.current.steps.slice(-2)).toEqual(result.boardCommands);
  });

  test('PATH 1: correct answer → confirm + tier2 XP', async () => {
    const user = mockUser();
    const conversation = mockConversation([
      { role: 'assistant', content: 'What is 3 + 4?', problemResult: null },
      { role: 'user', content: '7' },
    ]);

    // LLM returns a confirmation with a PROBLEM_RESULT tag
    mockLLMResponse('Great job! 7 is correct! \\( 3 + 4 = 7 \\) <PROBLEM_RESULT:correct> Now try: what is 5 + 6?');

    const result = await runPipeline('7', buildCtx(user, conversation));

    expect(result.text).not.toContain('PROBLEM_RESULT');
    expect(result.xpBreakdown.tier1).toBe(2);
    expect(result.xpBreakdown.tier2).toBe(10); // clean (no hint)
    expect(result.xpBreakdown.total).toBeGreaterThan(0);
    expect(result._pipeline.messageType).toBeDefined();
    expect(conversation.save).toHaveBeenCalled();
    expect(user.save).toHaveBeenCalled();
  });

  test('PATH 2: incorrect answer → guide + no tier2 XP', async () => {
    const user = mockUser();
    const conversation = mockConversation([
      { role: 'assistant', content: 'What is 8 - 3?', problemResult: null },
      { role: 'user', content: '3' },
    ]);

    mockLLMResponse('Not quite! <PROBLEM_RESULT:incorrect> Let\'s think about this — what happens when you start at 8 and take away 3?');

    const result = await runPipeline('3', buildCtx(user, conversation));

    expect(result.text).not.toContain('PROBLEM_RESULT');
    expect(result.xpBreakdown.tier2).toBe(0); // no tier2 for incorrect
    expect(result.xpBreakdown.tier1).toBe(2); // still gets turn XP
  });

  test('PATH 3: help request → respond with scaffolding', async () => {
    const user = mockUser();
    const conversation = mockConversation([
      { role: 'assistant', content: 'Solve: \\( 2x + 5 = 11 \\)', problemResult: null },
    ]);

    mockLLMResponse('No problem! Let\'s break it down. First, what operation can we use to get rid of the +5?');

    const result = await runPipeline('I don\'t know how to do this', buildCtx(user, conversation));

    // The head opener ("No problem!") is stripped by the anchored CANNED_OPENERS
    // strip. "Let's break it down" is NOT touched: the mid-reply transition
    // scrub was removed 2026-09-16 after it mangled sentences in production
    // ("Great problem! It together."). The prompt asks the model not to write
    // it; verify() ships what the model wrote, intact.
    expect(result.text).toBe('Let\'s break it down. First, what operation can we use to get rid of the +5?');
    expect(result._pipeline.flags).toContain('canned_opener_stripped');
    expect(result._pipeline.flags).not.toContain('canned_transitions_stripped');
    expect(result.xpBreakdown.tier1).toBe(2);
    expect(result.xpBreakdown.tier2).toBe(0);
  });

  test('PATH 4: off-topic message → redirect', async () => {
    const user = mockUser();
    const conversation = mockConversation([
      { role: 'assistant', content: 'What is \\( 5 \\times 3 \\)?', problemResult: null },
    ]);

    mockLLMResponse('That\'s a fun topic, but let\'s get back to math! What is \\( 5 \\times 3 \\)?');

    const result = await runPipeline('do you like pizza?', buildCtx(user, conversation));

    expect(result.text).toContain('math');
    expect(result._pipeline).toBeDefined();
  });

  test('PATH 5: student in flow (4+ correct) → mood metadata present', async () => {
    const user = mockUser();
    const messages = [];
    // Build 4 correct-answer exchanges
    for (let i = 0; i < 4; i++) {
      messages.push({ role: 'assistant', content: `Problem ${i + 1}`, problemResult: 'correct' });
      messages.push({ role: 'user', content: `${i + 5}` });
    }
    const conversation = mockConversation(messages);

    mockLLMResponse('Excellent! \\( 9 \\times 3 = 27 \\). <PROBLEM_RESULT:correct> You\'re on fire! Next: \\( 7 \\times 4 \\)?');

    const result = await runPipeline('27', buildCtx(user, conversation));

    expect(result._pipeline.sessionMood).toBeDefined();
    expect(result._pipeline.sessionMood.inFlow).toBe(true);
    expect(result._pipeline.sessionMood.trajectory).toBeDefined();
  });

  test('returns sidecar with signal stats', async () => {
    const user = mockUser();
    const conversation = mockConversation([
      { role: 'assistant', content: 'What is 2 + 2?', problemResult: null },
    ]);

    mockLLMResponse('4 is correct! <PROBLEM_RESULT:correct>');

    const result = await runPipeline('4', buildCtx(user, conversation));

    expect(result.sidecar).toBeDefined();
    expect(result._pipeline.signalStats).toBeDefined();
    expect(result._pipeline.signalStats.total).toBeGreaterThanOrEqual(0);
  });

  describe('fair-time floor', () => {
    // persist.js reads AI_TIME_FLOOR_SECONDS at call time, so an ambient
    // value (shell export, sourced .env) leaks into the run. Mirroring
    // process.env in the assertions made these tests fail on values the
    // billing code handles fine (e.g. a fractional 0.5 → billed 1s because
    // elapsed is ceil'd to whole seconds). Pin the floor so the tests are
    // deterministic in any environment.
    const FLOOR = 30;
    let savedFloor;

    beforeAll(() => {
      savedFloor = process.env.AI_TIME_FLOOR_SECONDS;
      process.env.AI_TIME_FLOOR_SECONDS = String(FLOOR);
    });

    afterAll(() => {
      if (savedFloor === undefined) delete process.env.AI_TIME_FLOOR_SECONDS;
      else process.env.AI_TIME_FLOOR_SECONDS = savedFloor;
    });

    test('a fast turn still bills at least the floor', async () => {
      // A single gpt-4o-mini turn returns in well under a second, so raw
      // aiProcessingSeconds ≈ 0. Without the floor, a dense multi-turn session
      // meters to near-zero ("2 minutes" for 10+ real minutes of tutoring).
      const user = mockUser({ weeklyAISeconds: 0 });
      const conversation = mockConversation([
        { role: 'assistant', content: 'What is 6 + 6?', problemResult: null },
        { role: 'user', content: '12' },
      ]);

      mockLLMResponse('Nice! 12 is correct. <PROBLEM_RESULT:correct>');

      // A QUARTER SECOND of elapsed time, stated explicitly rather than left to
      // however fast the mocked pipeline happens to run. persist.js computes
      // `Math.ceil((now - start) / 1000)` and then only bills when that is > 0,
      // so a fully-mocked turn that completes inside a single millisecond
      // produces 0 and skips billing entirely — aiTimeUsed comes back undefined
      // and this test fails perhaps half the time. 250ms still ceils to 1s, far
      // below the 30s floor, so the assertion means exactly what it did before:
      // real latency is negligible, therefore the floor governs.
      const result = await runPipeline('12', buildCtx(user, conversation, {
        aiProcessingStartTime: Date.now() - 250,
      }));

      expect(result.aiTimeUsed).toBe(FLOOR);
    });

    test('a slow turn still bills its true (higher) latency', async () => {
      // A slow vision-grading turn on gpt-4o exceeds the floor — bill real latency,
      // don't clamp down to it.
      const user = mockUser({ weeklyAISeconds: 0 });
      const conversation = mockConversation([
        { role: 'assistant', content: 'What is 6 + 6?', problemResult: null },
        { role: 'user', content: '12' },
      ]);

      mockLLMResponse('Nice! 12 is correct. <PROBLEM_RESULT:correct>');

      // Backdate the start so raw elapsed is ~90s — well above the floor.
      const ctx = buildCtx(user, conversation, {
        aiProcessingStartTime: Date.now() - 90_000,
      });
      const result = await runPipeline('12', ctx);

      expect(result.aiTimeUsed).toBeGreaterThan(FLOOR);
      expect(result.aiTimeUsed).toBeGreaterThanOrEqual(89);
    });
  });

  test('persists session mood to conversation document', async () => {
    const user = mockUser();
    const conversation = mockConversation([
      { role: 'assistant', content: 'What is 1 + 1?', problemResult: null },
      { role: 'user', content: '2' },
    ]);

    mockLLMResponse('Correct! <PROBLEM_RESULT:correct>');

    await runPipeline('2', buildCtx(user, conversation));

    // sessionMood should be set on the conversation
    expect(conversation.sessionMood).toBeDefined();
    expect(conversation.sessionMood.trajectory).toBeDefined();
    expect(conversation.sessionMood.lastUpdated).toBeInstanceOf(Date);
  });

  test('strips system tags from student-facing text', async () => {
    const user = mockUser();
    const conversation = mockConversation([
      { role: 'assistant', content: 'Explain your thinking.', problemResult: null },
    ]);

    mockLLMResponse(
      'Well done explaining your reasoning! <CORE_BEHAVIOR_XP:50,explained_reasoning> ' +
      '<PROBLEM_RESULT:correct> Keep it up!'
    );

    const result = await runPipeline('I subtracted 5 from both sides', buildCtx(user, conversation));

    expect(result.text).not.toContain('CORE_BEHAVIOR_XP');
    expect(result.text).not.toContain('PROBLEM_RESULT');
    expect(result.xpBreakdown.tier3).toBeGreaterThan(0);
    expect(result.xpBreakdown.tier3Behavior).toBe('explained_reasoning');
  });

  test('safety concern triggers alert', async () => {
    const { sendSafetyConcernAlert } = require('../../utils/emailService');
    const user = mockUser();
    const conversation = mockConversation([]);

    mockLLMResponse('I understand you\'re feeling down. <SAFETY_CONCERN>Student expressed self-harm ideation</SAFETY_CONCERN> Let me help you find support.');

    await runPipeline('I want to hurt myself', buildCtx(user, conversation));

    expect(sendSafetyConcernAlert).toHaveBeenCalled();
  });

  test('does not leave orphaned punctuation after tag stripping', async () => {
    const user = mockUser();
    const conversation = mockConversation([
      { role: 'assistant', content: 'What is 3 + 4?', problemResult: null },
    ]);

    // Simulate AI putting the tag on its own line before the question mark
    mockLLMResponse('Great work on that problem!\n<PROBLEM_RESULT:correct>\n?Ready for the next one');

    const result = await runPipeline('7', buildCtx(user, conversation));

    // The "?" should be re-attached, not dangling on its own line
    expect(result.text).not.toMatch(/\n\s*\?/);
    expect(result.text).toContain('?');
  });

  test('re-attaches dangling ? after double newline from stripped tag', async () => {
    const user = mockUser();
    const conversation = mockConversation([
      { role: 'assistant', content: 'Solve: 2x = 10', problemResult: null },
    ]);

    // AI puts tag between sentence and question mark with blank lines
    mockLLMResponse('What do you think is the final step for writing your answer\n\n<PROBLEM_RESULT:correct>\n\n?');

    const result = await runPipeline('5', buildCtx(user, conversation));

    expect(result.text).not.toMatch(/\n\s*\?/);
    expect(result.text).toMatch(/answer\??/); // ? should be right after "answer"
  });

  // ──────────────────────────────────────────────────────────────────────
  // Phase 5 — turn-type backfill (Stage 5c.1)
  //
  // When the structured path returns turn_type=problem_introduction but no
  // board_commands, and the deterministic synthesizer also can't derive a
  // pose (mathSolver is mocked to see no math here), the pipeline must
  // backfill a verbatim pose so the board never sits empty on the turn the
  // model itself declared a problem. Dark-flagged behind
  // STRUCTURED_TUTOR_RESPONSE.
  // ──────────────────────────────────────────────────────────────────────
  describe('Phase 5: turn-type backfill', () => {
    // Structured mode carries board_commands, so it only runs with the Work
    // Board on (utils/featureFlags.js) — these tests are of that board path.
    const ORIGINAL_FLAG = process.env.STRUCTURED_TUTOR_RESPONSE;
    const ORIGINAL_WORK_BOARD = process.env.WORK_BOARD;
    beforeEach(() => { process.env.WORK_BOARD = 'on'; });
    afterEach(() => {
      if (ORIGINAL_WORK_BOARD === undefined) delete process.env.WORK_BOARD;
      else process.env.WORK_BOARD = ORIGINAL_WORK_BOARD;
      if (ORIGINAL_FLAG === undefined) delete process.env.STRUCTURED_TUTOR_RESPONSE;
      else process.env.STRUCTURED_TUTOR_RESPONSE = ORIGINAL_FLAG;
    });

    test('inverse quiz accepts the whole answer, preserves grouping and advances only in rapid fire', async () => {
      const user = mockUser();
      const conversation = mockConversation([]);
      async function ask(input) {
        conversation.messages.push({ role: 'user', content: input });
        mockLLMResponse('What do you get when you isolate y?');
        const result = await runPipeline(input, buildCtx(user, conversation));
        return result;
      }
      const start = await ask('Quiz me on function inverses');
      expect(start.launchChallenge).toBeNull();
      expect(start.text).toContain('3x-5');
      expect((await ask('x=3y-5')).text).toContain('swap');
      const miss = await ask('(x+6)/3=y');
      expect(miss.text).not.toContain('x+5');
      expect(miss.boardCommands.some(c => c.action === 'verify')).toBe(false);
      await ask('x+5=3y');
      await ask('Divide by 3');
      const solved = await ask('y=(x+5)/3');
      expect(solved.problemResult).toBe('correct');
      expect(solved.text).toMatch(/correct/i);
      expect(solved.boardCommands.some(c => c.action === 'verify')).toBe(true);
      const rapid = await ask('Rapid fire');
      expect(rapid.text).toContain('2x-7');
      expect(rapid.problemResult).toBeNull();
      const second = await ask('y=(x+7)/2');
      expect(second.text).toContain('4x+1');
      expect(second.text).not.toMatch(/swap|show|explain/i);
      expect(conversation.boardLedger.current.problemTex).toContain('4x+1');
      const third = await ask('y=(x-1)/4');
      expect(third.problemResult).toBe('correct');
      expect(third.text).toMatch(/correct/i);
      expect(third.boardCommands.filter(c => c.action === 'verify')).toHaveLength(1);
    });

    test.each([
      'You’ve written the left-hand side. What should it equal, using the slope and the point’s x-coordinate?',
      'Your sign is fixed now. What expression do you get when you put that together with the slope?',
      'Let’s check your result by substituting it into the original equation. What do you get on each side?',
      'What does the slope tell you about how y changes when x increases by 1?',
    ])('a verified line gets a consistent verdict despite %s', async (feedback) => {
      process.env.STRUCTURED_TUTOR_RESPONSE = 'false';
      const user = mockUser();
      const conversation = mockConversation([]);
      const turns = [
        ['Slope 3 through (-5,2). I got y-2=3(x-5).', 'Check the sign.', 'pose', '-2=3(x-5)'],
        ['How do I remember?', 'Think of removing a debt.', 'pose', 'y-4=2(x+3)'],
        ['For my line through (-5, 2) with slope 3 I get y - 2 = 3(x + 5). Is that right?', feedback, 'verify', 'y-2=3(x+5)'],
      ];
      for (const [input, reply, action, tex] of turns) {
        conversation.messages.push({ role: 'user', content: input });
        mockLLMResponse(reply + ' <BOARD action="' + action + '" tex="' + tex + '" />');
        const result = await runPipeline(input, buildCtx(user, conversation));
        conversation.messages.push({ role: 'assistant', content: result.text });
        if (action === 'verify') expect(result.text).toMatch(/^Yes, your equation matches both the point and the slope/);
        expect(conversation.boardLedger.current.problemTex).toContain('(-5,2)');
        expect(result.boardCommands.some(c => c.action === 'verify')).toBe(action === 'verify');
      }
      expect(conversation.boardProblem).toBeNull();
      expect(conversation.boardLedger.current.steps.at(-1).tex).toBe('y-2=3(x+5)');
    });

    test('problem_introduction with no pose backfills a verbatim pose', async () => {
      process.env.STRUCTURED_TUTOR_RESPONSE = 'true';
      callLLMStructured.mockResolvedValue({
        turn_type: 'problem_introduction',
        chat_message:
          "Here's one for you. A baker has 24 cookies and packs them into boxes of 6. How many boxes does she fill?",
        board_commands: [], // model forgot the pose
      });

      const user = mockUser();
      const conversation = mockConversation([]);
      const result = await runPipeline('give me a word problem', buildCtx(user, conversation));

      const poses = result.boardCommands.filter(c => c.action === 'pose');
      expect(poses).toHaveLength(1);
      expect(poses[0].tex).toContain('How many boxes');
    });

    test('records the structured turn + backfill into metrics (Phase 6)', async () => {
      process.env.STRUCTURED_TUTOR_RESPONSE = 'true';
      const structuredMetrics = require('../../utils/structuredTutorMetrics');
      structuredMetrics.reset();
      callLLMStructured.mockResolvedValue({
        turn_type: 'problem_introduction',
        chat_message:
          "Here's one for you. A baker has 24 cookies and packs them into boxes of 6. How many boxes does she fill?",
        board_commands: [],
      });

      const user = mockUser();
      const conversation = mockConversation([]);
      await runPipeline('give me a word problem', buildCtx(user, conversation));

      const agg = structuredMetrics.aggregate();
      expect(agg.turns).toBe(1);
      expect(agg.turn_type.problem_introduction).toBe(1);
      expect(agg.mismatch.hard.problem_introduction_missing_pose).toBe(1);
      expect(agg.backfill.posed).toBe(1);
    });

    test('a botched turn_type is still counted (does not vanish from the denominator)', async () => {
      process.env.STRUCTURED_TUTOR_RESPONSE = 'true';
      const structuredMetrics = require('../../utils/structuredTutorMetrics');
      structuredMetrics.reset();
      // Model returns a turn_type outside the enum → normalized to null
      // upstream. The turn must still be recorded (as 'null') and flagged
      // invalid_turn_type, or the dashboard silently under-counts exactly
      // the misclassification it exists to catch.
      callLLMStructured.mockResolvedValue({
        turn_type: 'totally_not_a_real_turn_type',
        chat_message: 'Nice work so far!',
        board_commands: [],
      });

      const user = mockUser();
      const conversation = mockConversation([]);
      await runPipeline('how am I doing?', buildCtx(user, conversation));

      const agg = structuredMetrics.aggregate();
      expect(agg.turns).toBe(1);
      expect(agg.turn_type.null).toBe(1);
      expect(agg.mismatch.soft.invalid_turn_type).toBe(1);
    });

    test('flag off → no structured turn_type, no backfill', async () => {
      delete process.env.STRUCTURED_TUTOR_RESPONSE;
      // Legacy path: free-text reply with no board tags.
      mockLLMResponse(
        "Here's one for you. A baker has 24 cookies and packs them into boxes of 6. How many boxes does she fill?"
      );

      const user = mockUser();
      const conversation = mockConversation([]);
      const result = await runPipeline('give me a word problem', buildCtx(user, conversation));

      expect(result.boardCommands.some(c => c.action === 'pose')).toBe(false);
      expect(callLLMStructured).not.toHaveBeenCalled();
    });

    test('does not double-pose when the model already emitted one', async () => {
      process.env.STRUCTURED_TUTOR_RESPONSE = 'true';
      callLLMStructured.mockResolvedValue({
        turn_type: 'problem_introduction',
        chat_message: 'Try this one!',
        board_commands: [{ action: 'pose', tex: '\\text{A baker has 24 cookies...}' }],
      });

      const user = mockUser();
      const conversation = mockConversation([]);
      const result = await runPipeline('give me a word problem', buildCtx(user, conversation));

      expect(result.boardCommands.filter(c => c.action === 'pose')).toHaveLength(1);
    });
  });
});
