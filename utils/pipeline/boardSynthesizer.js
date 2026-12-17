/* ============================================================
   boardSynthesizer.js — deterministic WorkBoard card emission.

   Why this exists
   ---------------
   The LLM is supposed to emit <BOARD action="…" /> tags inline so
   the WorkBoard panel mirrors the live work. Compliance is
   unreliable: even with strong prompting, the model regularly
   forgets the pose card at the start of a problem, drops the
   verify at the end, and produces only some of the intermediate
   resolve/apply cards.

   The previous safety net (inferWorkspace) only fired when the
   LLM emitted ZERO tags for the turn, and couldn't handle pose
   or verify. That left the most common failure mode — "tutor
   emits one tag mid-problem, board misses bookends" — uncovered.

   This module is the authoritative deterministic emitter. It runs
   every turn, derives the cards that *should* exist from
   pipeline ground truth (math engine + diagnose stage + the
   student's literal text), and the caller merges its output with
   any LLM-emitted tags (LLM wins on duplicates so its phrasing
   is preserved).

   Ground truth, not guesswork
   ---------------------------
   - POSE: triggered when a parseable math problem appears in
     either side of this turn AND there is no active problem on
     the board (lastBoardAction is null|verify|clear).
   - APPLY: student named an operation; tutor affirmed.
   - RESOLVE: student stated an intermediate equation (variable
     still on the LHS); tutor affirmed.
   - VERIFY: student stated the final answer AND the diagnose
     stage's math engine confirms it. The tutor's text is NOT
     consulted — if the math engine says correct, the board
     reflects that even when the tutor's prose hedges (the
     hedging is a separate bug; the board should not propagate
     it).

   The #1 product rule (no answer reveal) is still enforced
   downstream by enforcePedagogyRule. This module's outputs run
   through that guard too — defense in depth.
   ============================================================ */

'use strict';

const { oneVarEquation } = require('./boardContinuity');
const { parseCleanProblem, verifyAnswer, isEquationSideFragment, hasVariableEquation } = require('../mathSolver');
const { isPosable, isBareValue, answersArithmetic } = require('./boardValue');
const { normalizeMathOperators, normalizeMathUnicode } = require('../mathUnicodeNormalizer');

// ---------------------------------------------------------------------------
// Board reference — student explicitly asks to use the work board
// ---------------------------------------------------------------------------

// Tight, false-alarm-averse patterns: the student is literally pointing at the
// board ("show me on the work board", "put it on the board", "draw it"). We
// deliberately require the word "board"/"workspace" or an explicit "draw it" —
// bare "on board" is excluded because it collides with the agreement idiom
// ("I'm on board with that"). Used only as a backstop when no board command
// survived the turn, so a false positive's worst case is re-posing the
// already-pinned problem.
const BOARD_REFERENCE_PATTERNS = [
  /\bwork\s?board\b/i,
  /\bwhite\s?board\b/i,
  /\bworkspace\b/i,
  /\bthe\s+board\b/i,
  /\bdraw\s+(?:it|that|this)\b/i,
  /\bshow\s+me\s+on\b/i,
];

/**
 * True if the student's message explicitly references the work board /
 * workspace or asks the tutor to draw the problem out.
 *
 * @param {string} text
 * @returns {boolean}
 */
function detectBoardReference(text) {
  if (!text || typeof text !== 'string') return false;
  return BOARD_REFERENCE_PATTERNS.some(p => p.test(text));
}

// ---------------------------------------------------------------------------
// Detectors — operations, intermediate equations, final answers
// ---------------------------------------------------------------------------

// Verbs/phrases that signal the student is naming an operation to
// apply to both sides. Mirrors boardCommandGuard.OPERATION_KEYWORDS
// so the guard won't drop what we emit. Kept as a flat list of
// regex-friendly tokens we look for inside the message.
const APPLY_KEYWORD_PATTERNS = [
  // arithmetic ops with "both sides"
  /\b(add|adding|added)\b[^.?!]*\bboth\s+sides\b/i,
  /\b(subtract|subtracting|subtracted)\b[^.?!]*\bboth\s+sides\b/i,
  /\b(multiply|multiplying|multiplied|times)\b[^.?!]*\bboth\s+sides\b/i,
  /\b(divide|dividing|divided)\b[^.?!]*\bboth\s+sides\b/i,
  // shorthand: "-3 on both sides", "+5 to both sides"
  /[+\-]\s*\d+(?:\.\d+)?\s*(?:on|to|from)?\s*both\s+sides/i,
  // bare "divide by N" / "multiply by N"
  /\b(divide|multiply)\s+by\s+\S+/i,
  // structural ops
  /\bcombine\s+like\s+terms\b/i,
  // keeps what is being distributed when the student says it: "distribute the 3"
  /\bdistribut(?:e|ing)\b(?:\s+(?:the\s+)?-?\d+(?:\.\d+)?[a-z]?\b)?/i,
  /\bfactor\s+(?:out\s+)?\S+/i,
  /\bsimplify\b/i,
  /\bisolate\s+\S+/i,
  // Mr. Nappier methodology
  /\b(box|opposite|opposites|zero\s+pairs?)\b/i,
];

// "the 3 and the x are side by side so I gotta…" — student named the
// situation but not the operation. We want APPLY to require an
// actual operation verb, not just adjacency talk.
function detectAppliedOperation(studentText) {
  if (!studentText || typeof studentText !== 'string') return null;
  const t = studentText.trim();
  if (t.length === 0 || t.length > 240) return null;
  if (/[?]$/.test(t)) return null; // questions don't apply

  for (const rx of APPLY_KEYWORD_PATTERNS) {
    const m = t.match(rx);
    if (m) {
      // Use the matched phrase as the op text — it traces back to the
      // student's message verbatim, so the pedagogy guard's
      // opMatchesStudentText check is guaranteed to pass.
      return m[0].toLowerCase().trim();
    }
  }
  return null;
}

// "3x = 21", "2x = 16", "y - 4 = 8". Variable still on LHS so it's
// an intermediate step, not a final answer.
const RX_INTERMEDIATE_EQUATION = /(?:^|\s)(-?\d*[a-z](?:\s*[+\-*/]\s*\d+)?)\s*=\s*(-?\d+(?:\.\d+)?(?:\/\d+)?)(?=$|[\s.,!?])/i;

// Bare final solution: "x = 7", "y = 2/3".
const RX_FINAL_SOLUTION = /(?:^|\s)([a-z])\s*=\s*(-?\d+(?:\.\d+)?(?:\/\d+)?)(?=$|[\s.,!?])/i;

// "3(7) - 5 = 16", "4(6) + 3 = 27". Both sides arithmetic.
const RX_SUBSTITUTION_CHECK = /(?:^|\s)((?:-?\d+(?:\.\d+)?[\s+\-*/().^]*){2,})\s*=\s*(-?\d+(?:\.\d+)?)(?=$|[\s.,!?])/;

// Bare arithmetic answer — the WHOLE message is a number, decimal,
// fraction, or mixed number, with no variable and no "=". This is the
// final answer for a problem that has no variable to anchor on
// (fraction multiplication, mixed-number arithmetic, "evaluate …").
// "x = 8" answers go through detectFinalSolution; this fills the gap that
// left arithmetic problems with no verify card. Trailing "!"/"." allowed
// ("8!", "4/15."). The math engine (diagnosis.isCorrect) is the truth
// gate, so this only needs to recognize the shape, not judge it.
const RX_BARE_FINAL_ANSWER = /^(-?\d+(?:\.\d+)?(?:\s+\d+\/\d+|\/\d+)?)\s*[!.]*$/;

function detectIntermediateEquation(studentText) {
  if (!studentText || typeof studentText !== 'string') return null;
  const t = studentText.trim();
  if (t.length === 0 || t.length > 240) return null;
  if (/[?]$/.test(t)) return null;
  if (/\b(is|does|should|maybe|i\s+think|i\s+guess)\b/i.test(t)) return null;

  // A final solution like "x = 7" matches RX_INTERMEDIATE_EQUATION too
  // when the coefficient is missing — gate it out so verify wins.
  if (RX_FINAL_SOLUTION.test(t)) return null;

  const m = t.match(RX_INTERMEDIATE_EQUATION);
  if (!m) return null;

  const lhs = m[1].trim();
  const rhs = m[2].trim();
  // LHS must contain a letter and a digit-adjacent coefficient or
  // operator, otherwise it's just "x = 7" with whitespace noise.
  if (!/[a-z]/i.test(lhs)) return null;
  if (!/\d|[+\-*/]/.test(lhs)) return null;

  return `${lhs} = ${rhs}`;
}

