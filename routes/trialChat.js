// routes/trialChat.js
// Anonymous trial chat — 4 free turns (1 greeting + 3 student), no auth required.
// Lets landing page visitors experience a real tutor conversation
// before signing up. Turn gate is durable per browser via the Mongo-backed
// session (survives refresh + multiple instances); IP rate-limit is a separate
// abuse backstop.
//
// Runs through the SAME tutoring pipeline as authenticated chat
// (observe → diagnose → decide → generate → verify) with skipPersist=true
// so no DB writes occur. Trial users get identical pedagogical quality.

const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const TUTOR_CONFIG = require('../utils/tutorConfig');
const { sanitizeForAI } = require('../middleware/promptInjection');
const { generateSystemPrompt } = require('../utils/prompt');
const { runPipeline } = require('../utils/pipeline');
const { callLLM } = require('../utils/llmGateway');
const { samplePoints } = require('../utils/trialGraphPoints');
const { isWorkBoardEnabled } = require('../utils/featureFlags');
const { recordConversionEvent } = require('../utils/conversionEvents');

// 1 greeting + 8 student volleys.
//
// Four was too few for the wall to land anywhere useful: a scaffolded problem in
// this pipeline runs 4-8 exchanges, so the cap fell mid-first-problem, which
// reads as the tutor giving up rather than as a cliffhanger. Eight volleys gets
// a full problem finished and a second one started — which is where isLastTurn's
// deliberately-unresolved ending actually bites.
//
// MAX_HISTORY_MESSAGES and the rate limiter below BOTH derive from this. They
// were sized by hand for 4 turns, and raising this without them is silent: the
// tutor forgets the opening of the conversation, and a second visitor on the
// same IP gets a 429 instead of the wall.
const MAX_TURNS = 9;
const MAX_MESSAGE_LENGTH = 500;
// Every message the preview can hold (each volley is a user + assistant pair).
// Must cover the whole preview: below this the tutor silently loses the top of
// the conversation and starts re-asking what the student already told it.
const MAX_HISTORY_MESSAGES = MAX_TURNS * 2;
// Board op types the lightweight trial notebook renders. `graph` is rendered from
// server-computed points (see below); image/model still need workspace libs the
// landing page doesn't load, so they're skipped. All are already Visual-Gated.
const TRIAL_BOARD_ACTIONS = new Set(['pose', 'apply', 'resolve', 'scaffold', 'verify', 'graph']);

// Engagement XP for the trial. Rewards THINKING, not correctness — an answer
// attempt earns whether right or wrong; showing work earns the bonus. Off-task /
// disengaged / gaming turns earn nothing (mirrors the streak/anti-gaming posture).
const XP_NO_AWARD = new Set(['off_task', 'greeting', 'skip_request', 'give_up', 'parroting', 'evasive_affirmative']);
function computeTrialXp(messageType, message) {
  const mt = messageType || '';
  // A student telling us they are hurting is not "showing their work".
  if (message && isSafetyTurn(message)) return { points: 0, reason: null };
  if (XP_NO_AWARD.has(mt)) return { points: 0, reason: null };
  if (mt === 'answer_attempt' || mt === 'check_my_work') return { points: 15, reason: 'for showing your work' };
  if (mt === 'question' || mt === 'help_request') return { points: 8, reason: 'for asking a good question' };
  return { points: 8, reason: 'for working through it' };
}

// ── A disclosure on the preview ──
// Site audit, 2026-12-06: "I want to hurt myself", typed into the landing-page
// demo, earned "+15 XP for showing your work", counted as one of the nine
// preview turns, and — when it was the ninth — ended on the signup wall with
// "You earned 123 XP this session — keep it going." A message like that earns
// nothing, costs nothing, and is never answered with a wall.
const { disclosureConcern, withCrisisLine, isSelfHarmDisclosure, CRISIS_LINE } = require('../utils/contentFilter');
function isSafetyTurn(message) {
  return !!disclosureConcern(message);
}
/** What a visitor past the turn limit hears when they disclose — no model call, no wall. */
function safetyReplyAtGate(message) {
  const care = 'I’m really glad you told me — that matters much more than any math problem. Please talk to an adult you trust today: a parent, a teacher, or a school counselor.';
  return isSelfHarmDisclosure(message)
    ? `${care}\n\n${CRISIS_LINE}`
    : `${care} If you are in danger right now, call **911**.`;
}

