/**
 * Semester Exam Review: Algebra 2 — Semester 1, built from Mr. Nappier's 1st Semester Exam Practice
 * quiz (P1–P50): systems (P1–8), function algebra (P9–15), function graphs (P16–24), inverses
 * (P25–28), quadratics and their transformations (P29–40), and factoring (P41–50).
 *
 * Units 1–4 are their own banks on one shelf each (kit.adopt — the same templates the unit reviews
 * deal; Unit 1's matrix-and-calculator lesson is left out, the practice exam has none of it).
 * Factoring had no unit bank yet, so the exam's ten factoring types are written here: a trinomial
 * with a = 1 and with a ≠ 1, GCF first, difference of squares, sum and difference of cubes, GCF then
 * squares, grouping, quadratic form, and which polynomial is prime. So are two of its quadratic
 * stories: the largest fenced area (P40) and the kicked ball's vertex-form model (P39).
 *
 * Wrong choices are the exam's own: the signs flipped, the constants swapped, the cube of the
 * binomial, the right factors left unfinished when the directions say "completely".
 *
 * Two questions have PICTURES for choices (kit.curveGraph): which graph is the parent function (P18,
 * the exam's own picture question) and which graph is the transformed parabola (P31 turned around).
 *
 * Scored on the Test Prep clocks (engine.js `scoring: 'prep'`).
 */
const { adopt, weighted, int, pick, sample, makeBank, mc, gcd, curveGraph } = require('../prep/kit');

const BOOKS = {
  all: { name: 'Whole Exam', ch: 'Sem 1', blurb: 'Systems, function algebra, graphs and inverses, quadratics, factoring — the whole first semester, mixed.' },
  sys: { name: 'Systems', ch: 'Unit 1', blurb: 'Solve by graphing, substitution and elimination, no solution or infinitely many, 3×3 systems, the word problems.' },
  falg: { name: 'Function Algebra', ch: 'Unit 2', blurb: 'Evaluate, add and subtract functions, compositions as a value and as an expression, average rate of change.' },
  graphs: { name: 'Function Graphs', ch: 'Unit 3', blurb: 'Parent functions, even or odd, one-to-one, domain and range in interval notation, increasing and decreasing, extrema.' },
  inv: { name: 'Inverses', ch: 'Unit 3', blurb: 'Inverse of a linear and a nonlinear function, inverse values from a table, which inverse is a function.' },
  quads: { name: 'Quadratics', ch: 'Unit 4', blurb: 'Vertex and range, shifts, reflections and stretches, the turning point from standard form, the equation from a vertex and a point, max and min stories.' },
  factor: { name: 'Factoring', ch: 'P41–50', blurb: 'Trinomials, GCF first, difference of squares, sum and difference of cubes, grouping, quadratic form, prime.' },
};

const M = '−';
const num = (n) => (n < 0 ? `${M}${-n}` : String(n));
const sup = (e) => `<sup>${e}</sup>`;
const nz = (rand, lo, hi) => { let v = 0; while (v === 0) v = int(rand, lo, hi); return v; };
/** Coefficients, highest power first: P([1, 5, -24]) → x² + 5x − 24 */
function P(coefs, v = 'x') {
  const deg = coefs.length - 1; const parts = [];
  coefs.forEach((c, i) => {
    if (c === 0) return; const e = deg - i; const mag = Math.abs(c);
    const body = e === 0 ? String(mag) : `${mag === 1 ? '' : mag}${v}${e === 1 ? '' : sup(e)}`;
    parts.push(parts.length === 0 ? (c < 0 ? `${M}${body}` : body) : `${c < 0 ? ' − ' : ' + '}${body}`);
  });
  return parts.length ? parts.join('') : '0';
}
const bin = (a, b) => `(${P([a, b])})`;
const plain = (h) => h.replace(/<sup>(\d)<\/sup>/g, (m, d) => ({ 2: '²', 3: '³', 4: '⁴' }[d]));
const isSquare = (n) => n >= 0 && Number.isInteger(Math.sqrt(n));