// Detect a bare algebraic EXPRESSION the student stated as a rewrite step —
// factoring, regrouping, simplifying — which carries no "=" and is therefore
// missed by the equation/final/substitution detectors. Without this, an entire
// class of problems (factoring, simplification) leaves the board frozen at the
// pose while the whole solve happens in chat.
//
// Deliberately conservative so a sentence can NEVER land on the board: the
// message must be essentially pure math — a single-letter variable, real
// expression structure (exponent/grouping/multi-term), a digit, and crucially
// NO multi-letter word (any run of 2+ letters is prose, not a variable). The
// caller still gates on an open cycle + tutor affirmation, and the pedagogy
// guard still requires the tex to trace to the student's own text.
function detectIntermediateExpression(studentText) {
  if (!studentText || typeof studentText !== 'string') return null;
  const t = studentText.trim();
  if (t.length === 0 || t.length > 120) return null;
  if (/[?]$/.test(t)) return null;
  if (t.includes('=')) return null;            // equations handled elsewhere
  if (/[a-z]{2,}/i.test(t)) return null;       // any 2+ letter run = prose word
  if (!/[a-z]/i.test(t)) return null;          // must contain a variable
  if (!/\d/.test(t)) return null;              // and a number
  if (!/[+\-*/^()]/.test(t)) return null;      // and operator/exponent/grouping
  // Require real multi-term/grouped structure — not a lone term like "3x^2".
  const hasGroup = /[()]/.test(t);
  const termOps = (t.match(/[+\-]/g) || []).length;
  if (!hasGroup && termOps < 2) return null;

  return t.replace(/\s+/g, ' ').trim();
}

function detectFinalSolution(studentText) {
  if (!studentText || typeof studentText !== 'string') return null;
  const t = studentText.trim();
  if (t.length === 0 || t.length > 200) return null;
  if (/[?]$/.test(t)) return null;
  if (/\b(is|does|should|maybe|i\s+think|i\s+guess)\b/i.test(t)) return null;

  const m = t.match(RX_FINAL_SOLUTION);
  if (!m) return null;
  return { variable: m[1], value: m[2], tex: `${m[1]} = ${m[2]}` };
}

// A bare arithmetic final answer ("8", "8!", "3/20", "2 1/2"). Returns the
// answer string (no trailing punctuation) or null. Kept strict — the whole
// message must BE the answer — so problem references like "number 2" or
// "#3" never match. Correctness is judged upstream by the math engine.
function detectBareFinalAnswer(studentText) {
  if (!studentText || typeof studentText !== 'string') return null;
  // The math keyboard sends LaTeX: "-\\frac{1}{4}" is the bare answer -1/4.
  const t = studentText.trim()
    .replace(/^\\\(|\\\)$|^\$|\$$/g, '').trim()
    .replace(/(\d)\s*\\[dt]?frac\s*\{\s*(\d+)\s*\}\s*\{\s*(\d+)\s*\}/g, '$1 $2/$3')   // a mixed number
    .replace(/\\[dt]?frac\s*\{\s*(-?\d+)\s*\}\s*\{\s*(\d+)\s*\}/g, '$1/$2')
    .replace(/[−–]/g, '-');
  if (t.length === 0 || t.length > 24) return null;
  if (/[?]$/.test(t)) return null;
  const m = t.match(RX_BARE_FINAL_ANSWER);
  if (!m) return null;
  return m[1].trim();
}

// Render a bare answer as KaTeX so the verify card matches the board's
// fraction styling: "4/15" → "\frac{4}{15}", "2 1/2" → "2\frac{1}{2}".
function bareAnswerToTex(ans) {
  let m = ans.match(/^(-?\d+)\s+(\d+)\/(\d+)$/); // mixed number
  if (m) return `${m[1]}\\frac{${m[2]}}{${m[3]}}`;
  m = ans.match(/^(-?)(\d+)\/(\d+)$/);           // simple fraction; the sign goes in front
  if (m) return `${m[1]}\\frac{${m[2]}}{${m[3]}}`;
  return ans;
}

function detectSubstitutionCheck(studentText) {
  if (!studentText || typeof studentText !== 'string') return null;
  const t = studentText.trim();
  if (t.length === 0 || t.length > 240) return null;
  if (/[?]$/.test(t)) return null;
  // Must not also contain a variable — "3x = 21" is intermediate, not check.
  if (/[a-z]/i.test(t.replace(/[a-z]\s*=/gi, '='))) return null;

  const m = t.match(RX_SUBSTITUTION_CHECK);
  if (!m) return null;
  const lhs = m[1].trim();
  // LHS must contain operators or parens, otherwise it's trivial.
  if (!/[+\-*/().^]/.test(lhs)) return null;
  return `${lhs} = ${m[2].trim()}`;
}

// ---------------------------------------------------------------------------
// Tutor affirmation gate (reused for apply/resolve where math engine
// can't confirm correctness independently). Same conservative bias
// as inferWorkspace.js: any negation signal vetoes.
// ---------------------------------------------------------------------------

const NEGATION_SIGNALS = [
  /\bnot\s+(?:quite|exactly|right|correct|yet)\b/i,
  /\btry\s+(?:again|once more|that again)\b/i,
  /\b(?:actually|but)\b[^.!?]*\b(?:not|isn['’]t|wasn['’]t|wrong|incorrect)\b/i,
  /\blet\s+(?:me|us)\s+(?:show|explain|walk)\b/i,
  /\b(?:close|good\s+attempt|good\s+try)[,!.\s]/i,
  /\bhmm?[,.\s]/i,
  /\bdouble[-\s]check\b/i,
  /\bremember\b[^.!?]*\b(?:that|the\s+rule)\b/i,
  /\bwhat\s+if\b/i,
];

