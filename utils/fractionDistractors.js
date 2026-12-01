/**
 * FRACTION DISTRACTORS — wrong answers a student could actually arrive at.
 *
 * Owner-hit (2026-12-01, in a game): "the correct answer was the only answer
 * that was not a whole number." The live bank held ~800 such items, ~600 of
 * them in the four fraction-arithmetic skills:
 *
 *     Multiply: 5/3 × 4/5      5 ; 6 ; 3 ; 4/3
 *
 * scripts/convertToMC.js ran `parseFloat('4/3')` → 4, took the key for the
 * integer 4, and wrote neighbours of 4 as the wrong answers. The one fraction
 * on the card is the answer; no arithmetic required.
 *
 * Two tiers, both pure:
 *   - `arithmeticDistractors`: the prompt is `a/b ∘ c/d`, so the wrong answers
 *     are the classic procedural errors for THAT operation (add tops and
 *     bottoms, multiply without flipping, …).
 *   - `keyDistractors`: only the key is known (a slope, a shaded part), so the
 *     wrong answers are the key's near relatives (reciprocal, complement, …).
 *
 * Every option comes back in lowest terms and no two share a value.
 *
 * The same pass also puts the item's own fractions in lowest terms
 * (`reduceOperands`) — "Subtract: 2/8 - 1/5" is asked as 1/4 − 1/5.
 */

'use strict';

const gcd = (a, b) => (b ? gcd(b, a % b) : Math.abs(a));

/** n/d in lowest terms with the sign on the numerator, or null. */
function frac(n, d) {
  if (!Number.isFinite(n) || !Number.isFinite(d) || !Number.isInteger(n) || !Number.isInteger(d) || d === 0) return null;
  const g = gcd(n, d) || 1;
  const s = d < 0 ? -1 : 1;
  return { n: (s * n) / g, d: (s * d) / g };
}
const text = f => (f.d === 1 ? String(f.n) : `${f.n}/${f.d}`);
const same = (x, y) => x.n * y.d === y.n * x.d;
const isWhole = f => f.d === 1;

/** "3/4", "-3/4", "2", "1 1/3" → a fraction; anything else → null. */
function parseValue(value) {
  const t = String(value == null ? '' : value).trim().replace(/−/g, '-');
  let m = /^(-?\d+)\s*\/\s*(\d+)$/.exec(t);
  if (m) return frac(+m[1], +m[2]);
  m = /^(-?\d+)$/.exec(t);
  if (m) return frac(+m[1], 1);
  m = /^(-?)(\d+) (\d+)\/(\d+)$/.exec(t);
  if (m && +m[4] !== 0) return frac((m[1] ? -1 : 1) * (+m[2] * +m[4] + +m[3]), +m[4]);
  return null;
}

const OPS = { '+': 'add', '-': 'subtract', '−': 'subtract', '×': 'multiply', '÷': 'divide' };
const SYMBOL = { add: '+', subtract: '-', multiply: '×', divide: '÷' };
const ARITHMETIC = /^(?:(Add|Subtract|Multiply|Divide): )?(\d+)\/(\d+) ([+\-−×÷]) (\d+)\/(\d+)( = \?)?$/;

/**
 * A bare fraction-arithmetic prompt — "Subtract: 4/7 - 1/4" or "4/7 - 1/4 = ?"
 * — as its parts. Null for anything else (a word problem is not rewritten).
 */
function parseArithmetic(prompt) {
  const m = ARITHMETIC.exec(String(prompt == null ? '' : prompt).trim());
  if (!m) return null;
  const [a, b, c, d] = [+m[2], +m[3], +m[5], +m[6]];
  if (!b || !d) return null;
  return { verb: m[1] || '', op: OPS[m[4]], a, b, c, d, tail: m[7] || '' };
}

function formatArithmetic(p) {
  return `${p.verb ? `${p.verb}: ` : ''}${p.a}/${p.b} ${SYMBOL[p.op]} ${p.c}/${p.d}${p.tail}`;
}

/** The exact value of a parsed prompt, in lowest terms (null: division by zero). */
function evaluate(p) {
  if (p.op === 'add') return frac(p.a * p.d + p.c * p.b, p.b * p.d);
  if (p.op === 'subtract') return frac(p.a * p.d - p.c * p.b, p.b * p.d);
  if (p.op === 'multiply') return frac(p.a * p.c, p.b * p.d);
  return frac(p.a * p.d, p.b * p.c);
}

