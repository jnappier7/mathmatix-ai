/**
 * A VALUE IS NOT A PROBLEM.
 *
 * Owner's phone, 2026-11-28 (fractions, board on): the card said PROBLEM
 * "5/6" for the problem 5/6 + 1/4, and a moment earlier the student's own
 * answer −1/2 had been pinned as the problem they were answering. Both came
 * from the same hole: anything that parsed as math could be posed, and a lone
 * number parses.
 *
 * The pin is also the grader's anchor — with the board OFF as well, since the
 * server pins silently either way. Graded against the "problem" 5/6, the
 * student's correct 13/12 came back wrong and the tutor told them the first
 * slip was in their conversion. So this is a grading rule as much as a
 * drawing one.
 *
 * The rule: a problem has something to DO. A lone number, fraction, mixed
 * number or variable is a problem only when the words beside it ask for
 * something to be done to that one value ("simplify 12/18", "write 3/4 as a
 * decimal"). Everything here is deterministic and answers null / false when
 * it cannot tell, so the worst case is a card that is not drawn.
 */

// ── exact arithmetic on what a card can print ──────────────────────────────
const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) { const t = a % b; a = b; b = t; } return a || 1; };
const frac = (n, d) => { if (!d) return null; if (d < 0) { n = -n; d = -d; } const g = gcd(n, d); return { n: n / g, d: d / g }; };

/** Plain text of a card's tex: \frac{a}{b} → (a)/(b), a mixed number → (w+a/b), × ÷ − → * / -. */
function plain(tex) {
  let t = String(tex == null ? '' : tex)
    .replace(/\\\(|\\\)|\\\[|\\\]|\$/g, ' ')
    .replace(/\\left|\\right|\\,|\;|\\!|\\ /g, '')
    .replace(/\\[dt]frac/g, '\\frac')
    .replace(/[−–—]/g, '-').replace(/\\times|\\cdot|×|·/g, '*').replace(/\\div|÷/g, '/');
  // mixed number first: 3\frac{1}{2} and "3 1/2"
  t = t.replace(/(\d+)\s*\\frac\s*\{\s*(\d+)\s*\}\s*\{\s*(\d+)\s*\}/g, '($1+$2/$3)')
    .replace(/(^|[^\d/.])(\d+)\s+(\d+)\s*\/\s*(\d+)(?![\d/])/g, '$1($2+$3/$4)');
  for (let i = 0; i < 4 && /\\frac/.test(t); i++) t = t.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '(($1)/($2))');
  return t.replace(/[{}]/g, m => (m === '{' ? '(' : ')')).replace(/\s+/g, ' ').trim();
}

/** The exact value of a purely numeric card ("\frac{5}{6} + \frac{1}{4}" → 13/12), or null. */
function valueOf(tex) {
  const src = plain(tex).replace(/\s+/g, '');
  if (!src || /[^0-9.+\-*/()]/.test(src)) return null;      // a letter, an "=", a command we do not know
  let i = 0;
  const peek = () => src[i];
  function number() {
    const m = src.slice(i).match(/^\d+(?:\.\d+)?|^\.\d+/);
    if (!m) return null;
    i += m[0].length;
    const dec = (m[0].split('.')[1] || '').length;
    return frac(Math.round(Number(m[0]) * 10 ** dec), 10 ** dec);
  }
  function factor() {
    if (peek() === '-') { i++; const f = factor(); return f && frac(-f.n, f.d); }
    if (peek() === '+') { i++; return factor(); }
    if (peek() === '(') {
      i++; const v = expr();
      if (!v || peek() !== ')') return null;
      i++; return v;
    }
    return number();
  }
  function term() {
    let v = factor();
    while (v && (peek() === '*' || peek() === '/' || peek() === '(')) {
      const op = peek() === '(' ? '*' : src[i++];
      const r = factor();
      if (!r) return null;
      v = op === '*' ? frac(v.n * r.n, v.d * r.d) : (r.n ? frac(v.n * r.d, v.d * r.n) : null);
    }
    return v;
  }
  function expr() {
    let v = term();
    while (v && (peek() === '+' || peek() === '-')) {
      const op = src[i++];
      const r = term();
      if (!r) return null;
      v = frac(op === '+' ? v.n * r.d + r.n * v.d : v.n * r.d - r.n * v.d, v.d * r.d);
    }
    return v;
  }
  const v = expr();
  if (!v || i !== src.length) return null;
  return Number.isSafeInteger(v.n) && Number.isSafeInteger(v.d) ? v : null;
}