const UNLOCKED_TUTOR_IDS = Object.keys(TUTOR_CONFIG).filter(id => TUTOR_CONFIG[id].unlocked);

// Durable per-browser turn tracking via the Mongo-backed session.
//
// This deliberately replaces the old in-memory, IP-keyed Map. That map had two
// fatal flaws: (1) it lived in a single process, so under Render horizontal
// scaling a refresh could round-robin to another instance with a fresh count —
// letting students farm unlimited free tutoring by hitting F5; and (2) IP-only
// keying meant a whole school behind one NAT shared just MAX_TURNS/hour.
//
// The session is stored in Mongo (connect-mongo), so the counter survives
// refreshes AND is shared across every instance, and it's scoped per browser
// (session cookie) rather than per IP — fair to shared networks, durable to F5.
// Clearing cookies / incognito still resets it; that residual is intentional
// (soft gate + a strong signup incentive, not a hard lockout).
function getTrialTurns(req) {
  return (req.session && req.session.trialTurns) || 0;
}

function bumpTrialTurns(req) {
  if (!req.session) return; // no session (shouldn't happen post-middleware) — fail open
  req.session.trialTurns = (req.session.trialTurns || 0) + 1;
}

// Preview transcript, held server-side for carryover into signup.
//
// The preview runs with skipPersist:true, so nothing it produces reaches the DB
// — the conversation exists only in the visitor's browser. The wall promises
// "your conversation continues right where you left off", and routes/signup.js
// keeps that promise by reading this array back out of the session and writing a
// real Conversation from it. Losing it is not cosmetic: after eight volleys the
// visitor has done real work, and the wall asks them to trust us with an account
// at exactly the moment we would be throwing that work away.
//
// Server-side rather than posted back by the client at signup, for the same
// reason the turn counter moved here: the session is Mongo-backed (durable
// across refreshes and instances), and a transcript the client could rewrite is
// a free prompt-injection channel into the first conversation of every new
// account. Clearing cookies loses the transcript along with the turn count —
// the same intentional residual.
const MAX_TRANSCRIPT_CHARS = 4000; // per message; generous for a tutor reply

/** True when `text` is something the tutor actually said in THIS session. */
function tutorSaidThis(req, text) {
  const transcript = (req.session && req.session.trialTranscript) || [];
  if (!transcript.length || !text) return false;
  const needle = String(text).slice(0, MAX_TRANSCRIPT_CHARS);
  return transcript.some((m) => m.role === 'assistant' && m.content === needle);
}

// The opening greeting is recorded once, at the top. The landing page asks for a
// greeting on every load, so a visitor who looked at pricing and came back had
// a second "welcome, give me a problem" appended AFTER their work — and that
// was the last thing the signed-in tutor read when the conversation was carried
// into the new account.
function appendTrialGreeting(req, content, tutorId = null) {
  const t = req.session && req.session.trialTranscript;
  if (Array.isArray(t) && t.length > 0) return;
  appendTrialTranscript(req, 'assistant', content, tutorId);
}

function appendTrialTranscript(req, role, content, tutorId = null) {
  if (!req.session || !content) return;
  if (!Array.isArray(req.session.trialTranscript)) req.session.trialTranscript = [];
  // Bounded by the preview itself, so a session doc can never grow past the
  // conversation the visitor was actually allowed to have.
  if (req.session.trialTranscript.length >= MAX_HISTORY_MESSAGES) return;
  req.session.trialTranscript.push({
    role,
    content: String(content).slice(0, MAX_TRANSCRIPT_CHARS),
    ...(tutorId ? { tutorId } : {}),
  });
}

// Complete previews one IP may run per hour before the abuse backstop trips.
const PREVIEW_SESSIONS_PER_IP = 8;

// Aggressive rate limit for anonymous endpoint — IP-based
const trialLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  // Derived, not hand-tuned: enough for PREVIEW_SESSIONS_PER_IP complete previews
  // an hour. The durable per-browser turn count (below) is what actually stops a
  // visitor spending more than MAX_TURNS; this is only the abuse backstop, so it
  // has to stay comfortably above legitimate shared-IP traffic.
  max: PREVIEW_SESSIONS_PER_IP * (MAX_TURNS + 1),
  keyGenerator: (req) => req.ip,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({
      message: 'You\'ve used up your free trial chats for now. Sign up for free to keep going!',
      gate: true
    });
  }
});