/**
 * What to do with a prompt's operands.
 *
 *   { action: 'keep' }                 already in lowest terms, or deliberately not:
 *                                      a like-denominator sum (3/8 − 2/8) is a
 *                                      like-denominator item BECAUSE of the 2/8 —
 *                                      reduce it and it becomes a different skill.
 *   { action: 'rewrite', prompt }      same value, operands in lowest terms.
 *   { action: 'retire', reason }       an operand is a whole number in disguise
 *                                      (2/2, 6/3): not a fraction problem at all
 *                                      once reduced, so it is not rewritten.
 */
function reduceOperands(prompt) {
  const p = parseArithmetic(prompt);
  if (!p) return { action: 'keep' };
  const g1 = gcd(p.a, p.b);
  const g2 = gcd(p.c, p.d);
  if (p.b / g1 === 1 || p.d / g2 === 1) return { action: 'retire', reason: 'operand-is-whole-number' };
  if (g1 === 1 && g2 === 1) return { action: 'keep' };
  if ((p.op === 'add' || p.op === 'subtract') && p.b === p.d) return { action: 'keep' };
  return { action: 'rewrite', prompt: formatArithmetic({ ...p, a: p.a / g1, b: p.b / g1, c: p.c / g2, d: p.d / g2 }) };
}

/** Candidate wrong answers for a/b ∘ c/d, most diagnostic first. */
function arithmeticCandidates(p) {
  const { a, b, c, d } = p;
  const lcd = (b * d) / gcd(b, d);
  const sum = a * d + c * b;
  const diff = a * d - c * b;
  if (p.op === 'add') {
    return [
      frac(a + c, b + d),       // added tops and added bottoms
      frac(a + c, lcd),         // found the common denominator, never scaled the tops
      frac(a + c, b * d),       // added tops, multiplied bottoms
      frac(a * c, b * d),       // multiplied instead
      frac(sum, b + d),         // cross-multiplied, then added the bottoms
      frac(a + c, Math.max(b, d)),
      frac(diff, b * d),        // subtracted instead
    ];
  }
  if (p.op === 'subtract') {
    return [
      b !== d ? frac(a - c, b - d) : null,   // subtracted tops and bottoms
      frac(a - c, lcd),
      frac(a - c, b * d),
      frac(sum, b * d),         // added instead
      frac(a - c, Math.max(b, d)),
      frac(Math.abs(a - c), b + d),
      frac(a * c, b * d),
    ];
  }
  if (p.op === 'multiply') {
    return [
      frac(a * d, b * c),       // cross-multiplied (that is division)
      frac(sum, b * d),         // added instead
      frac(a * c, lcd),         // multiplied tops, used a common denominator
      frac(a + c, b + d),
      frac(a * c, b + d),
      frac(b * d, a * c),       // upside down
      frac(a + c, b * d),
    ];
  }
  return [
    frac(a * c, b * d),         // never flipped: multiplied straight across
    frac(b * c, a * d),         // flipped the wrong fraction
    frac(sum, b * d),
    frac(a + d, b + c),
    frac(diff, b * d),
    frac(a * d, b + c),
    frac(a + c, b + d),
  ];
}

/** Near relatives of a key, for when the key is all we know. */
function keyCandidates(k, { signed = false } = {}) {
  const n = Math.abs(k.n);
  const s = k.n < 0 ? -1 : 1;
  const proper = n < k.d;
  // Where sign is the point (a slope), the same number with the other sign
  // and the reciprocal with either sign are THE errors, so they lead.
  const signs = signed || s < 0 ? [frac(-k.n, k.d), frac(s * k.d, n), frac(-s * k.d, n)] : [];
  return [
    ...signs,
    frac(s * k.d, n),                         // reciprocal
    proper ? frac(s * (k.d - n), k.d) : null, // the other part of the whole
    proper && k.d - n > 0 ? frac(s * n, k.d - n) : null, // part : other part
    frac(s * (n + 1), k.d),
    frac(s * n, k.d + 1),
    n > 1 ? frac(s * (n - 1), k.d) : null,
    k.d > 2 ? frac(s * n, k.d - 1) : null,
    frac(s * (n + 1), k.d + 1),
    frac(s * n, k.d + 2),
    frac(s * (n + 2), k.d + 1),
    frac(s * (2 * n + 1), 2 * k.d),
  ];
}