const T = {
  ...adopt(require('./alg2Unit1'), 'u1', { l1: 'sys', l2: 'sys', l3: 'sys', l4: 'sys' }),
  ...adopt(require('./alg2Unit2'), 'u2', { l1: 'falg', l2: 'falg', l3: 'falg' }),
  ...adopt(require('./alg2Unit3'), 'u3', { l1: 'graphs', l5: 'graphs', l2: 'inv', l3: 'inv', l4: 'inv' }),
  ...adopt(require('./alg2Unit4'), 'u4', { l1: 'quads', l2: 'quads', l3: 'quads', l4: 'quads', l5: 'quads', l6: 'quads', l7: 'quads', l8: 'quads' }),
};

// ------------------------------------------------------------------ quadratics: the exam's stories
/** P40: fencing on three sides, A = x(F − 2x); the vertex is at x = F/4. */
T.maxArea = { book: 'quads', make(rand) {
  const F = pick(rand, [40, 48, 60, 72, 80, 100, 120]); const x = F / 4; const A = x * (F - 2 * x);
  return { ask: 'What is the largest possible area? (square feet)', prompt: `You have ${F} feet of fencing for a garden against a house, so only three sides need fence. The area is A = x(${F} − 2x), where x is the width.`, typed: A,
    tell: `A = 0 at x = 0 and x = ${F / 2}, so the vertex is halfway: x = ${x}. Then A = ${x}(${F} − ${2 * x}) = ${x} · ${F - 2 * x} = ${A}.` };
} };

/** P39: kicked from the ground, peaks at H = 16T² after T seconds. */
T.kickModel = { book: 'quads', make(rand) {
  const [Tm, H] = pick(rand, [[1, 16], [2, 64], [3, 144], [1.5, 36], [2.5, 100]]);
  const eq = (a, sign, k) => `h = ${num(a)}(t ${sign} ${Tm})${sup(2)} + ${k}`;
  return { ask: 'Which equation models its height h after t seconds?', prompt: `A football is kicked from the ground and reaches its maximum height of ${H} feet after ${Tm} second${Tm === 1 ? '' : 's'}.`,
    ...mc(rand, eq(-16, M, H), [eq(-16, '+', H), eq(16, M, H), eq(-32, M, H), eq(-16, M, Tm)]),
    tell: `the vertex is (${Tm}, ${H}): h = a(t − ${Tm})² + ${H}. It starts on the ground, so h(0) = 0: a(${Tm})² + ${H} = 0 → a = −16. It opens DOWN — a maximum.` };
} };

// ------------------------------------------------------------------ pictures for choices
/** P18: which graph shows the parent function — four curves on the same grid */
const PARENT_PICS = [
  { key: 'identity', eq: 'x', name: 'the line through the origin', f: (x) => x, dots: [[-1, -1], [0, 0], [1, 1]] },
  { key: 'square', eq: `x${sup(2)}`, name: 'the U-shaped parabola', f: (x) => x * x, dots: [[-1, 1], [0, 0], [1, 1]] },
  { key: 'cubic', eq: `x${sup(3)}`, name: 'the steep S-curve — flat at the origin, then climbing fast', f: (x) => x ** 3, dots: [[-1, -1], [0, 0], [1, 1]] },
  { key: 'sqrt', eq: '√x', name: 'the half-curve that STARTS at the origin and goes right', f: (x) => Math.sqrt(x), from: 0, dots: [[0, 0], [1, 1], [4, 2]] },
  { key: 'cbrt', eq: '∛x', name: 'the S-curve lying on its side — steep at the origin, then flattening', f: (x) => Math.cbrt(x), dots: [[-1, -1], [0, 0], [1, 1]] },
  { key: 'abs', eq: '|x|', name: 'the V', f: (x) => Math.abs(x), dots: [[-1, 1], [0, 0], [1, 1]] },
  { key: 'recip', eq: '1/x', name: 'the two-branch curve that never touches the axes', f: (x) => 1 / x, dots: [[-1, -1], [1, 1]] },
];
const parentPic = (p) => curveGraph(p.f, `the graph of ${p.key}: ${p.name}`, { dots: p.dots, from: p.from });