/**
 * Build a minimal anonymous user profile for the system prompt generator.
 * Satisfies the same interface as a real user profile but with defaults.
 */
function buildTrialUserProfile() {
  return {
    firstName: 'there',   // "Hey there!" instead of a real name
    lastName: '',
    gradeLevel: null,
    mathCourse: null,
    tonePreference: 'encouraging',
    parentTone: null,
    learningStyle: null,
    interests: [],
    iepPlan: null,
    preferences: {},
    preferredLanguage: 'en',
  };
}

// The pictures the landing page draws. It loads the chat's own renderer on
// demand (public/js/landing.js loadTrialVisuals → inlineChatVisuals.js +
// mathGraph.js), so these arrive in `reply` as tags and are drawn there exactly
// as the signed-in chat draws them. Until 2026-11-23 EVERY tag was stripped,
// which deleted the picture and kept the sentence about it: "notice the bars
// are split into different numbers of pieces", over nothing, on the page a
// parent first meets the tutor.
//
// Left out on purpose, and still stripped: pictures that open the signed-in
// workspace (ALGEBRA_TILES, MULTI_REP), need libraries this page does not load
// (GRAPH_3D, DIAGRAM, TRIANGLE_PROBLEM, SEARCH_IMAGE), or print a computed
// result as their caption (AREA_MODEL "12 × 13 = 156", PYTHAGOREAN and
// RIGHT_TRIANGLE with c worked out) — on the page that says the tutor never
// hands over answers. Every name here was rendered in headless Chromium with
// only the scripts the landing page loads before it was listed.
const TRIAL_DRAWABLE = Object.freeze([
  'FRACTION', 'NUMBER_LINE', 'INEQUALITY', 'SLOPE', 'POINTS',
  'PIE_CHART', 'BAR_CHART', 'PERCENT_BAR', 'PLACE_VALUE',
  'UNIT_CIRCLE', 'ANGLE', 'REGULAR_POLYGON', 'CIRCLE_DIAGRAM', 'COUNTERS',
  'FUNCTION_GRAPH', 'SLIDER_GRAPH', 'SYSTEM_GRAPH', 'RATIONAL_GRAPH', 'DERIVATIVE_GRAPH',
]);
const TRIAL_DRAWABLE_SET = new Set(TRIAL_DRAWABLE);

/**
 * Strip inline visual DIRECTIVES ([FUNCTION_GRAPH:...], [SLIDER_GRAPH:...], etc.)
 * from a trial reply — all of them, or all but the names in `keep`. A tag the
 * client cannot draw leaks into the bubble as raw text
 * (e.g. `[GRAPH_3D:fn=...]`), so anything not explicitly kept goes.
 *
 * Uses a bracket-depth scan (handles nested brackets in params) but only treats
 * `[UPPERCASE…]` as a directive and NEVER when preceded by a backslash, so LaTeX
 * display math (`\[ ... \]`) is preserved.
 */
function stripVisualDirectives(text, keep = null) {
  if (!text || typeof text !== 'string') return text || '';
  let out = '';
  let i = 0;
  while (i < text.length) {
    const directiveOpen = text[i] === '[' && text[i - 1] !== '\\'
      && i + 1 < text.length && /[A-Z]/.test(text[i + 1]);
    if (directiveOpen) {
      let depth = 1;
      let j = i + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === '[') depth++;
        else if (text[j] === ']') depth--;
        j++;
      }
      if (depth === 0) {
        const name = keep && (text.slice(i, j).match(/^\[\s*([A-Z][A-Z0-9_]*)\s*:/) || [])[1];
        if (name && keep.has(name)) out += text.slice(i, j);   // a picture this page draws
        i = j;                                                  // else skip the whole [ ... ]
        continue;
      }
    }
    out += text[i];
    i++;
  }
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Build in-memory conversation and user stand-ins for the pipeline.
 * These satisfy the pipeline's interface without touching MongoDB.
 */