/**
 * Three wrong answers from a candidate list: positive when the key is,
 * distinct in VALUE from the key and from each other. Whole numbers are a last
 * resort when the key is a fraction — one stray "2" among fractions is fine,
 * three is the bug.
 */
function pick(key, candidates, { signed = false, proper = false } = {}) {
  const usable = [];
  for (const c of candidates) {
    if (!c || same(c, key) || usable.some(u => same(u, c))) continue;
    if (c.n === 0 || (!signed && key.n > 0 && c.n < 0)) continue;
    // A part of a whole, or a probability, is never more than the whole.
    if (proper && Math.abs(c.n) >= c.d) continue;
    usable.push(c);
  }
  if (!isWhole(key)) return usable.filter(c => !isWhole(c)).concat(usable.filter(isWhole)).slice(0, 3);
  // A whole-number key (2/3 + 1/3 = 1) must not be the only whole number on
  // the card either — the same give-away, mirrored. One wrong answer is a
  // whole number: a real error if one is among the candidates, else a neighbour.
  const neighbours = [frac(key.n + 1, 1), key.n > 1 ? frac(key.n - 1, 1) : null, frac(key.n + 2, 1)]
    .filter(c => c && !same(c, key));
  const whole = usable.find(isWhole) || neighbours[0];
  const rest = usable.filter(c => !isWhole(c)).slice(0, 2);
  const out = [...rest, whole];
  for (const c of [...usable, ...neighbours]) {
    if (out.length >= 3) break;
    if (!out.some(o => same(o, c))) out.push(c);
  }
  return out.slice(0, 3);
}

/** Three distractors (strings, lowest terms) for a parsed prompt, or null. */
function arithmeticDistractors(parsed) {
  const key = evaluate(parsed);
  if (!key) return null;
  const picked = pick(key, [...arithmeticCandidates(parsed), ...keyCandidates(key)]);
  return picked.length === 3 ? picked.map(text) : null;
}

/**
 * Three distractors (strings, lowest terms) from a key alone, or null.
 * signed: the sign is part of the answer (a slope), so sign errors are offered.
 */
function keyDistractors(keyValue, { signed = false, proper = false } = {}) {
  const key = parseValue(keyValue);
  if (!key || isWhole(key)) return null;
  // A key written as counted ("6/8": six of eight parts) is not in lowest
  // terms, and neither is what a student would write beside it. Reducing the
  // wrong answers would leave the key the only unreduced choice — the same
  // give-away in a new place — so they are built from the key as written.
  const raw = /^(-?\d+)\s*\/\s*(\d+)$/.exec(String(keyValue).trim().replace(/−/g, '-'));
  const literal = raw && gcd(+raw[1], +raw[2]) > 1 ? { n: +raw[1], d: +raw[2] } : null;
  if (literal) {
    const { n, d } = literal;
    const cands = [[d - n, d], [n + 1, d], [n - 1, d], [n, d + 2], [n, d - n], [n + 2, d], [d, n]]
      .filter(([x, y]) => x > 0 && y > 0 && x !== y && (!proper || x < y))
      .map(([x, y]) => ({ n: x, d: y }));
    const out = [];
    for (const c of cands) {
      if (same(c, key) || out.some(o => same(o, c))) continue;
      out.push(c);
      if (out.length === 3) return out.map(c2 => `${c2.n}/${c2.d}`);
    }
    return null;
  }
  const picked = pick(key, keyCandidates(key, { signed }), { signed, proper });
  return picked.length === 3 ? picked.map(text) : null;
}

/** 7/4 → "1 3/4"; null for a proper fraction or a whole number. */
function mixedNumber(value) {
  const f = parseValue(value);
  if (!f || f.d === 1 || Math.abs(f.n) < f.d) return null;
  const w = Math.trunc(Math.abs(f.n) / f.d);
  return `${f.n < 0 ? '-' : ''}${w} ${Math.abs(f.n) % f.d}/${f.d}`;
}

module.exports = {
  parseValue, parseArithmetic, formatArithmetic, evaluate, reduceOperands,
  arithmeticDistractors, keyDistractors, mixedNumber, fractionText: text, sameValue: same,
};