/**
 * Is this card ONE value and nothing to do — "5/6", "-\frac{1}{2}", "3 1/2",
 * "0.75", "x"? An operation between two things ("5/6 + 1/4"), a relation, a
 * root, a power or any word makes it more than a value.
 */
function isBareValue(tex) {
  const raw = String(tex == null ? '' : tex);
  if (/\\text|\\sqrt|\\[a-zA-Z]+(?<!\\frac|\\dfrac|\\tfrac|\\left|\\right)\b/.test(raw.replace(/\\[dt]?frac|\\left|\\right/g, ''))) return false;
  const t = plain(raw).replace(/\s+/g, '');
  if (!t) return false;
  if (/^[-+]?[a-zA-Z]$/.test(t)) return true;               // a lone variable
  if (/[a-zA-Z=<>^%]/.test(t)) return false;
  // strip one leading sign and the grouping a fraction brings; what is left
  // may hold a "/" (the fraction bar) and the "+" inside a mixed number only
  const body = t.replace(/^[-+]/, '');
  if (/^\(?\d+(?:\.\d+)?\)?$/.test(body)) return true;                         // 7, 0.75
  if (/^\(*\d+\)*\/\(*\d+\)*$/.test(body)) return true;                        // 5/6, ((5)/(6))
  if (/^\(\d+\+\(*\d+\)*\/\(*\d+\)*\)$/.test(body)) return true;               // (3+1/2) — a mixed number
  return false;
}

// Words that ask for something to be done to ONE value.
const SINGLE_VALUE_TASK = /\b(simplif\w*|reduc\w*|convert\w*|round\w*|estimat\w*|(?:re)?writ\w*|express\w*|chang\w*|turn\w*|lowest terms|simplest form|as an? (?:decimal|percent\w*|fraction|mixed number|improper fraction|ratio)|square root|cube root|prime factor\w*|factor\w*|absolute value|opposite of|reciprocal|classif\w*|place value|plot|graph|locate|order|compare)\b/i;

/** May this tex be posed as a problem, given the words it came with? */
function isPosable(tex, text) {
  if (!tex) return false;
  if (!isBareValue(tex)) return true;
  return SINGLE_VALUE_TASK.test(String(text || ''));
}

/** The value a card states as an answer: "13/12", "= \frac{13}{12}", "x = 6" is NOT one (that is an equation's answer). */
function statedValue(tex) {
  const t = String(tex == null ? '' : tex).trim().replace(/^=\s*/, '');
  return isBareValue(t) ? valueOf(t) : null;
}

/**
 * Does `answerTex` answer the ARITHMETIC problem `problemTex`?
 * true / false when both are numbers we can evaluate exactly and the problem
 * really is something to compute; null when this file has no opinion (a
 * variable, an equation, anything it cannot read) — callers must treat null
 * as "leave it as it was".
 */
function answersArithmetic(answerTex, problemTex) {
  if (!problemTex || isBareValue(problemTex)) return null;
  const want = valueOf(problemTex);
  if (!want) return null;
  const got = statedValue(answerTex);
  if (!got) return null;
  return got.n === want.n && got.d === want.d;
}

module.exports = { valueOf, isBareValue, isPosable, statedValue, answersArithmetic, SINGLE_VALUE_TASK };