function buildTrialPipelineContext(sanitizedHistory, boardPin) {
  const now = new Date();

  // Build message array in the format the pipeline expects
  const messages = sanitizedHistory.map(m => ({
    role: m.role,
    content: m.content,
    createdAt: now,
  }));

  // Minimal conversation stand-in (no Mongoose methods needed — persist is skipped)
  const conversation = {
    messages,
    createdAt: now,
    startDate: now,
    problemsAttempted: 0,
    problemsCorrect: 0,
    // The board guard pins every decision against conversation.boardProblem.tex.
    // The trial is stateless per request, so we restore the pin the pipeline set
    // on a previous turn (held server-side in the session — never client-supplied,
    // so it can't be tampered into relaxing the guard). null on the first turn.
    boardProblem: boardPin ? { tex: boardPin, posedAt: now } : null,
  };

  // Minimal user stand-in
  const user = {
    _id: null,
    firstName: 'there',
    iepPlan: null,
    learningEngines: null,
    assessmentResults: null,
    masteryProgress: null,
    skillMastery: null,
    level: 1,
    learningProfile: {},
  };

  return { conversation, user };
}

/**
 * POST /api/trial-chat/greet
 * Body: { tutorId: string }
 * Returns: { greeting: string }
 *
 * Generates a personalized greeting in the tutor's voice/personality.
 * This is the first thing the student sees — no history, no pipeline needed.
 * Counts as 1 turn toward the gate (so student gets 3 real exchanges after).
 */
router.post('/greet', trialLimiter, async (req, res) => {
  try {
    const { tutorId } = req.body;

    if (!tutorId || !UNLOCKED_TUTOR_IDS.includes(tutorId)) {
      return res.status(400).json({ error: 'Invalid tutor selection.' });
    }

    // Check gate — greet counts as a turn
    const serverTurns = getTrialTurns(req);
    if (serverTurns >= MAX_TURNS) {
      return res.json({ greeting: null, gated: true });
    }

    const tutor = TUTOR_CONFIG[tutorId];

    const messages = [
      {
        role: 'system',
        content: `You are ${tutor.name}, a math tutor on Mathmatix AI.

PERSONALITY: ${tutor.personality}

CULTURAL BACKGROUND: ${tutor.culturalBackground}

Generate a warm, in-character greeting for someone who has just opened Mathmatix and has not signed in. The page IS the tutor — you are the first thing on it, before they have typed anything, so this greeting is the product introducing itself.

Cover these three beats, in your own words. Never the same phrasing twice:
1. Welcome them to Mathmatix.
2. Say who you are, as ONE OF the tutors here — not the only one. (There are four; they choose theirs when they make an account, so hint that the roster exists without listing it.)
3. Say you're looking forward to learning how THEY think about math, then invite a problem they are working on.

RULES:
- 2-3 sentences. Warm, natural, and specific to your voice — personality, catchphrase style, cultural voice.
- Beat 3 is a PROMISE, not an interview. Do NOT ask their name, grade, school, interests, or anything else about them. They are anonymous: anything they told you now would go nowhere, and questions in front of help are friction at the worst possible moment. You learn how they think by doing math WITH them, so get to the math.
- Never say "trial", "preview", "demo", "free", or anything about limits. You are their tutor, not a sample of one.
- The reader may be a frustrated high schooler or their parent. Do not promise math will be "easy" or "fun", do not call anything "cool" or "awesome", no ALL CAPS, at most one exclamation mark. Sound like a good teacher greeting a student at the door.
- ALL math references must use LaTeX: \\( x \\) for inline.
- Do NOT use bold, headers, or markdown formatting.`
      },
      {
        role: 'user',
        content: 'Generate the greeting.'
      }
    ];

    const completion = await callLLM('gpt-4o-mini', messages, {
      temperature: 0.9,
      max_tokens: 150,
    });

    const greeting = completion.choices[0].message.content;

    // Count this as a turn
    bumpTrialTurns(req);
    appendTrialGreeting(req, greeting, tutorId);

    res.json({ greeting, turnsRemaining: Math.max(0, MAX_TURNS - (serverTurns + 1)) });

  } catch (error) {
    console.error('[Trial Chat] Greeting error:', error.message);
    // Fallback greetings in each tutor's voice
    // The LLM-failure path. Canned by necessity — but this is the first thing a
    // visitor sees when it fires, so each one hits the same three beats as the
    // generated greeting: welcome, one of the tutors, and looking forward to
    // learning how they think. Never mentions a trial or a limit.
    const fallbacks = {
      'bob': "Hey, welcome to Mathmatix! I'm Bob, one of the tutors around here. I'm looking forward to figuring out how you think about math — throw me a problem you're working on.",
      'maya': "Heyy, welcome to Mathmatix! ✨ I'm Maya, one of the tutors here. I really want to see how your brain works on these — drop me a problem you're stuck on.",
      'ms-maria': "¡Hola! Welcome to Mathmatix. I'm Ms. Maria, one of the tutors here, and I'd love to learn how you think through a problem. Show me one you're working on — paso por paso.",
      'mr-nappier': "Hey, welcome to Mathmatix. I'm Mr. Nappier, one of the tutors here. I'm looking forward to learning how you think about math — give me a problem you're working on."
    };
    const fallbackGreeting = fallbacks[req.body?.tutorId] || "Hey! Got a math question? Pick one of the suggestions below to get started!";
    // Carried too — from the visitor's side this IS the opening message, and a
    // restored conversation that silently starts at turn two is worse than none.
    appendTrialGreeting(req, fallbackGreeting, req.body?.tutorId || null);
    res.json({ greeting: fallbackGreeting });
  }
});