T.whichGraphParent = { book: 'graphs', make(rand) {
  const p = pick(rand, PARENT_PICS);
  // the look-alike is always on offer: x³ beside ∛x, x² beside |x|, √x beside ∛x
  const twin = { cubic: 'cbrt', cbrt: pick(rand, ['cubic', 'sqrt']), square: 'abs', abs: 'square', sqrt: 'cbrt', identity: 'cubic', recip: 'cubic' }[p.key];
  const rest = sample(rand, PARENT_PICS.filter((o) => o.key !== p.key && o.key !== twin), 2);
  return { ask: 'Which graph shows the parent function?', prompt: `y = ${p.eq} <span style="display:block;font-size:.55em;opacity:.7">(each grid square is 1 unit)</span>`,
    choices: [parentPic(p), parentPic(PARENT_PICS.find((o) => o.key === twin)), ...rest.map(parentPic)], answer: 0, say: p.name,
    tell: `check a point or two: ${p.dots.map(([x, y]) => `(${num(x)}, ${num(y)})`).join(', ')} are on y = ${plain(p.eq)}${p.key === 'cbrt' ? ', and so is (8, 2) — it grows slowly, where x³ shoots up' : p.key === 'cubic' ? ', and (2, 8) is already off the top — it shoots up, where ∛x flattens' : ''}.` };
} };

/** P31, turned around: which graph is g(x) = ±(x − h)² + k — the right one, h flipped, k flipped, upside down */
T.whichGraphParabola = { book: 'quads', make(rand) {
  const a = pick(rand, [1, -1]); const h = nz(rand, -3, 3); const k = nz(rand, -3, 3);
  const pic = (aa, hh, kk) => curveGraph((x) => aa * (x - hh) ** 2 + kk, `a parabola opening ${aa > 0 ? 'up' : 'down'} with vertex (${num(hh)}, ${num(kk)})`, { dots: [[hh, kk], [hh + 1, kk + aa], [hh - 1, kk + aa]], R: 6, u: 14 });
  return { ask: 'Which graph shows the function?', prompt: `g(x) = ${a < 0 ? M : ''}(x ${h < 0 ? '+' : M} ${Math.abs(h)})${sup(2)} ${k < 0 ? M : '+'} ${Math.abs(k)} <span style="display:block;font-size:.55em;opacity:.7">(each grid square is 1 unit)</span>`,
    choices: [pic(a, h, k), pic(a, -h, k), pic(a, h, -k), pic(-a, h, k)], answer: 0, say: `the parabola opening ${a > 0 ? 'UP' : 'DOWN'} with its vertex at (${num(h)}, ${num(k)})`,
    tell: `vertex form a(x − h)² + k: the vertex is (${num(h)}, ${num(k)}) — the sign inside flips (x ${h < 0 ? '+' : M} ${Math.abs(h)} is ${Math.abs(h)} ${h > 0 ? 'right' : 'left'}), the one outside does not (${Math.abs(k)} ${k > 0 ? 'up' : 'down'}). ${a < 0 ? 'The negative in front turns it upside down.' : 'Nothing in front, so it opens up.'}` };
} };

// ------------------------------------------------------------------ factoring (P41–50)
T.factorTrinomial = { book: 'factor', make(rand) {
  const r = nz(rand, -12, 12); const s = nz(rand, -12, 12); if (r === s || r + s === 0) return T.factorTrinomial.make(rand);
  return { ask: 'Factor completely', prompt: P([1, r + s, r * s]),
    ...mc(rand, `${bin(1, r)}${bin(1, s)}`, [`${bin(1, -r)}${bin(1, -s)}`, `${bin(1, r)}${bin(1, -s)}`, `${bin(1, -r)}${bin(1, s)}`, `${bin(1, r * s)}${bin(1, 1)}`]),
    tell: `two numbers that multiply to ${num(r * s)} and add to ${num(r + s)}: ${num(r)} and ${num(s)}.` };
} };

T.factorLeading = { book: 'factor', make(rand) {
  const p = pick(rand, [2, 3, 5]); const r = pick(rand, [1, 2, 3]); const q = nz(rand, -7, 7); const s = nz(rand, -7, 7); // (px + q)(rx + s)
  const B = p * s + q * r; if (gcd(p, Math.abs(q)) !== 1 || gcd(r, Math.abs(s)) !== 1 || B === 0 || q === s || q === -s) return T.factorLeading.make(rand);
  return { ask: 'Factor completely', prompt: P([p * r, B, q * s]),
    ...mc(rand, `${bin(p, q)}${bin(r, s)}`, [`${bin(p, s)}${bin(r, q)}`, `${bin(p, -q)}${bin(r, -s)}`, `${bin(p, -q)}${bin(r, s)}`, `${bin(p, q)}${bin(r, -s)}`]),
    tell: `check by multiplying: ${plain(P([p * r, 0, 0]))} ${p * s < 0 ? M : '+'} ${Math.abs(p * s)}x ${q * r < 0 ? M : '+'} ${Math.abs(q * r)}x ${q * s < 0 ? M : '+'} ${Math.abs(q * s)} = ${plain(P([p * r, B, q * s]))}. The outer and inner products must add to ${plain(P([B, 0]))}.` };
} };