const STRONG_AFFIRM = [
  /\byes[,!.\s]/i,
  /\b(?:exactly|precisely|perfect|spot\s+on|nailed\s+it|you\s+got\s+it|you\s+did\s+it)\b/i,
  /\bthat['’]s\s+(?:right|correct|it|exactly\s+right)\b/i,
  /\b(?:correct|right)\b[!,.\s]/i,
  /\b(?:nice|great|awesome|brilliant)\s+(?:work|job|move|catch|step|reasoning)\b/i,
  /\b(?:woohoo|woo|yay)\b/i,
  /\bclean\s+solution\b/i,
  /\bgood\s+(?:job|work)\b/i,
];

function tutorAffirms(tutorResponse) {
  if (!tutorResponse || typeof tutorResponse !== 'string') return false;
  const t = tutorResponse.trim();
  if (t.length === 0) return false;
  for (const rx of NEGATION_SIGNALS) {
    if (rx.test(t)) return false;
  }
  for (const rx of STRONG_AFFIRM) {
    if (rx.test(t)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Canonical problem text — what goes on the pose card.
// Mirrors persist.js extractCanonicalProblemText for the cases we care
// about (linear equations, arithmetic), but lives here so the
// synthesizer doesn't import from persist (which has DB-touching
// dependencies).
// ---------------------------------------------------------------------------

// Reconstruct a quadratic's tex from mathSolver's coefficient shape
// { a, bSign, b, cSign, c }. Drops unit coefficients (1x² → x²,
// 1x → x) and zero terms so the card reads the way a student writes it.
function quadraticTex(p, withEquals) {
  const a = p.a;
  let head;
  if (a === 1) head = 'x^2';
  else if (a === -1) head = '-x^2';
  else head = `${a}x^2`;

  let mid = '';
  if (p.b !== undefined && p.b !== 0) {
    const coeff = p.b === 1 ? '' : `${p.b}`;
    mid = ` ${p.bSign || '+'} ${coeff}x`;
  }

  let tail = '';
  if (p.c !== undefined && p.c !== 0) {
    tail = ` ${p.cSign || '+'} ${p.c}`;
  }

  const expr = `${head}${mid}${tail}`.trim();
  return withEquals ? `${expr} = 0` : expr;
}

function canonicalProblemTex(problem) {
  if (!problem) return null;
  switch (problem.type) {
    case 'general_linear':
      // mathSolver returns { leftExpr, rightExpr, ... } for linear
      // equations — no `equation` or `expression` field. Compose
      // from the parsed sides so the tex matches what the student
      // sees.
      if (problem.leftExpr !== undefined && problem.rightExpr !== undefined) {
        return `${problem.leftExpr} = ${problem.rightExpr}`;
      }
      return problem.equation || problem.expression || null;
    case 'quadratic_equation':
      // mathSolver returns { a, bSign, b, cSign, c } for quadratics —
      // no `equation`/`expression` field — so reconstruct the trinomial.
      if (problem.a !== undefined) return quadraticTex(problem, /*withEquals*/ true);
      return problem.equation || problem.expression || null;
    case 'expand_polynomial':
    case 'factor_quadratic':
    case 'factor_diff_of_squares':
      // Same coefficient shape, but a factoring/expansion task shows the
      // bare trinomial (no "= 0").
      if (problem.a !== undefined) return quadraticTex(problem, /*withEquals*/ false);
      return problem.expression || null;
    case 'evaluation':
      // The evaluation type is mathSolver's catch-all when text like
      // "the equation 3x - 5 = 16." doesn't match a more specific
      // pattern. Its `expression` field carries the raw text it
      // grabbed — often including prose. Reject anything that
      // doesn't look like a clean math expression to avoid posting
      // garbage tex on the board.
      if (!problem.expression) return null;
      if (/[a-z]{4,}/i.test(problem.expression)) return null; // prose words
      return problem.expression;
    case 'arithmetic':
      if (problem.left !== undefined && problem.right !== undefined && problem.operator) {
        return `${problem.left} ${problem.operator} ${problem.right}`;
      }
      return null;
    case 'limit':
      if (problem.raw && typeof problem.approachValue === 'number') {
        return `lim x→${problem.approachValue} of ${problem.raw}`;
      }
      return problem.raw || null;
    default:
      // Same prose-rejection rule as the evaluation case: only let
      // through fields that look like real math expressions.
      // eslint-disable-next-line no-case-declarations
      const candidate = problem.expression || problem.equation || problem.raw;
      if (!candidate) return null;
      if (/[a-z]{4,}/i.test(candidate)) return null;
      return candidate;
  }
}

function detectPosedProblem(text) {
  if (!text || typeof text !== 'string') return null;
  // Bound the input — tutor messages can run long and we don't want
  // to scan multi-paragraph recaps. The first 600 chars cover any
  // realistic "Solve …" intro line.
  const sample = text.slice(0, 600);
  // parseCleanProblem handles whole-string parsing, prose rejection,
  // and math-substring extraction internally.
  const result = parseCleanProblem(sample);
  if (!result.hasMath || !result.solution?.success) return null;
  const tex = canonicalProblemTex(result.problem);
  if (!tex) return null;
  return { tex, problem: result.problem, correctAnswer: String(result.solution.answer) };
}

// A fresh problem *statement* is a single ask — one equation/expression,
// optionally prefixed with a command verb. A worked-solution message
// (multiple equation lines, or a stated "x = …" answer) is the student's
// scratch work, NOT a new problem to pin on the board. This guard is what
// stops an intermediate derivation line from being posed as the PROBLEM.
function looksLikeProblemStatement(text) {
  if (!text || typeof text !== 'string') return false;
  const t = text.trim();
  // A stated solution ("x = 2 or -6", "y= -3") is the end of work, never
  // a new problem. Require the variable isolated on one side so a real
  // problem like "2x = 10" isn't misread as an answer. The value may arrive
  // LaTeX-wrapped ("x = \\(\\frac{4}{3}\\)") — MathLive and the chat composer
  // both emit that, and the 2026-09-09 sign-error transcript slipped past
  // this check exactly because the digit sat behind "\\(\\frac".
  if (/(^|[\s,(])[a-z]\s*=\s*(?:\\\(|\\\[|\$)?\s*-?\s*(?:\d|\\frac)/i.test(t)) return false;
  // An "= … =" chain with a purely numeric middle ("3x = 11 - 7 = 4") is a
  // worked line, never an ask. A system on one line ("2x + y = 5, x - y = 1")
  // has a variable between its equals signs and is unaffected.
  if (/=\s*[\d\s.+\-*/^()]+=/.test(t)) return false;
  // Two or more equation/expression lines = a derivation, not a fresh ask.
  const eqLines = t.split(/\n+/).map(l => l.trim())
    .filter(l => /=/.test(l) || /[+\-*/^]/.test(l));
  if (eqLines.length >= 2) return false;
  return true;
}

// Explicit "I'm starting a new problem" verbs. Required before we'll
// REPLACE a problem already pinned on the board — an intermediate
// equation like "3x = 21" carries no cue and must never be mistaken for
// a new problem to re-pose.
// "what is" opens a problem only when math follows it: "what is 3/4 + 1/2",
// never "what is left after the 5/6" — that question cleared a student's card
// and pinned the 5/6 it mentioned as a new problem (owner's phone, 2026-11-28).
const NEW_PROBLEM_CUE = /\b(?:solve|factor|simplify|expand|evaluate|graph|compute|calculate|find|new\s+problem|next\s+problem|another\s+(?:one|problem))\b|\bwhat(?:'s|\s+is)\s+(?=\\\(|\\\[|\$|\\frac|\\sqrt|[-−(]?\s*\d)/i;

// The clause a student's cue verb introduces — "solve 3x - 7 = 11. i did
// 3x = 11 - 7 = 4 so x = 4/3" → "3x - 7 = 11". A message that hands over a
// problem AND an attempt at it is common ("here's the question, here's what I
// did"), and the problem is the clause after the verb; everything after the
// sentence break is the student's work. A period counts as a break only when
// followed by whitespace/end, so "solve 2.5x = 10" keeps its decimal.
const STATED_PROBLEM_CLAUSE_RX = /\b(?:solve|factor|simplify|expand|evaluate|graph|compute|calculate|find|what\s+is)\b[\s:]*(?:for\s+[a-z]\s*[:,]?\s*)?([^?!\n]+?)(?=\s*(?:[?!\n]|\.(?:\s|$)|$))/i;

function extractStatedProblemClause(text) {
  if (!text || typeof text !== 'string') return null;
  const m = text.match(STATED_PROBLEM_CLAUSE_RX);
  if (!m) return null;
  const clause = m[1].trim();
  return clause || null;
}

// Flatten tex/text the same way for the fragment checks below: LaTeX
// delimiters and \frac unwrapped, operator spellings folded, whitespace gone.
function flattenMath(s) {
  return normalizeMathOperators(normalizeMathUnicode(String(s || ''))).replace(/\s+/g, '');
}

// A pure-arithmetic pose derived from a STUDENT message that also carries an
// equation with a variable is the student's own scratch ("11 - 7", "4/3"),
// never the problem — the problem is the equation. Broader than
// isEquationSideFragment on purpose: this only judges poses extracted from
// the student's own text, where a numeric bit beside an algebra equation has
// exactly one meaning.
function numericFragmentBesideEquation(tex, studentText) {
  const expr = flattenMath(tex);
  if (!expr || /[a-z]/i.test(expr)) return false;
  return hasVariableEquation(studentText);
}

// The problem a STUDENT message states, if any — the cue clause first
// ("solve 3x - 7 = 11. i did …" → the equation, not the work), else the whole
// message; in both cases the text judged must read as a problem statement, not
// worked scratch, and a numeric fragment next to an algebra equation is never
// promoted. Returns { tex, problem, correctAnswer } or null.
// The math field wraps each piece a student types in its own delimiters, so
// "solve x^2 - 5x - 14 = 0" arrives as "solve \\(x^{2}\\) - 5x - 14 = 0": one
// span, then bare text. Read span by span, the problem was "- 5x - 14 = 0" —
// posed over the tutor's own correct pose of the quadratic, sealing that one
// "Not finished yet" and pinning the fragment for the grader (live, 2026-11-25
// and again 2026-11-26). Inline delimiters carry no meaning in a student's
// message; the math is the whole line.
function unwrapMathField(text) {
  return String(text)
    .replace(/\\[()]/g, '')
    .replace(/\^\{(-?\w+)\}/g, '^$1')
    .replace(/[ \t]{2,}/g, ' ');
}

// A request and a student's proposed transformation can both be solvable
// equations. Parse the request separately, never by choosing the last match.
// Restrict this override to one explicit equation on each side of a work cue.
function assignmentAndAttempt(text) {
  if (typeof text !== 'string' || !text.includes('=')) return null;
  const parts = unwrapMathField(text).split(/\bI\s+(?:got|wrote|tried|found)\b/i);
  if (parts.length !== 2) return null;
  let [request, work] = parts;
  // Only reverse the order when the student explicitly labels the assignment.
  // "I got ... then ..." on its own can be two steps of the same exercise.
  const label = /\b(?:the|my|original)\s+(?:original\s+)?(?:homework|question|problem|equation)\s+(?:is|was|says|reads)\b\s*:?\s*/i;
  if (!request.includes('=')) {
    const marker = work.match(label);
    if (!marker) return null;
    request = work.slice(marker.index);
    work = work.slice(0, marker.index);
  }
  if (![request, work].every(part => part.split('=').length === 2)) return null;
  const clause = extractStatedProblemClause(request)
    || request.match(/\bshow\s+me\s+([^?!\n]+)/i)?.[1].trim()
    || request.split(label)[1]?.trim();
  if (!clause || !clause.includes('=') || !looksLikeProblemStatement(clause)) return null;
  const assignment = detectPosedProblem(clause.replace(/[.,;]$/, ''));
  if (!assignment || !assignment.tex.includes('=') || !/[a-z]/i.test(assignment.tex)) return null;
  return { assignment, work };
}

function detectStudentStatedProblem(rawMessage) {
  if (!rawMessage || typeof rawMessage !== 'string') return null;
  const split = assignmentAndAttempt(rawMessage);
  if (split) return split.assignment;
  const studentMessage = unwrapMathField(rawMessage);
  const clause = extractStatedProblemClause(studentMessage);
  const candidates = clause ? [clause, studentMessage] : [studentMessage];
  for (const statement of candidates) {
    const posed = detectPosedProblem(statement);
    if (!posed) continue;
    if (!looksLikeProblemStatement(statement)) continue;
    if (numericFragmentBesideEquation(posed.tex, studentMessage)) continue;
    // A lone value is an ANSWER or a mention, not a problem, unless the words
    // ask for something to be done to it (boardValue.js).
    if (!isPosable(posed.tex, statement)) continue;
    return posed;
  }
  return null;
}

// The problem the tutor's previous message offered with a pose cue ("Try this
// one: …"), when the student's reply is math aimed at it. Only the most
// recent assistant message counts — an older offer is no longer the open ask.
function problemOfferedLastTurn(recentAssistantMessages, studentMessage) {
  if (!Array.isArray(recentAssistantMessages) || !recentAssistantMessages.length) return null;
  if (!/\d/.test(String(studentMessage || ''))) return null;
  const last = recentAssistantMessages[recentAssistantMessages.length - 1];
  const text = typeof last === 'string' ? last : (last && last.content);
  if (!text || typeof text !== 'string') return null;
  const cue = text.match(TUTOR_NEW_PROBLEM_CUE);
  if (cue) {
    // Read from the cue on: a greeting's opening small talk is not the problem.
    const offered = detectPosedProblem(text.slice(cue.index));
    return offered && isPosable(offered.tex, text) ? offered : null;
  }
  // No cue, but the tutor ASKED one: "…what is −3/4 + 1/2? Or pick another
  // topic." The student's reply answers that question, so that question is
  // the problem — not the answer they typed, which is what used to be pinned.
  // Only a question holding something to DO counts (never a lone value).
  const questions = text.split(/(?<=[.!?])\s+/).filter((q) => /\?\s*$/.test(q));
  for (let i = questions.length - 1; i >= 0; i--) {
    const asked = detectPosedProblem(questions[i]);
    if (asked && !isBareValue(asked.tex)) return asked;
  }
  return null;
}

// A problem detected in the tutor's reply that is just one of the student's
// own lines quoted back ("look at 2x - 3 = 4 + x") is their work, not a pose.
function quotesStudentLine(tex, studentMessage) {
  const flatTex = flattenMath(tex);
  return !!flatTex && flattenMath(studentMessage).includes(flatTex);
}

// The single answer the pinned problem solves to, when the pin is an EQUATION
// with a variable the exact engine solves ("3x - 7 = 11" → 6). Null when the
// pin isn't such an equation, doesn't parse, doesn't solve, or has a root SET
// (multi-root closes are judged by diagnose's accumulator, not here). Limited
// to variable equations on purpose: arithmetic pins reach the board as the
// model's LaTeX ("3\\frac{1}{2} \\times 2\\frac{2}{7}") and the engine can
// misread those — a wrong answer here would veto a right verify.
function pinnedEquationAnswer(pinnedProblem) {
  if (!pinnedProblem || !hasVariableEquation(pinnedProblem)) return null;
  try {
    const r = parseCleanProblem(String(pinnedProblem));
    if (!r.hasMath || !r.solution?.success || r.solution.answer == null) return null;
    if (Array.isArray(r.solution.roots) && r.solution.roots.length > 1) return null;
    return String(r.solution.answer);
  } catch (_) {
    return null;
  }
}

// May this stated answer CLOSE the pinned problem? A verify card seals the
// PROBLEM card as solved and drops the pin, so it must answer THAT problem.
// diagnosis.isCorrect alone is not enough: it can be a verdict on the tutor's
// sub-question ("what does 11 - 7 equal?" → 4) or on an intermediate the
// tutor wrote down ("3x = 4" → 4/3), and a verify built on that closed
// 3x - 7 = 11 with x = 4/3. The engine's own target (diagnosis.correctAnswer)
// is what it graded against; when that isn't the pin's answer, the verdict
// was about something else. With no target, judge the stated value itself.
// When the pin can't be solved here, defer to the engine's verdict as before.
function answerClosesPin(value, pinnedProblem, diagnosis) {
  // An arithmetic pin ("5/6 + 1/4") is closed by its own value and by nothing
  // else — compared exactly, so a right verdict on a side question ("what do
  // you multiply by?" → 2/2) cannot seal it (owner's phone, 2026-11-28).
  const arithmetic = answersArithmetic(value, pinnedProblem);
  if (arithmetic !== null) return arithmetic;
  const pinAnswer = pinnedEquationAnswer(pinnedProblem);
  if (pinAnswer == null) return true;
  const target = diagnosis?.correctAnswer;
  const probe = target != null && target !== '' ? String(target) : String(value);
  try {
    return verifyAnswer(probe, pinAnswer).isCorrect === true;
  } catch (_) {
    return true;
  }
}

// How a TUTOR introduces a fresh problem ("un poco más picante this time —
// 2x^2+5x-3=0", "try this one", "here's another", "how about"). The student
// path uses NEW_PROBLEM_CUE; the tutor phrases it differently. Requiring a cue
// here is deliberately conservative — without one we do NOT re-pose, so the
// tutor's own intermediate scratch work never gets mistaken for a new problem.
const TUTOR_NEW_PROBLEM_CUE = /\b(this\s+time|try\s+(?:this|one|another|the\s+next)|here'?s\s+(?:a|one|another|the\s+next)|next\s+(?:one|problem)|how\s+about|let'?s\s+(?:try|do)|another\s+(?:one|problem)|new\s+(?:one|problem)|round\s+\d|level\s+up)\b/i;

// ---------------------------------------------------------------------------
// Geometry pose fallback — when parseCleanProblem can't see a problem.
//
// Why this exists: parseCleanProblem only recognizes equation-shaped
// math (general_linear, quadratic, factor, arithmetic, evaluation,
// limit). Geometry word problems — triangle congruence, circle area,
// equation-of-a-circle, similar-triangle ratios — come in as prose
// with concrete numbers and never parse, so the algebra-side pose
// detector returns null and the board sits empty for an entire
// geometry session.
//
// Strategy: detect that the tutor is *posing* a geometry problem
// (geometry vocab + problem-framing cue + at least one digit), then
// quote the question sentence verbatim into the pose tex. Verbatim
// quotation is ground truth — no guessing about what the problem
// means. KaTeX renders `\text{...}` as serif prose; if the
// sanitized sentence fails to parse the workspace falls back to
// textContent (see public/js/workspace.js:42).
// ---------------------------------------------------------------------------

const GEOMETRY_VOCAB = /\b(triangles?|circles?|angles?|radius|diameter|circumference|hypotenuse|polygons?|quadrilaterals?|parallelograms?|rectangles?|trapezoids?|pentagons?|hexagons?|perimeters?|congruent|similar|parallel|perpendicular|bisectors?|midpoints?|chords?|tangents?|secants?|arcs?|sectors?|(?:vertex|vertices)|legs?|diagonals?|altitudes?|medians?|centroids?|equation\s+of\s+(?:a|the)\s+circle|volumes?|surface\s+areas?|prisms?|cuboids?|cubes?|cylinders?|spheres?|cones?|pyramids?|tetrahedra)\b/i;

// "Question:", "Here's one", "What is …", "Find …", "Convert …",
// etc. Conservative — bare statements without a cue don't fire so
// concept explanations stay off the board.
const PROBLEM_CUE = /\b(question\s*:|here'?s\s+(?:a|one|another)|try\s+(?:this|one|the\s+following)|let'?s\s+try|what(?:\s+(?:is|are)|'?s)\b|find\s+(?:the|how|out)\b|calculate\b|determine\b|convert\b|how\s+(?:many|long|wide|much|tall|far)\b|solve\s+for\b)/i;

// Conversational offers Maya makes at the end of a concept explanation
// ("What would you like to explore next?", "Do you want to try one?").
// These end in '?' but are NOT posed problems — quoting them onto the
// board surfaces the prose recap before them as a fake PROBLEM card.
const OFFER_QUESTION = /\b(would you like|do you want|wanna|want to (?:try|explore|do|practice|work|tackle|see|learn|review|start|continue|keep)|shall we|should we|are you ready|ready to|what would you like|which would you|how does that (?:sound|look)|sound good|let me know|ready for)\b/i;

function extractProblemSentence(text) {
  // Prefer an explicit "Question:" marker — covers Maya's review-mode
  // formatting ("Question: Triangle ABC is congruent to …").
  const qMark = text.match(/Question\s*:\s*([\s\S]+?)(?:\n\n|$)/i);
  let body = qMark ? qMark[1] : text;
  body = body.trim();

  // Split into sentence units. The lookbehind keeps the terminator
  // on the preceding sentence so we can find the one ending in '?'.
  // Skip offer questions — they're tutor next-step prompts, not problems.
  const sentences = body.split(/(?<=[.!?])\s+/).filter(s => s.trim());
  let qIdx = sentences.findIndex(s => /\?\s*$/.test(s) && !OFFER_QUESTION.test(s));
  // Imperative asks ("Find the volume.", "Calculate the surface area.") carry
  // the problem without a '?'. Fall back to a PROBLEM_CUE sentence when no
  // question sentence exists. Only reached from detectGeometryProblem, which
  // has already confirmed geometry vocab + a number, so this stays scoped.
  if (qIdx === -1) {
    qIdx = sentences.findIndex(s => PROBLEM_CUE.test(s) && !OFFER_QUESTION.test(s));
  }
  if (qIdx === -1) return null;

  // Include up to two preceding setup sentences (the parameters) so
  // the pose card shows the full problem, not just the bare ask.
  // Praise is not a parameter ("Nice!", "Great job!").
  let start = Math.max(0, qIdx - 2);
  while (start < qIdx && /!\s*$/.test(sentences[start])) start++;
  const chunk = sentences.slice(start, qIdx + 1).join(' ').trim();
  if (chunk.length < 12 || chunk.length > 320) return null;
  return chunk;
}

// KaTeX \text{...} treats most prose as literal, but a handful of
// characters need neutralizing to avoid throwing.
function sentenceToTex(sentence) {
  const words = (t) => t
    .replace(/\\/g, ' ')
    .replace(/[${}#%&_^]/g, ' ')
    .replace(/\s{2,}/g, ' ');
  // The tutor's sentence carries its math in \( … \) or $ … $. Stripping the
  // backslashes from all of it printed "\(\theta\)" at the student as
  // "( theta )" (owner's phone, 2026-11-26). Words go in \text{…}; the math
  // between them stays math, and the card typesets it.
  // "$5 and $7" is money, not math: a $…$ run with a bare word in it is words.
  const isMath = (part) => !/[A-Za-z]{3,}/.test(part.replace(/\\[a-zA-Z]+/g, ' '));
  const raw = String(sentence).split(/(\\\([\s\S]*?\\\)|\$[^$\n]+\$)/);
  const parts = [];
  raw.forEach((part, i) => {
    const math = i % 2 === 1 && (part[0] !== '$' || isMath(part));
    if (math === (parts.length % 2 === 1)) parts.push(part);
    else if (parts.length) parts[parts.length - 1] += part;
    else parts.push(part);
  });
  if (parts.length === 1) return `\\text{${words(sentence).trim()}}`;
  const out = [];
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      const math = part.replace(/^\\\(|\\\)$/g, '').replace(/^\$|\$$/g, '').replace(/\\text\s*\{([^{}]*)\}/g, '$1').trim();
      if (math) out.push(math);
    } else {
      const w = words(part);
      if (w.trim()) out.push(`\\text{${w}}`);
    }
  });
  return out.join(' ').trim();
}

function detectGeometryProblem(tutorText) {
  if (!tutorText || typeof tutorText !== 'string') return null;
  const sample = tutorText.slice(0, 800);
  if (!GEOMETRY_VOCAB.test(sample)) return null;
  if (!PROBLEM_CUE.test(sample)) return null;
  // Concept explanations don't carry concrete numbers; a posed
  // problem nearly always does. This filter cheaply rules out
  // "Triangles have three angles" style narration.
  if (!/\d/.test(sample)) return null;

  const sentence = extractProblemSentence(sample);
  if (!sentence) return null;
  // Re-check vocab on the extracted chunk so we don't quote a
  // generic question from a tutor recap whose geometry vocab lived
  // in a different paragraph.
  if (!GEOMETRY_VOCAB.test(sentence)) return null;

  return { tex: sentenceToTex(sentence), sentence };
}

// ---------------------------------------------------------------------------
// Dedupe — does an LLM-emitted command already cover this synthesized one?
// ---------------------------------------------------------------------------

function normalizeForCompare(s) {
  if (!s || typeof s !== 'string') return '';
  // Fold typography first: the student types "2(x - 3) = 10", the model
  // re-poses "2(x−3)=10" (U+2212) or "2\left(x-3\right)=10". Same problem —
  // but compared raw, the re-pose read as NEW, so every turn auto-cleared the
  // board and the work card never advanced past the pose.
  let out = normalizeMathUnicode(s).toLowerCase();
  // Canonicalize operator synonyms so equivalent cards dedupe (QA P1-2):
  // "6 × 7", "6 \times 7", "6 * 7", "6 \cdot 7", "6 · 7" must all compare
  // equal. Fold BEFORE stripping backslashes so \times / \cdot / \div match.
  out = out
    .replace(/\\times\b|\\cdot\b|×|·|∗|\*/g, '*')
    .replace(/\\div\b|÷/g, '/');
  // strip whitespace and LaTeX structural punctuation/backslashes (this also
  // removes a trailing lone "\" artifact, so "6 \times 7 = 42 \" folds too)
  // Strip math delimiters, not grouping: 3(x-4) and 3x-4 are different.
  return out.replace(/\\[()[\]]/g, '').replace(/\s+/g, '').replace(/[\\${}]/g, '');
}

function commandsOverlap(a, b) {
  if (!a || !b || a.action !== b.action) return false;
  if (a.action === 'apply') {
    return normalizeForCompare(a.op) === normalizeForCompare(b.op);
  }
  // pose / resolve / verify all key on tex
  return normalizeForCompare(a.tex) === normalizeForCompare(b.tex);
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Synthesize the board commands this turn should emit, based on
 * pipeline ground truth.
 *
 * @param {object} params
 * @param {string} params.studentMessage   incoming student text
 * @param {string} params.tutorResponse    tutor's reply (post-tag-strip)
 * @param {object} params.diagnosis        diagnose-stage output
 * @param {object} params.observation      observe-stage output
 * @param {string|null} params.lastBoardAction
 * @param {Array} [params.recentAssistantMessages] not used yet; kept
 *        so callers can pass it without breaking when we extend later.
 * @returns {Array<{action:string, tex?:string, op?:string, check?:string}>}
 */
function synthesizeBoardCommands({
  studentMessage,
  tutorResponse,
  diagnosis,
  observation,
  lastBoardAction = null,
  pinnedProblem = null,
  recentAssistantMessages: _recentAssistantMessages = [],
} = {}) {
  const cards = [];

  const cycleIsClosed = !lastBoardAction
    || lastBoardAction === 'verify'
    || lastBoardAction === 'clear';

  // ── 1. POSE ──
  // A problem reaches the board one of two ways:
  //   • the board is empty → pose the problem the student bare-dropped
  //     ("solve 3x-5=16") or the tutor offered ("Try 4x+3=27");
  //   • a problem is already pinned but the student explicitly starts a
  //     DIFFERENT one → clear the old board and pose the new one.
  // `pinnedProblem` (conversation.boardProblem.tex) is the source of
  // truth for "what's on the board". Without it the synthesizer used to
  // re-parse whatever equation appeared in the turn and latch onto
  // intermediate scratch work (or leave a stale problem pinned).
  if (pinnedProblem) {
    // Replace only on an explicit, different new problem statement. An
    // intermediate equation ("3x = 21") carries no NEW_PROBLEM_CUE and
    // must not be mistaken for a fresh problem; a clear+pose resets the
    // board to the new one.
    const fresh = NEW_PROBLEM_CUE.test(studentMessage)
      ? detectStudentStatedProblem(studentMessage)
      : assignmentAndAttempt(studentMessage)?.assignment;
    if (fresh
        && normalizeForCompare(fresh.tex) !== normalizeForCompare(pinnedProblem)) {
      cards.push({ action: 'clear' });
      cards.push({ action: 'pose', tex: fresh.tex });
    } else {
      // The TUTOR may have posed a NEW problem ("un poco más picante this
      // time — 2x^2+5x-3=0"). The student-pose path above never sees that, so
      // the board — and the grader's pinnedProblemTex (conversation.boardProblem.tex)
      // — go stale, and the student's next answer gets checked against the OLD
      // problem (a correct answer graded wrong). Detect a tutor-posed new
      // problem too, gated: a fresh, solvable, DIFFERENT problem, stated as a
      // single ask (not multi-line worked scratch), with a tutor pose cue.
      const tutorFresh = detectPosedProblem(tutorResponse);
      if (tutorFresh
          && isPosable(tutorFresh.tex, tutorResponse)
          && TUTOR_NEW_PROBLEM_CUE.test(tutorResponse)
          && looksLikeProblemStatement(tutorResponse)
          && normalizeForCompare(tutorFresh.tex) !== normalizeForCompare(pinnedProblem)) {
        cards.push({ action: 'clear' });
        cards.push({ action: 'pose', tex: tutorFresh.tex });
      }
    }
  } else if (cycleIsClosed) {
    // Empty board. Prefer the student's message — if they introduced
    // the problem, the canonical text matches what they typed — but
    // never pose from the student's own worked solution.
    let posed = detectStudentStatedProblem(studentMessage);
    // The student is working a problem the tutor offered LAST turn — the
    // greeting's warm-up ("Try this one: 2(x − 3) = 4 + x") never pins, so
    // the first answer arrives on an empty board. Without this, the reply
    // below was the only source, and a reply that QUOTES the student's wrong
    // line ("look at 2x - 3 = 4 + x") posed that line as the problem
    // (live, 2026-11-03). Diagnose already grades against this same message.
    if (!posed) posed = problemOfferedLastTurn(_recentAssistantMessages, studentMessage);
    if (!posed) {
      const fromReply = detectPosedProblem(tutorResponse);
      if (fromReply && !quotesStudentLine(fromReply.tex, studentMessage) && isPosable(fromReply.tex, tutorResponse)) posed = fromReply;
    }
    // Geometry word problems don't parse as algebra; quote the
    // tutor's question sentence verbatim so the board reflects the
    // problem the student is looking at.
    if (!posed) {
      const geo = detectGeometryProblem(tutorResponse);
      if (geo) posed = { tex: geo.tex };
    }
    if (posed) {
      cards.push({ action: 'pose', tex: posed.tex });
    }
  }

  // After a pose this turn, downstream steps below should treat the
  // active cycle as "open" — but the lastBoardAction param reflects
  // the START of the turn, not after our synthesized pose. Track an
  // effective state so apply/resolve don't get suppressed.
  const effectiveLastAction = cards.some(c => c.action === 'pose')
    ? 'pose'
    : lastBoardAction;

  // Skip the rest of the rules when the board has no active problem
  // (e.g. small talk turns) — apply/resolve only make sense within
  // an open problem.
  const cycleOpen = effectiveLastAction
    && effectiveLastAction !== 'verify'
    && effectiveLastAction !== 'clear';

  if (!cycleOpen) {
    return cards;
  }

  // ── 2. APPLY ──
  // Student named an operation AND tutor affirmed. We deliberately
  // do NOT emit apply on the same turn as a pose — when the student
  // bare-drops "solve 3x-5=16" they haven't applied anything yet.
  if (effectiveLastAction !== 'pose' || lastBoardAction !== null) {
    const op = detectAppliedOperation(studentMessage);
    if (op && tutorAffirms(tutorResponse)) {
      cards.push({ action: 'apply', op });
    }
  }

  // ── 3. VERIFY ──
  // Two paths to a verify card:
  //   (a) student stated the final solution AND diagnose's math
  //       engine confirms correct (isCorrect === true). The tutor's
  //       prose is NOT consulted — if the engine says right, the
  //       board reflects truth even when the tutor hedges.
  //   (b) student stated a BARE arithmetic answer ("8", "4/15") with no
  //       variable to anchor on AND the math engine confirms it. We render
  //       "pinnedProblem = answer" using the open problem as the left side,
  //       so fraction/arithmetic problems get the same completed-work card
  //       that solve-for-x problems get via (a). Without this, the verify
  //       card could only ever fire on "x = …" form, so arithmetic finals
  //       never rendered.
  //   (c) student stated a substitution check ("3(7) - 5 = 16")
  //       AND the prior board action shows we're verifying a known
  //       solution. Tutor must affirm (no math engine in the loop
  //       for arbitrary substitution math).
  const finalSol = detectFinalSolution(studentMessage);
  const bareFinal = finalSol ? null : detectBareFinalAnswer(studentMessage);
  //   In every path the answer must also CLOSE the pinned problem
  //   (answerClosesPin): a correct verdict on a sub-question or on an
  //   intermediate must not seal the PROBLEM card.
  if (finalSol && diagnosis?.isCorrect === true && answerClosesPin(finalSol.value, pinnedProblem, diagnosis)) {
    const card = { action: 'verify', tex: finalSol.tex };
    cards.push(card);
  } else if (bareFinal && pinnedProblem && diagnosis?.isCorrect === true
             && answerClosesPin(bareFinal, pinnedProblem, diagnosis)) {
    // Strip a trailing period/space the pose tex may carry so the "= answer"
    // reads cleanly.
    const problemTex = String(pinnedProblem).replace(/[\s.]+$/, '');
    // An equation already asserts equality. Append a value only to an
    // expression. For equations use the actual variable, or just the answer
    // when the input cannot be identified as a single-variable equation.
    const answer = bareAnswerToTex(bareFinal);
    const equation = problemTex.includes('=') ? oneVarEquation(problemTex) : null;
    const lhs = problemTex.includes('=') ? equation?.v : problemTex;
    cards.push({ action: 'verify', tex: lhs ? `${lhs} = ${answer}` : answer });
  } else if (!finalSol && !bareFinal && pinnedProblem && diagnosis?.isCorrect === true
             && diagnosis.answersBoardProblem === true && observation?.answer?.value
             && pinnedEquationAnswer(pinnedProblem) == null) {
    // (d) an EXPRESSION answer — a derivative, a simplified form — that the
    //     verifier checked against the board problem itself. (a) and (b) only
    //     know "x = …" and bare numbers, so a confirmed derivative never
    //     closed its card and was sealed "Not finished yet" when the student
    //     moved on (live, 2026-11-26). Gated on answersBoardProblem: a correct
    //     verdict on a sub-question must not seal the problem.
    cards.push({ action: 'verify', tex: String(observation.answer.value) });
  } else {
    const subCheck = detectSubstitutionCheck(studentMessage);
    if (subCheck && tutorAffirms(tutorResponse)) {
      // We don't have the solution tex without conversation state;
      // emit verify keyed on the check expression. The board renders
      // verify cards that show the substitution as the proof of work.
      cards.push({ action: 'verify', tex: subCheck });
    }
  }

  // ── 4. RESOLVE ──
  // Student stated an intermediate equation AND tutor affirmed.
  // Skip if we already emitted a verify this turn (verify wins —
  // the work is done; no point posting an extra resolve).
  if (!cards.some(c => c.action === 'verify')) {
    const eq = detectIntermediateEquation(studentMessage);
    if (eq && tutorAffirms(tutorResponse)) {
      cards.push({ action: 'resolve', tex: eq });
    } else {
      // No equation form — but the student may have stated an expression
      // rewrite (a factoring/regrouping step). Post that as the resolve so the
      // board tracks factoring/simplification problems, not just solve-for-x.
      const expr = detectIntermediateExpression(studentMessage);
      if (expr && tutorAffirms(tutorResponse)) {
        cards.push({ action: 'resolve', tex: expr });
      }
    }
  }

  return cards;
}

/**
 * Merge synthesized cards with the LLM-emitted ones. LLM wins on
 * overlap so its phrasing (which may carry the model's wording for
 * the apply op string, etc.) is preserved.
 *
 * @returns {{added:Array, kept:Array, all:Array}}
 *   added — synthesized cards we appended
 *   kept  — LLM cards already present
 *   all   — final ordered list (pose → apply → resolve → verify),
 *           which is what should be sent to the client.
 */
function mergeWithLlmCommands(llmCommands, synthesized) {
  const llm = Array.isArray(llmCommands) ? llmCommands : [];
  const synth = Array.isArray(synthesized) ? synthesized : [];

  // ONE MOVE, ONE LABEL. The synthesizer words a move by the keyword it
  // matched ("distribute"); the model words the same move its own way
  // ("distribute the 3"). Matching on the exact text let both through, and the
  // card showed the step's label twice (owner on a preview account,
  // 2026-11-25: "Distribute came up and distribute 3"). A student's message
  // names one move, so when the model has already labelled it, the
  // synthesizer's label is that same one.
  const llmNamedTheMove = llm.some(l => l && l.action === 'apply');

  const added = [];
  for (const s of synth) {
    if (s && s.action === 'apply' && llmNamedTheMove) continue;
    if (!llm.some(l => commandsOverlap(l, s))) {
      added.push(s);
    }
  }

  // Order by canonical sequence — the frontend renders in array
  // order, so pose-first / verify-last produces the cleanest
  // animation when both LLM and synthesizer fire in the same turn.
  // `example` cards (read-only derivation steps) sit right after scaffold and
  // before the solve-cycle cards. Multiple examples share one rank; Array.sort
  // is stable, so their emission order — the order of the derivation — is kept.
  const ORDER = { clear: 0, pose: 1, scaffold: 2, example: 3, apply: 4, resolve: 5, verify: 6, graph: 7, image: 8 };
  const all = [...llm, ...added].sort((a, b) => {
    const ai = ORDER[a.action] ?? 99;
    const bi = ORDER[b.action] ?? 99;
    return ai - bi;
  });

  return { added, kept: llm, all };
}

/**
 * Drop redundant pose cards. The LLM sometimes re-poses a problem that's
 * already pinned on the board — most often after the student says something
 * like "use the board", where the model apologizes and re-emits a pose for the
 * SAME problem. That creates a duplicate PROBLEM card and, worse, a re-pose
 * resets the solve cycle and re-pins the problem, orphaning the student's
 * in-progress work and their final answer (the board-regression bug).
 *
 * Keeps at most one pose per problem and never a pose that just restates what's
 * already pinned. A genuinely NEW problem (different normalized tex) is kept —
 * the synthesizer pairs it with a `clear`, so the board still resets cleanly.
 *
 * A `clear` sitting right in front of a dropped pose is that pose's pair and
 * goes with it: on its own it seals the very card the re-pose restated
 * (2026-10-05 — the tutor restarted the pinned problem as clear + pose, and
 * one problem became a second card). An explicit start-over from the student
 * keeps the clear; that wipe was asked for.
 *
 * @param {Array} commands - merged board commands for this turn
 * @param {string|null} pinnedTex - conversation.boardProblem.tex (current pin)
 * @param {{startOver?: boolean}} [opts]
 * @returns {{ kept: Array, dropped: Array }}
 */
function dropRedundantPoses(commands, pinnedTex, { startOver = false } = {}) {
  const list = Array.isArray(commands) ? commands : [];
  const pinKey = pinnedTex ? normalizeForCompare(pinnedTex) : null;
  const seen = new Set();
  const kept = [];
  const dropped = [];
  for (const c of list) {
    if (!c || c.action !== 'pose') { kept.push(c); continue; }
    const key = normalizeForCompare(c.tex || '');
    if ((pinKey && key === pinKey) || seen.has(key)) {
      dropped.push(c);
      const prev = kept[kept.length - 1];
      if (!startOver && prev && prev.action === 'clear') dropped.push(kept.pop());
      continue;
    }
    seen.add(key);
    kept.push(c);
  }
  return { kept, dropped };
}

// Drop a pose whose tex is a line of the STUDENT'S OWN WORKING — a pure
// arithmetic expression that their message states as one side of an equation
// ("3x = 11 - 7 = 4" → a pose of "11 - 7"). Every pose source runs through
// this (the model's own tags, the synthesizer, the backfills), because the
// pedagogy guard allows `pose` unconditionally and the model does emit these:
// the PROBLEM card then shows the student's scratch, the pin follows it, and
// the grader certifies the wrong problem. A `clear` emitted as the pair of a
// dropped pose goes with it — a lone clear would wipe the real problem.
function dropScratchFragmentPoses(commands, studentMessage) {
  const list = Array.isArray(commands) ? commands : [];
  if (!studentMessage || typeof studentMessage !== 'string') return { kept: list, dropped: [] };
  const kept = [];
  const dropped = [];
  for (const c of list) {
    if (c && c.action === 'pose' && c.tex && isEquationSideFragment(c.tex, studentMessage)) {
      dropped.push(c);
      const prev = kept[kept.length - 1];
      if (prev && prev.action === 'clear') dropped.push(kept.pop());
      continue;
    }
    kept.push(c);
  }
  return { kept, dropped };
}

// ---------------------------------------------------------------------------
// Phase 5 — turn-type backfill pose
//
// synthesizeBoardCommands derives a pose from pipeline ground truth, but
// only for parseable algebra / recognized geometry AND only when the prior
// cycle was closed. When the model self-declares turn_type=problem_intro-
// duction yet no pose survives (the text parses as neither algebra nor
// geometry, or the main synth skipped pose on a stale-but-open cycle), the
// board sits empty on the exact turn the model said a problem is on the
// table. The turn_type is the missing ground-truth signal; this turns it
// into a card.
// ---------------------------------------------------------------------------

/**
 * Relaxed problem-sentence extractor for the backfill fallback. Unlike
 * extractProblemSentence it does NOT require geometry vocab — by the time
 * we reach it the model has already declared a problem_introduction, so the
 * only job is to quote what the tutor put on the table. Verbatim quotation
 * is ground truth (it's literally the tutor's own words), so there is no
 * guessing about what the problem means.
 *
 * Prefers the question sentence (plus up to two setup sentences carrying
 * the parameters). With no explicit question, falls back to the first
 * sentence that carries a concrete number — problems almost always do, and
 * it skips greeting / transition prose.
 *
 * @returns {string|null}
 */
function extractPosableSentence(text) {
  if (!text || typeof text !== 'string') return null;
  const sample = text.slice(0, 800).trim();
  if (!sample) return null;

  const sentences = sample.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
  if (sentences.length === 0) return null;

  // Offer questions ("want to try one?") are tutor next-step prompts,
  // not problems — don't anchor a pose on them.
  const qIdx = sentences.findIndex(s => /\?\s*$/.test(s) && !OFFER_QUESTION.test(s));
  let chunk;
  if (qIdx !== -1) {
    // The setup sentences are the problem's givens. Praise is not ("Nice!",
    // "Great job!") — it was being quoted on the card as part of the problem.
    const setup = sentences.slice(Math.max(0, qIdx - 2), qIdx);
    while (setup.length && /!\s*$/.test(setup[0])) setup.shift();
    chunk = setup.concat(sentences[qIdx]).join(' ').trim();
  } else {
    const numIdx = sentences.findIndex(s => /\d/.test(s));
    if (numIdx === -1) return null;
    chunk = sentences[numIdx];
  }

  if (chunk.length < 8 || chunk.length > 320) return null;
  return chunk;
}

/**
 * Last-resort pose synthesis for the Phase 5 turn-type backfill. Called
 * only when turn_type=problem_introduction yet no pose card survived from
 * either the LLM or the main synthesizer.
 *
 * Resolution order, best tex first:
 *   1. detectPosedProblem(student) / detectPosedProblem(tutor) — exact
 *      algebra tex when either side carries a parseable equation. (The
 *      main synth may have skipped this purely because the prior cycle
 *      wasn't closed; here the model's turn_type overrides that.)
 *   2. detectGeometryProblem(tutor) — verbatim geometry question.
 *   3. extractPosableSentence(tutor) — verbatim tutor sentence, the
 *      universal fallback so the board never sits empty on a declared
 *      problem_introduction.
 *
 * @param {object} params
 * @param {string} params.tutorResponse  tutor's reply (post-tag-strip)
 * @param {string} params.studentMessage incoming student text
 * @returns {{action:'pose', tex:string}|null}
 */
function synthesizeFallbackPose({ tutorResponse, studentMessage } = {}) {
  let posed = assignmentAndAttempt(studentMessage)?.assignment || detectPosedProblem(studentMessage);
  if (!posed) posed = detectPosedProblem(tutorResponse);
  if (posed) return { action: 'pose', tex: posed.tex };

  const geo = detectGeometryProblem(tutorResponse);
  if (geo) return { action: 'pose', tex: geo.tex };

  const sentence = extractPosableSentence(tutorResponse);
  if (sentence) return { action: 'pose', tex: sentenceToTex(sentence) };

  return null;
}

// The tutor sometimes NARRATES a visual it never put on the board ("Here's a
// visual representation of the inscribed angle theorem!") — the board then
// silently contradicts the chat. `decide` classifies these as
// `continue_conversation`, so turn_type can't catch them; we detect the broken
// PROMISE in the tutor's own words instead.
const VISUAL_PROMISE_RE = /\b(?:here'?s|here is|take a look|i'?ve\s+(?:drawn|placed|put|added|created|made)|let me show|this\s+(?:diagram|picture|image|visual|graph|figure)|below is|above is|as you can see)\b/i;
const VISUAL_NOUN_RE = /\b(?:visual|picture|image|diagram|illustration|representation|graph|sketch|figure)\b/i;

function detectVisualPromise(text) {
  if (!text || typeof text !== 'string') return false;
  return VISUAL_PROMISE_RE.test(text) && VISUAL_NOUN_RE.test(text);
}

// Pull the concept the tutor said the visual is OF, e.g.
// "a visual representation of the inscribed angle theorem" -> "inscribed angle theorem".
function extractVisualConcept(text) {
  if (!text || typeof text !== 'string') return null;
  // Connectors are deliberately limited to OF-style ones. "for" is excluded —
  // "a picture for you" means a recipient, not a subject, and would extract
  // garbage ("you").
  const m = text.match(/\b(?:visual|picture|image|diagram|illustration|representation|graph|sketch|figure)\s+(?:of|showing|that shows|depicting|illustrating)\s+(?:the\s+|a\s+|an\s+)?([^.!?,;\n]{3,60})/i);
  if (!m || !m[1]) return null;
  let concept = m[1].trim().replace(/\s+/g, ' ').replace(/[`*_${}\\]/g, '').trim();
  // Drop trailing filler that isn't part of the concept name.
  concept = concept.replace(/\s+\b(?:here|now|below|above|too|as well|today|for you|to you)\b\s*$/i, '').trim();
  return concept.length >= 3 ? concept : null;
}

/**
 * Backfill an `image` card when the tutor PROMISED a visual but none was
 * emitted. Conservative: fires only on an explicit promise AND a derivable
 * concept (from the tutor's own sentence, else the active skill). Returns null
 * when no query can be formed — better an empty board than a garbage search.
 *
 * @param {object} params
 * @param {string} params.tutorResponse
 * @param {object} [params.activeSkill] - { name }
 * @returns {{action:'image', query:string, caption:string}|null}
 */
function synthesizeFallbackImage({ tutorResponse, activeSkill } = {}) {
  if (!detectVisualPromise(tutorResponse)) return null;
  let concept = extractVisualConcept(tutorResponse);
  if (!concept && activeSkill && activeSkill.name) concept = String(activeSkill.name).trim();
  if (!concept || concept.length < 3) return null;
  const query = VISUAL_NOUN_RE.test(concept) ? concept : `${concept} diagram`;
  return { action: 'image', query, caption: concept };
}

// The tiles analogue of the visual-promise backfill: the tutor narrates
// algebra tiles it never rendered ("Let me get those on your screen for you.
// Take a look now, one big square tile…") while the board still shows the
// previous topic's tool — the chat and the board contradict each other
// (production report, 2026-07-29). When the promise names tiles and the
// active problem is a tileable polynomial, emit the TILES tab command the
// model should have sent.
const TILES_NOUN_RE = /\b(?:algebra\s+)?tiles?\b/i;
const TILES_PROMISE_RE = new RegExp(
  VISUAL_PROMISE_RE.source + '|\\bon your screen\\b|\\blet me get\\b', 'i'
);

/**
 * @param {object} params
 * @param {string} params.tutorResponse
 * @param {string|null} [params.pinnedProblemTex] - active problem (pin or this turn's pose)
 * @returns {{tab:'tiles', expression:string}|null}
 */
function synthesizeTilesTab({ tutorResponse, pinnedProblemTex } = {}) {
  if (!tutorResponse || !TILES_NOUN_RE.test(tutorResponse)) return null;
  if (!TILES_PROMISE_RE.test(tutorResponse)) return null;

  // Tiles model an EXPRESSION; take the problem's LHS and require a simple
  // polynomial in x (digits, x, ^2, +/-). Anything else doesn't tile —
  // return null rather than render garbage.
  let expr = String(pinnedProblemTex || '')
    .replace(/\\[a-zA-Z]+/g, '')
    .replace(/[{}\s$]/g, '');
  expr = expr.split('=')[0];
  if (!expr || !/x/i.test(expr)) return null;
  if (!/^[-+]?(?:\d+|\d*x(?:\^2)?)(?:[-+](?:\d+|\d*x(?:\^2)?))*$/i.test(expr)) return null;
  return { tab: 'tiles', expression: expr };
}

// Loose tex identity for "is this pose a NEW problem?" — formatting drift
// (\left, braces, spacing) must not read as a different problem.
function normalizeTexLoose(t) {
  return normalizeMathUnicode(String(t || '')).toLowerCase().replace(/\\[a-zA-Z]+/g, '').replace(/[{}\s$]/g, '');
}

/**
 * Prepend a `clear` when this turn poses a genuinely NEW problem while an
 * older one is pinned. The board design says clear-on-new-problem is the
 * norm, but the model often omits it — leaving the previous problem's cards
 * (including interactive tools) stacked above the new work (production
 * report, 2026-07-29: an |x| transformation model stayed on the board into
 * an algebra-tiles factoring problem). dropRedundantPoses runs upstream, so
 * any surviving pose here is a real re-pose, not a redraw of the pin.
 *
 * @param {Array}  params.commands           final board commands for the turn
 * @param {string} [params.previousProblemTex] pin from BEFORE this turn
 * @returns {Array} commands, possibly with a leading {action:'clear'}
 */
function synthesizeAutoClear({ commands, previousProblemTex } = {}) {
  if (!Array.isArray(commands) || commands.length === 0 || !previousProblemTex) return commands || [];
  if (commands.some(c => c && c.action === 'clear')) return commands;
  const pose = commands.find(c => c && c.action === 'pose' && c.tex);
  if (!pose) return commands;
  const prev = normalizeTexLoose(previousProblemTex);
  const next = normalizeTexLoose(pose.tex);
  if (!prev || !next || prev === next) return commands;
  return [{ action: 'clear' }, ...commands];
}

// ---------------------------------------------------------------------------
// Worked-example step extraction (hybrid backfill)
//
// When the tutor DERIVES something (area of a circle via integration, deriving
// the quadratic formula), the steps live as display-math in the chat bubble and
// never reach the board. The structured path SHOULD emit `example` cards, but
// compliance is unreliable — so when a teaching turn carries a multi-step
// derivation and no example card survived, we mirror the tutor's own math spans
// onto the board deterministically. This is the worked-example analogue of
// synthesizeFallbackImage: ground truth is the tutor's literal LaTeX, so there
// is no guessing about the math.
// ---------------------------------------------------------------------------

// Capture the inner LaTeX of a display- or inline-math span. Fenced display
// forms ($$…$$, \[…\]) come first; \(…\) inline last. Bare single-$ is
// deliberately NOT matched — it false-positives on currency ("$5 and $10").
const MATH_SPAN_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)/g;

// A span is "math enough" to mirror only if it carries a relation or a
// recognizable operator/function. A stray variable in prose (\(x\)) is skipped,
// so inline references don't pollute the derivation.
const MATH_SIGNAL_RE = /[=<>]|\\(?:int|frac|sqrt|sum|lim|cdot|times|div|pi|theta|sin|cos|tan|log|ln|infty)\b|\d\s*[+\-*/^]\s*\d/;

/**
 * Extract a tutor derivation's steps as ordered, read-only `example` cards.
 * Conservative: returns [] unless at least two DISTINCT math steps are found —
 * a lone equation isn't a derivation worth mirroring, and emitting a half-board
 * is worse than emitting nothing (same bar as synthesizeFallbackImage).
 *
 * @param {object} params
 * @param {string} params.tutorResponse - the tutor's visible reply (LaTeX intact)
 * @returns {Array<{action:'example', tex:string}>}
 */
function synthesizeWorkedExampleSteps({ tutorResponse } = {}) {
  if (!tutorResponse || typeof tutorResponse !== 'string') return [];
  const steps = [];
  const seen = new Set();
  const re = new RegExp(MATH_SPAN_RE.source, MATH_SPAN_RE.flags);
  let m;
  while ((m = re.exec(tutorResponse)) !== null) {
    const raw = (m[1] || m[2] || m[3] || '').replace(/\s+/g, ' ').trim();
    if (!raw || raw.length > 240) continue;     // empty or runaway capture
    if (!MATH_SIGNAL_RE.test(raw)) continue;     // prose / lone symbol — skip
    const key = raw.replace(/\s+/g, '');
    if (seen.has(key)) continue;                 // drop exact repeats
    seen.add(key);
    steps.push({ action: 'example', tex: raw });
  }
  return steps.length >= 2 ? steps : [];
}

module.exports = {
  assignmentAndAttempt,
  synthesizeBoardCommands,
  mergeWithLlmCommands,
  dropRedundantPoses,
  dropScratchFragmentPoses,
  synthesizeFallbackPose,
  synthesizeFallbackImage,
  synthesizeTilesTab,
  synthesizeAutoClear,
  synthesizeWorkedExampleSteps,
  detectBoardReference,
  // Exposed for tests
  _detectVisualPromise: detectVisualPromise,
  _extractVisualConcept: extractVisualConcept,
  _detectAppliedOperation: detectAppliedOperation,
  _detectIntermediateEquation: detectIntermediateEquation,
  _detectIntermediateExpression: detectIntermediateExpression,
  _detectFinalSolution: detectFinalSolution,
  _detectBareFinalAnswer: detectBareFinalAnswer,
  _bareAnswerToTex: bareAnswerToTex,
  _detectSubstitutionCheck: detectSubstitutionCheck,
  _detectPosedProblem: detectPosedProblem,
  _looksLikeProblemStatement: looksLikeProblemStatement,
  _extractStatedProblemClause: extractStatedProblemClause,
  _detectStudentStatedProblem: detectStudentStatedProblem,
  _answerClosesPin: answerClosesPin,
  _detectGeometryProblem: detectGeometryProblem,
  _extractProblemSentence: extractProblemSentence,
  _extractPosableSentence: extractPosableSentence,
  _sentenceToTex: sentenceToTex,
  _tutorAffirms: tutorAffirms,
  _commandsOverlap: commandsOverlap,
};