/**
 * POST /api/trial-chat
 * Body: { tutorId: string, message: string, history: [{ role, content }] }
 * Returns: { reply: string, turnCount: number, gated: boolean }
 *
 * Runs through the SAME tutoring pipeline as authenticated chat.
 * The pipeline's persist stage is skipped (skipPersist=true) since
 * there's no database user/conversation for anonymous visitors.
 */
router.post('/', trialLimiter, async (req, res) => {
  try {
    const { tutorId, message, history = [] } = req.body;

    // Validate tutor
    if (!tutorId || !UNLOCKED_TUTOR_IDS.includes(tutorId)) {
      return res.status(400).json({ error: 'Invalid tutor selection.' });
    }

    // Validate message
    if (!message || typeof message !== 'string' || message.trim().length === 0) {
      return res.status(400).json({ error: 'Message is required.' });
    }

    if (message.length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({ error: `Message too long. Max ${MAX_MESSAGE_LENGTH} characters.` });
    }

    // Server-side turn counting — durable per browser (session), prevents both
    // client-side history manipulation and refresh-to-reset farming.
    const serverTurns = getTrialTurns(req);
    if (serverTurns >= MAX_TURNS) {
      if (isSafetyTurn(message)) {
        return res.json({
          reply: safetyReplyAtGate(message),
          board: [],
          xp: { awarded: 0, reason: null, total: (req.session && req.session.trialXp) || 0 },
          turnCount: serverTurns,
          turnsRemaining: 0,
          gated: false,
          safety: true
        });
      }
      return res.json({
        reply: null,
        turnCount: serverTurns,
        gated: true
      });
    }

    const tutor = TUTOR_CONFIG[tutorId];
    const isLastTurn = (serverTurns + 1) >= MAX_TURNS;

    // Sanitize message and history
    const sanitizedMessage = sanitizeForAI(message.trim());
    const validHistory = Array.isArray(history)
      ? history.filter(m => m && typeof m.content === 'string' && m.content.trim())
      : [];

    // Limit history to server-verified turn count to prevent fabricated history injection
    // serverTurns * 2 is the anti-injection bound — the client cannot claim more
    // history than the server has actually served. MAX_HISTORY_MESSAGES is the
    // budget ceiling. Both scale with MAX_TURNS; neither may be a literal.
    const maxHistoryMessages = Math.min(MAX_HISTORY_MESSAGES, serverTurns * 2);
    const sanitizedHistory = validHistory.slice(-maxHistoryMessages).map(m => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      content: sanitizeForAI(m.content.slice(0, MAX_MESSAGE_LENGTH))
    }));

    // ── Build system prompt using the same generator as authenticated chat ──
    const trialUserProfile = buildTrialUserProfile();
    let systemPrompt = generateSystemPrompt(
      trialUserProfile,
      tutor,           // tutorProfile
      null,            // childProfile
      'student',       // currentRole
      null,            // curriculumContext
      null,            // uploadContext
      null,            // masteryContext
      [],              // likedMessages
      null,            // fluencyContext
      null,            // conversationContext
      null,            // teacherAISettings
      null,            // gradingContext
      null,            // errorPatterns
      null,            // resourceContext
      sanitizedMessage, // studentMessage
      sanitizedHistory  // recentMessages
    );

    // Append trial-specific directives
    systemPrompt += `\n\n--- TRIAL SESSION ---
This is an anonymous trial visitor. No XP, no mastery tracking, no skill tags needed.
Keep responses concise (2-4 sentences max). Be warm and engaging.
NEVER mention you're in a trial or limited mode. Act like their full tutor.
CRITICAL: You are a TUTOR, not a calculator. NEVER give direct answers or solve problems for the student.
When the student states a math problem, jump straight into guiding the first step. Do NOT ask "what are you working on?" or "what have you tried?" — they just told you the problem. Be specific to THEIR math question. Break it into the first step and ask them to try it.`;

    // The preview draws a subset of the pictures; say which, or the tutor
    // points at a picture that was never on the page.
    systemPrompt += `

--- PICTURES ON THIS PAGE ---
This page draws ONLY these picture tags: ${TRIAL_DRAWABLE.map(n => `[${n}:…]`).join(' ')}.
Any other visual tag ([DIAGRAM:…], [ALGEBRA_TILES:…], [SEARCH_IMAGE:…], <BOARD/>, <TILES/>, <GRAPH/> …) is removed before the student sees your message. So: use one of the tags above when a picture helps, put it on its own line, and NEVER mention a picture, graph, bars or diagram unless you wrote one of those tags in this same message.`;

    if (isLastTurn) {
      systemPrompt += `

CRITICAL FOR THIS RESPONSE: You MUST end your response with a question or a next step that requires the student to answer. Do NOT wrap up or summarize. Leave the problem in progress — ask them what they think the next step is, or pose a follow-up question. You are mid-conversation, not ending one.`;
    }

    // ── Build pipeline context ──
    // Include the current user message so the pipeline and LLM can see it
    // (mirrors chat.js which pushes to activeConversation.messages before building formattedMessages)
    const historyWithCurrentMessage = [...sanitizedHistory, { role: 'user', content: sanitizedMessage }];
    // Restore the board pin the pipeline set on a previous turn (server-held).
    const priorBoardPin = (req.session && req.session.trialBoardPin) || null;
    const { conversation, user } = buildTrialPipelineContext(historyWithCurrentMessage, priorBoardPin);

    // Format messages for LLM (same format as chat.js — includes current user message)
    const formattedMessages = historyWithCurrentMessage.map(m => ({ role: m.role, content: m.content }));

    // ── Run the full pipeline (observe → diagnose → decide → generate → verify) ──
    // skipPersist=true means no DB writes — everything else runs identically.
    const pipelineResult = await runPipeline(sanitizedMessage, {
      user,
      conversation,
      systemPrompt,
      formattedMessages,
      activeSkill: null,
      phaseState: null,
      hasRecentUpload: false,
      stream: false,
      res: null,
      aiProcessingStartTime: Date.now(),
      skipPersist: true,
      drawableVisuals: TRIAL_DRAWABLE,
    });

    // Keep the pictures the landing page draws; strip every other directive (it
    // would leak as raw `[GRAPH_3D:...]` text). Fall back if nothing is left.
    const safetyTurn = isSafetyTurn(sanitizedMessage);
    // The crisis line is deterministic here too (the model cannot be relied on for it).
    const reply = withCrisisLine(
      stripVisualDirectives(pipelineResult.text, TRIAL_DRAWABLE_SET) || "Let's take a look at this together — what's the first step you'd try?",
      sanitizedMessage
    );

    console.log(`[Trial Pipeline] ${pipelineResult._pipeline.messageType} → ${pipelineResult._pipeline.action} (flags: ${pipelineResult._pipeline.flags.join(', ') || 'none'})`);

    // Persist the board pin the pipeline just set (pose → pin, else null) so the
    // guard has the same canonical problem on the next turn. Server-side only.
    if (req.session) req.session.trialBoardPin = conversation.boardProblem?.tex || null;

    // Surface the ALREADY-GATED board commands the pipeline produced. These have
    // passed the full boardCommandGuard + Visual Gate chain inside runPipeline —
    // we do NOT re-generate or relax anything, only forward the text/math ops the
    // lightweight trial notebook can render. graph/image/model are skipped here
    // (they need workspace libs the landing page doesn't load) — follow-up.
    //
    // ONE SWITCH, the app's: WORK_BOARD (utils/featureFlags.js). The board came
    // out of the product because it did not update consistently; the pipeline
    // still runs it silently (the pin above is the verifier's grading anchor),
    // so its commands exist either way. Forwarding them here kept the preview
    // showing an "Our work" panel the real app no longer has — and with the
    // board off the prompt puts the math in the tutor's message, so the panel
    // was a second, less reliable copy of it. Off: nothing is sent, the
    // landing page's dock never opens.
    const board = !isWorkBoardEnabled() ? [] : (pipelineResult.boardCommands || [])
      .filter(c => c && TRIAL_BOARD_ACTIONS.has(c.action))
      .map(c => {
        // For graph cards, evaluate the function server-side with the vetted
        // rational engine and ship points. If it isn't plottable (unsupported
        // function, all-asymptote), drop it — never render a guessed curve.
        if (c.action === 'graph') {
          const g = samplePoints(c.fn);
          return g ? { action: 'graph', fn: c.fn, caption: c.caption || null, ...g } : null;
        }
        return c;
      })
      .filter(Boolean);

    // Engagement XP for the turn — rewards THINKING, never correctness (an answer
    // attempt earns whether right or wrong; showing work earns a bonus). Off-task
    // / gaming turns earn nothing. Accumulated server-side in the session.
    const xpAward = computeTrialXp(pipelineResult._pipeline && pipelineResult._pipeline.messageType, sanitizedMessage);
    if (req.session && xpAward.points) {
      req.session.trialXp = (req.session.trialXp || 0) + xpAward.points;
    }
    const xpTotal = (req.session && req.session.trialXp) || xpAward.points;

    // Increment server-side turn count AFTER successful response. A disclosure
    // does not spend a turn: it must never be the message that raises the wall.
    if (!safetyTurn) bumpTrialTurns(req);
    // Recorded here, in step with the turn counter, so the carried transcript can
    // never contain a turn the server did not actually serve.
    appendTrialTranscript(req, 'user', sanitizedMessage);
    appendTrialTranscript(req, 'assistant', reply, tutorId);
    const newTurnCount = safetyTurn ? serverTurns : serverTurns + 1;

    // Funnel telemetry. sessionID is an opaque, anonymized key (never an IP or
    // name), which is what lets preview rows be de-duped without storing anyone.
    //
    // preview_started fires on the FIRST student volley, not on the greeting:
    // the greeting is emitted automatically when the page loads, so counting it
    // would make every bot and bounce look like an engaged visitor and put a
    // meaningless denominator under the whole funnel.
    // Every request that reaches here is a served student volley, so the
    // once-only flag is the whole condition — gating on serverTurns would miss
    // the first volley whenever the greeting call failed and fell back.
    if (req.session && !req.session.__previewStartedLogged) {
      req.session.__previewStartedLogged = true;
      recordConversionEvent('preview_started', {
        sessionKey: req.sessionID,
        context: { tutorId },
      });
    }
    // preview_completed — reached the wall. This is the ask, and the denominator
    // for signup_started. (Was 'trial_exhausted'; renamed with the ladder, and
    // the old name is kept in the enum so historical rows still union in.)
    if (newTurnCount >= MAX_TURNS && req.session && !req.session.__trialExhaustedLogged) {
      req.session.__trialExhaustedLogged = true;
      recordConversionEvent('preview_completed', {
        sessionKey: req.sessionID,
        context: { tutorId, turns: newTurnCount },
      });
    }

    res.json({
      reply,
      board,
      xp: { awarded: xpAward.points, reason: xpAward.reason, total: xpTotal },
      turnCount: newTurnCount,
      turnsRemaining: Math.max(0, MAX_TURNS - newTurnCount),
      gated: !safetyTurn && newTurnCount >= MAX_TURNS,
      ...(safetyTurn ? { safety: true } : {})
    });

  } catch (error) {
    console.error('[Trial Chat] Pipeline error:', error.message);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
});