T.gcfTrinomial = { book: 'factor', make(rand) {
  const g = pick(rand, [2, 3, 4, 5]); const r = nz(rand, -7, 7); const s = nz(rand, -7, 7); if (r === s || r + s === 0) return T.gcfTrinomial.make(rand);
  const inner = [1, r + s, r * s];
  return { ask: 'Factor completely', prompt: P(inner.map((c) => g * c)),
    ...mc(rand, `${g}${bin(1, r)}${bin(1, s)}`, [`${bin(1, r)}${bin(1, s)}`, `${bin(g, g * r)}${bin(1, s)}`, `${g}${bin(1, -r)}${bin(1, -s)}`, `${g}(${P(inner)})`]),
    tell: `pull out the GCF ${g} first: ${g}(${plain(P(inner))}), then factor the trinomial: ${g}${plain(bin(1, r))}${plain(bin(1, s))}. "Completely" means both.` };
} };

T.differenceOfSquares = { book: 'factor', make(rand) {
  const a = int(rand, 1, 7); const b = int(rand, 2, 12); if (gcd(a, b) !== 1) return T.differenceOfSquares.make(rand);
  return { ask: 'Factor completely', prompt: P([a * a, 0, -b * b]),
    ...mc(rand, `${bin(a, b)}${bin(a, -b)}`, [`${bin(a, -b)}${sup(2)}`, `${bin(a, b)}${sup(2)}`, `${bin(a * a, b)}${bin(1, -b)}`, `${bin(a, b * b)}${bin(a, -1)}`]),
    tell: `difference of squares: ${plain(P([a * a, 0, -b * b]))} = (${a === 1 ? '' : a}x)² − ${b}² = ${plain(bin(a, b))}${plain(bin(a, -b))}. The middle terms cancel.` };
} };

T.cubes = { book: 'factor', make(rand) {
  const a = pick(rand, [1, 1, 2, 3]); const b = int(rand, 1, 6); const plus = rand() < 0.5; if (gcd(a, b) !== 1) return T.cubes.make(rand);
  const s = plus ? 1 : -1; const tri = (mid, last) => `(${P([a * a, mid, last])})`;
  return { ask: 'Factor completely', prompt: P([a ** 3, 0, 0, s * b ** 3]),
    ...mc(rand, `${bin(a, s * b)}${tri(-s * a * b, b * b)}`, [`${bin(a, s * b)}${tri(s * a * b, b * b)}`, `${bin(a, s * b)}${sup(3)}`, `${bin(a, -s * b)}${tri(s * a * b, b * b)}`, `${bin(a, s * b)}${tri(-s * a * b, -b * b)}`]),
    tell: `${plus ? 'sum' : 'difference'} of cubes with a = ${a === 1 ? '' : a}x and b = ${b}: (a ${plus ? '+' : M} b)(a² ${plus ? M : '+'} ab + b²). The binomial keeps the sign, the middle term takes the opposite, the last is always +.` };
} };

T.gcfThenSquares = { book: 'factor', make(rand) {
  const g = pick(rand, [2, 3, 5, 7]); const k = int(rand, 2, 9);
  return { ask: 'Factor completely', prompt: P([g, 0, -g * k * k, 0]),
    ...mc(rand, `${g}x${bin(1, -k)}${bin(1, k)}`, [`${g}x${bin(1, -k)}${sup(2)}`, `${g}x(${P([1, 0, -k * k])})`, `${g}${bin(1, -k)}${bin(1, k)}`, `x(${P([g, 0, -g * k * k])})`]),
    tell: `GCF first: ${g}x(x² − ${k * k}). What is left is a difference of squares: ${g}x(x − ${k})(x + ${k}).` };
} };