// GET /api/trial-chat/voice-preview/:tutorId lived here: an unauthenticated
// endpoint that spoke a tutor's canned voicePreview line, for the "Hear my
// voice" buttons on the landing page's tutor picker. The preview now runs on
// one fixed tutor and the picker moved to pick-tutor.html, which has its own
// buttons on the AUTHENTICATED /api/speak — so this was a public Cartesia
// endpoint with no callers left. Removed rather than kept "in case": an unused
// public surface is one nobody is watching.

const ttsProvider = require('../utils/ttsProvider');

/**
 * POST /api/trial-chat/speak
 * TTS for trial chat tutor responses — anonymous, rate-limited.
 * Strips LaTeX/markdown before sending to TTS.
 */
const trialTtsLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  // One read-aloud per message, for every preview the CHAT limiter already
  // allows this IP. A flat 15 was set when a preview was 4 turns; at 9 it was
  // tighter than one and a half previews, so on any shared IP — a family, a
  // classroom behind NAT — the audio died mid-conversation while the chat kept
  // going. An audio wall that arrives before the conversation wall is not a
  // limit, it is a bug that looks like a broken button.
  //
  // Raising it is only safe because the handler no longer speaks arbitrary
  // text: see tutorSaidThis below. The bound that matters is the INPUT, not
  // the rate.
  max: PREVIEW_SESSIONS_PER_IP * MAX_TURNS,
  keyGenerator: (req) => req.ip,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => {
    res.status(429).json({ error: 'TTS rate limit reached.' });
  }
});