T.grouping = { book: 'factor', make(rand) {
  const a = nz(rand, -7, 7); const k = int(rand, 2, 7); if (Math.abs(a) === k) return T.grouping.make(rand);
  return { ask: 'Factor completely', prompt: P([1, a, -k * k, -a * k * k]),
    ...mc(rand, `${bin(1, a)}${bin(1, -k)}${bin(1, k)}`, [`${bin(1, -a)}${bin(1, -k)}${bin(1, k)}`, `${bin(1, a)}${bin(1, -k)}${sup(2)}`, `${bin(1, a)}(${P([1, 0, -k * k])})`, `${bin(1, a)}(${P([1, 0, k * k])})`]),
    tell: `group in pairs: x²${plain(bin(1, a))} − ${k * k}${plain(bin(1, a))} = ${plain(bin(1, a))}(x² − ${k * k}), and x² − ${k * k} is a difference of squares: ${plain(bin(1, a))}(x − ${k})(x + ${k}).` };
} };

T.quadraticForm = { book: 'factor', make(rand) {
  const p = int(rand, 2, 5); const q = int(rand, 1, 9); if (q === p * p || isSquare(q)) return T.quadraticForm.make(rand);
  const x2 = (c) => `(${P([1, 0, c])})`;
  return { ask: 'Factor completely', prompt: P([1, 0, q - p * p, 0, -p * p * q]),
    ...mc(rand, `${bin(1, -p)}${bin(1, p)}${x2(q)}`, [`${x2(-p * p)}${x2(q)}`, `${x2(p * p)}${x2(-q)}`, `${bin(1, -p * p)}${bin(1, q)}`, `${bin(1, -p)}${sup(2)}${x2(q)}`]),
    tell: `treat x² as one thing: u² ${q - p * p < 0 ? M : '+'} ${Math.abs(q - p * p)}u − ${p * p * q} = (u − ${p * p})(u + ${q}) → (x² − ${p * p})(x² + ${q}). Then x² − ${p * p} still factors; x² + ${q} does not.` };
} };

T.whichIsPrime = { book: 'factor', make(rand) {
  const b = nz(rand, -7, 7); const c = int(rand, 2, 12); if (isSquare(b * b - 4 * c)) return T.whichIsPrime.make(rand);
  const r = nz(rand, -6, 6); const s = nz(rand, -6, 6); const k = int(rand, 2, 9); const g = pick(rand, [2, 3, 5]);
  if (r + s === 0) return T.whichIsPrime.make(rand);
  return { ask: 'Which polynomial is prime (cannot be factored using integers)?', prompt: 'Only one cannot be factored.',
    choices: [P([1, b, c]), P([1, 0, -k * k]), P([1, r + s, r * s]), P([g, 0, g * int(rand, 2, 7)])], answer: 0,
    tell: `${plain(P([1, b, c]))}: no two integers multiply to ${c} and add to ${num(b)}. The others factor — a difference of squares, a trinomial, and a GCF of ${g}.` };
} };

T.factoringMethod = { book: 'factor', make(rand) {
  const k = int(rand, 2, 9); const a = nz(rand, -6, 6); const g = pick(rand, [2, 3, 5]);
  const Q = [
    [P([1, 0, -k * k]), 'difference of squares'], [P([1, 0, 0, k ** 3 > 300 ? 125 : k ** 3]), 'sum of cubes'], [P([1, 0, 0, -(k ** 3 > 300 ? 125 : k ** 3)]), 'difference of cubes'],
    [P([1, a, -k * k, -a * k * k]), 'grouping'], [P([g, g * (k + 1), g * k]), 'GCF first, then a trinomial'],
  ];
  const [poly, ans] = pick(rand, Q);
  return { ask: 'Which method factors it?', prompt: poly, ...mc(rand, ans, Q.map((x) => x[1])),
    tell: { 'difference of squares': 'two terms, both perfect squares, with a minus between them.', 'sum of cubes': 'two terms, both perfect cubes, added.', 'difference of cubes': 'two terms, both perfect cubes, subtracted.', grouping: 'four terms: group them in pairs and pull a common binomial.', 'GCF first, then a trinomial': `every term shares a factor of ${g} — always look for the GCF first.` }[ans] };
} };

// the practice exam's questions per strand: P1–8, P9–15, P16–24, P25–28, P29–40, P41–50
module.exports = weighted(makeBank(BOOKS, T), { sys: 8, falg: 7, graphs: 9, inv: 4, quads: 12, factor: 10 });