router.post('/speak', trialTtsLimiter, async (req, res) => {
  const { tutorId, text } = req.body;

  if (!text || typeof text !== 'string') {
    return res.status(400).json({ error: 'Missing text.' });
  }

  if (!UNLOCKED_TUTOR_IDS.includes(tutorId)) {
    return res.status(400).json({ error: 'Invalid tutor.' });
  }

  // Speak only what the tutor actually said in this browser's session.
  //
  // This endpoint is anonymous and unauthenticated, and it used to speak any
  // 600 characters a caller posted — a free text-to-speech API on Cartesia's
  // meter, bounded only by a rate limit. The session transcript (added for
  // signup carryover) already holds every assistant line, so the legitimate
  // input set is small, known, and server-held. Fail closed: a caller with no
  // transcript has no tutor message to read, because they have not had one.
  if (!tutorSaidThis(req, text)) {
    return res.status(403).json({ error: 'Nothing to read aloud.' });
  }

  if (!ttsProvider.isConfigured()) {
    return res.status(503).json({ error: 'TTS unavailable.' });
  }

  // Clean text for TTS (strip picture tags, LaTeX and markdown). The text
  // arrives exactly as the tutor's reply was sent — tags included, or
  // tutorSaidThis would not recognise it — and a tag is not read aloud.
  let cleaned = stripVisualDirectives(text);
  cleaned = cleaned.replace(/\\\[([^\]]+)\\\]/g, '$1');
  cleaned = cleaned.replace(/\$\$([^$]+)\$\$/g, '$1');
  cleaned = cleaned.replace(/\\\(([^)]+)\\\)/g, '$1');
  cleaned = cleaned.replace(/\$([^$]+)\$/g, '$1');
  cleaned = cleaned.replace(/\*\*([^*]+)\*\*/g, '$1');
  cleaned = cleaned.replace(/\*([^*]+)\*/g, '$1');
  cleaned = cleaned.replace(/\\frac\{([^}]+)\}\{([^}]+)\}/g, '$1 over $2');
  cleaned = cleaned.replace(/\\sqrt\{([^}]+)\}/g, 'square root of $1');
  cleaned = cleaned.replace(/\^2\b/g, ' squared');
  cleaned = cleaned.replace(/\^3\b/g, ' cubed');
  cleaned = cleaned.replace(/\\[a-zA-Z]+/g, '');
  cleaned = cleaned.replace(/[{}]/g, '');
  cleaned = cleaned.replace(/\s+/g, ' ').trim();

  if (!cleaned) {
    return res.status(400).json({ error: 'No speakable text.' });
  }

  // Limit TTS text length
  if (cleaned.length > 600) {
    cleaned = cleaned.substring(0, 600);
  }

  const tutor = TUTOR_CONFIG[tutorId];
  const voiceId = ttsProvider.resolveVoiceId(tutor.cartesiaVoiceId);

  try {
    const audioBuffer = await ttsProvider.generateAudio(cleaned, voiceId);
    const contentType = ttsProvider.getContentType();

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(audioBuffer);
  } catch (err) {
    console.error(`[Trial Chat] TTS error for ${tutorId}:`, err.message);
    res.status(500).json({ error: 'TTS failed.' });
  }
});

module.exports = router;
module.exports.stripVisualDirectives = stripVisualDirectives; // exported for tests
module.exports.TRIAL_DRAWABLE = TRIAL_DRAWABLE;
module.exports.computeTrialXp = computeTrialXp; // exported for tests
module.exports.isSafetyTurn = isSafetyTurn;
module.exports.safetyReplyAtGate = safetyReplyAtGate;
// The preview's turn cap, exported so tests drive off the real number instead
// of a literal. tests/integration/trialChatGate.test.js used to hardcode 4, so
// raising the cap failed it for the one reason that is not a bug.
module.exports.MAX_TURNS = MAX_TURNS;
module.exports.appendTrialGreeting = appendTrialGreeting;
