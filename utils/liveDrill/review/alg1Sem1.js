/**
 * Semester Exam Review: Algebra 1 — Semester 1 (Modules 1–6), built from Mr. Nappier's "Semester 1
 * Review by Module" packet and the Semester Exam Practice quiz (its figures: the perimeter triangle,
 * the single and compound number lines, the slope and shaded-half-plane graphs).
 *
 * The bank is the six module banks on one shelf each (kit.adopt — the same templates the Module 1–6
 * reviews and the Module 3 Test Prep deal, minus their ACT-style cumulative pages and Module 4's
 * arithmetic sequences, which the exam packet does not carry), plus the packet's own question types
 * that no module bank had: the identity's k, the perimeter triangle, the sign-up fee, how many
 * solutions an absolute-value equation has, the domain from a range, cost per unit from two plans,
 * when the candle burns out, the point and slope hiding in point-slope form, same slope across
 * forms, a model from a table, predicting from a line of fit, the fewest cones for a profit, the
 * compound inequality from its graph, and the absolute-value inequality with no solution.
 *
 * Scored on the Test Prep clocks (engine.js `scoring: 'prep'`): an exam question is not a
 * six-second move.
 */
const { adopt, weighted, int, pick, makeBank, mc, esc, frac } = require('../prep/kit');
const { table: xyTable } = require('./alg2Kit');

const BOOKS = {
  all: { name: 'Whole Exam', ch: 'Sem 1', blurb: 'Expressions, equations, functions, slope and graphs, writing lines, inequalities — the whole first semester, mixed.' },
  m1: { name: 'Expressions', ch: 'Mod 1', blurb: 'Order of operations, evaluating (absolute value too), words to expressions, distributing and combining like terms.' },
  m2: { name: 'Equations', ch: 'Mod 2', blurb: 'One-step to multi-step, both sides, no solution and identities, absolute value, proportions, literal equations, the stories and the perimeter triangle.' },
  m3: { name: 'Functions', ch: 'Mod 3', blurb: 'Function notation, is it a function, domain and range, increasing and decreasing, linear or nonlinear.' },
  m4: { name: 'Slope & Graphs', ch: 'Mod 4', blurb: 'Slope, rate of change from a table or a story, intercepts, horizontal and vertical lines, slope and y-intercept in context.' },
  m5: { name: 'Writing Lines', ch: 'Mod 5', blurb: 'Slope-intercept, point-slope and standard form, parallel and perpendicular, linear models and predictions.' },
  m6: { name: 'Inequalities', ch: 'Mod 6', blurb: 'Write, solve and graph — the flip, compound, absolute value, and the shaded half-plane.' },
};

const M = '−';
const num = (n) => (n < 0 ? `${M}${-n}` : String(n));
const nz = (rand, lo, hi) => { let v = 0; while (v === 0) v = int(rand, lo, hi); return v; };
const term = (a, v) => (a === 1 ? v : a === -1 ? `${M}${v}` : `${num(a)}${v}`);
const lin = (a, b, v = 'x') => (b === 0 ? term(a, v) : `${term(a, v)} ${b < 0 ? M : '+'} ${Math.abs(b)}`);
const money = (n) => (Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`);
const LT = esc('<'); const GT = esc('>');

const T = {
  ...adopt(require('./alg1Ch1'), 'm1', { all: 'm1', numeric: 'm1', algebraic: 'm1', properties: 'm1', distribute: 'm1', absval: 'm1' }),
  ...adopt(require('./alg1Ch2'), 'm2', { all: 'm2', solve: 'm2', special: 'm2', stories: 'm2', absval: 'm2', proportion: 'm2' }),
  ...adopt(require('../prep/alg1Module3'), 'm3', { rel: 'm3', fn: 'm3', lin: 'm3', graph: 'm3' }),
  ...adopt(require('./alg1Ch4'), 'm4', { all: 'm4', graph: 'm4', slope: 'm4', sif: 'm4' }),
  ...adopt(require('./alg1Ch5'), 'm5', { sif: 'm5', forms: 'm5', parperp: 'm5', fit: 'm5' }),
  ...adopt(require('./alg1Ch6'), 'm6', { all: 'm6', graph: 'm6', solve: 'm6', compound: 'm6', absval: 'm6', twoVar: 'm6' }),
};

// ------------------------------------------------------------------ Module 2: the packet's own
T.identityK = { book: 'm2', make(rand) {
  const a = int(rand, 2, 6); const b = nz(rand, -6, 6);
  return { ask: 'What value of k makes the equation an identity?', prompt: `${a}(x ${b < 0 ? M : '+'} ${Math.abs(b)}) = ${a}x + k`, typed: a * b, ...(a * b < 0 ? { neg: true } : {}),
    tell: `an identity is true for every x, so both sides must match exactly: distribute to get ${lin(a, a * b)}, so k = ${num(a * b)}.` };
} };

T.trianglePerimeter = { book: 'm2', make(rand) {
  const x = int(rand, 3, 9); const a = int(rand, 1, 3); const c = int(rand, 1, 3); const b = int(rand, 1, 9); const d = nz(rand, -2, 6); const f = int(rand, 1, 9);
  const len = [a * x + b, c * x + d, x + f]; const P = len[0] + len[1] + len[2];
  if (len.some((v) => v <= 0 || 2 * v >= P)) return T.trianglePerimeter.make(rand); // a real triangle: each side shorter than the other two together
  const s = [lin(a, b), lin(c, d), lin(1, f)];
  return { ask: 'Find x', prompt: `The sides of a triangle are ${s[0]}, ${s[1]} and ${s[2]}. Its perimeter is ${P} cm.`, typed: x,
    tell: `add the sides: ${lin(a + c + 1, b + d + f)} = ${P} → ${a + c + 1}x = ${P - (b + d + f)} → x = ${x}.` };
} };

T.signUpFee = { book: 'm2', make(rand) {
  const fee = pick(rand, [15, 20, 25, 40, 50]); const rate = pick(rand, [12, 18, 25, 30, 35]); const m = int(rand, 3, 11);
  const [who, per] = pick(rand, [['A gym', 'a month'], ['A music school', 'a lesson'], ['A climbing wall', 'a visit']]);
  return { ask: `How many ${per.slice(2)}s?`, prompt: `${who} charges a $${fee} sign-up fee plus $${rate} ${per}. The total is $${fee + rate * m}.`, typed: m,
    tell: `${fee} + ${rate}m = ${fee + rate * m} → ${rate}m = ${rate * m} → m = ${m}. Take the fee off first, then divide.` };
} };

T.absHowMany = { book: 'm2', make(rand) {
  const a = nz(rand, -9, 9); const kind = pick(rand, ['two', 'one', 'none']); const c = kind === 'two' ? int(rand, 1, 12) : kind === 'one' ? 0 : -int(rand, 1, 9);
  const ans = { two: 'two solutions', one: 'one solution', none: 'no solution' }[kind];
  return { ask: 'How many solutions?', prompt: `|x ${a < 0 ? M : '+'} ${Math.abs(a)}| = ${num(c)}`, ...mc(rand, ans, ['two solutions', 'one solution', 'no solution', 'all real numbers']),
    tell: kind === 'none' ? 'an absolute value is a distance — it is never negative, so nothing works.' : kind === 'one' ? `only 0 is 0 away from 0: x = ${num(-a)}, once.` : `two numbers are ${c} away from 0: x ${a < 0 ? M : '+'} ${Math.abs(a)} = ${c} or ${M}${c}.` };
} };

// ------------------------------------------------------------------ Module 3
T.domainFromRange = { book: 'm3', make(rand) {
  const a = pick(rand, [2, 3, 4, -2, -3]); const b = nz(rand, -6, 6); const xs = [...new Set([int(rand, -3, 0), int(rand, 1, 3), int(rand, 4, 6)])];
  const ys = xs.map((x) => a * x + b); const set = (v) => `{${v.map(num).join(', ')}}`;
  return { ask: 'Find the domain', prompt: `The range of y = ${lin(a, b)} is ${set(ys)}.`,
    ...mc(rand, set(xs), [set(ys), set(ys.map((y) => a * y + b)), set(xs.map((x) => -x)), set(xs.map((x) => x + 1))]),
    tell: `the range is the y-values, so solve for each x: ${ys.map((y, i) => `${lin(a, b)} = ${num(y)} → x = ${num(xs[i])}`).join('; ')}.` };
} };

// ------------------------------------------------------------------ Module 4
T.costPerUnit = { book: 'm4', make(rand) {
  const r = int(rand, 3, 9); const x1 = int(rand, 1, 3); const x2 = x1 + int(rand, 2, 4); const b = pick(rand, [15, 20, 25, 30]);
  const [what, unit] = pick(rand, [['A phone plan', 'GB'], ['A print shop job', 'poster'], ['A taxi ride', 'mile']]);
  return { ask: `What is the cost per ${unit}? (dollars)`, prompt: `${what} costs $${b + r * x1} for ${x1} ${unit}${x1 > 1 ? 's' : ''} and $${b + r * x2} for ${x2} ${unit}s.`, typed: r,
    tell: `rate of change = change in cost ÷ change in ${unit}s = (${b + r * x2} − ${b + r * x1}) ÷ (${x2} − ${x1}) = ${r * (x2 - x1)} ÷ ${x2 - x1} = $${r} per ${unit}.` };
} };

T.burnOut = { book: 'm4', make(rand) {
  const [r, hrs] = pick(rand, [[0.5, int(rand, 12, 40)], [0.8, 5 * int(rand, 2, 8)], [1.5, 2 * int(rand, 3, 9)], [2, int(rand, 4, 12)], [4, int(rand, 3, 9)]]); const H = r * hrs;
  return { ask: 'How many hours until the candle burns out?', prompt: `A candle's height is h = ${M}${r}t + ${H} cm after t hours.`, typed: hrs,
    tell: `burned out means h = 0: 0 = ${M}${r}t + ${H} → ${r}t = ${H} → t = ${hrs}. (${M}${r} is the cm lost each hour; ${H} is the starting height.)` };
} };

// ------------------------------------------------------------------ Module 5
T.pointAndSlope = { book: 'm5', make(rand) {
  const h = nz(rand, -9, 9); const k = nz(rand, -9, 9); const m = nz(rand, -5, 5); if (Math.abs(m) === 1 || h === k || h === -k) return T.pointAndSlope.make(rand);
  const say = (x, y, s) => `(${num(x)}, ${num(y)}), slope ${num(s)}`;
  return { ask: 'Name a point on the line and its slope', prompt: `y ${k < 0 ? '+' : M} ${Math.abs(k)} = ${num(m)}(x ${h < 0 ? '+' : M} ${Math.abs(h)})`,
    ...mc(rand, say(h, k, m), [say(-h, -k, m), say(k, h, m), say(h, -k, m), say(-h, k, m)]),
    tell: `point-slope form is y − y₁ = m(x − x₁): both signs flip, so the point is (${num(h)}, ${num(k)}) and the slope is ${num(m)}.` };
} };

T.sameSlope = { book: 'm5', make(rand) {
  const m = nz(rand, -5, 5); if (Math.abs(m) === 1) return T.sameSlope.make(rand); const b = nz(rand, -8, 8); const k = pick(rand, [2, 3, 4]);
  const std = (A, B, C) => `${lin(A, 0)} ${B < 0 ? M : '+'} ${Math.abs(B) === 1 ? '' : Math.abs(B)}y = ${num(C)}`;
  // slope of Ax + By = C is −A/B
  return { ask: 'Which line has the same slope?', prompt: `y = ${lin(m, b)}`,
    ...mc(rand, std(k * m, -k, nz(rand, -9, 9)), [std(1, m, nz(rand, -9, 9)), std(k * m, k, nz(rand, -9, 9)), std(k, -k * m, nz(rand, -9, 9))]),
    tell: `solve each for y, or use slope = ${M}A/B for Ax + By = C: ${M}(${num(k * m)})/(${num(-k)}) = ${num(m)}, the same slope.` };
} };

T.tableModel = { book: 'm5', make(rand) {
  const r = pick(rand, [1.5, 2, 2.5, 3, 4]); const b = int(rand, 5, 15); const xs = [2, 4, 6]; const [what, y] = pick(rand, [['movies', 'cost ($)'], ['rides', 'cost ($)'], ['weeks', 'savings ($)']]);
  const eq = (mm, bb) => `y = ${mm}x + ${bb}`;
  return { ask: `Write an equation for the ${y.replace(' ($)', '')} y of x ${what}`, prompt: 'Use the table.', fig: xyTable(what, xs, y, xs.map((x) => r * x + b)),
    ...mc(rand, eq(r, b), [eq(2 * r, b), eq(r, r * 2 + b), eq(b, r), eq(2 * r, r * 2 + b)]),
    tell: `slope = (${r * 4 + b} − ${r * 2 + b}) ÷ (4 − 2) = ${r}; then back up from (2, ${r * 2 + b}): ${r * 2 + b} − ${r}(2) = ${b}. ${eq(r, b)}.` };
} };

T.predictFit = { book: 'm5', make(rand) {
  const m = pick(rand, [1.2, 2.3, 0.8, 3.5, 4.1]); const b = pick(rand, [12.5, 20.6, 57.4, 33.2]); const x = int(rand, 5, 15); const r1 = (v) => (Math.round(v * 10) / 10).toFixed(1);
  const y = m * x + b;
  return { ask: `Predict y when x = ${x}`, prompt: `The line of best fit is y = ${m}x + ${b}.`,
    ...mc(rand, r1(y), [r1(m + b + x), r1((m + b) * x), r1(m * x), r1(b * x + m)]),
    tell: `substitute: ${m}(${x}) + ${b} = ${r1(m * x)} + ${b} = ${r1(y)}. Multiply first, then add.` };
} };

// ------------------------------------------------------------------ Module 6
T.fewestForProfit = { book: 'm6', make(rand) {
  const cost = pick(rand, [0.5, 0.75, 1.25, 1.5]); const margin = pick(rand, [0.75, 1.25, 1.5, 2.5]); const price = cost + margin; const fixed = pick(rand, [36, 48, 60, 75, 90, 100]);
  const n = Math.floor(fixed / margin) + 1;
  const [who, item] = pick(rand, [['Blake', 'cone'], ['Maya', 'bracelet'], ['Luis', 'cookie']]);
  return { ask: `What is the FEWEST ${item}s for a profit?`, prompt: `${who} earns ${money(price)} per ${item}, pays ${money(cost)} per ${item} for supplies, and paid $${fixed} for equipment.`, typed: n,
    tell: `${price}c ${GT} ${cost}c + ${fixed} → ${margin}c ${GT} ${fixed} → c ${GT} ${Math.round((fixed / margin) * 100) / 100}. ${Number.isInteger(fixed / margin) ? `At exactly ${fixed / margin} ${who} only breaks even, so the fewest is ${n}` : `Round UP to a whole ${item}: ${n}`}.` };
} };

T.compoundFromGraph = { book: 'm6', make(rand) {
  const lo = int(rand, -8, -1); const hi = int(rand, 1, 8); const cl = rand() < 0.5; const ch = rand() < 0.5; const or = rand() < 0.5;
  const dot = (c) => (c ? 'CLOSED' : 'OPEN'); const le = (c) => (c ? esc('≤') : LT); const ge = (c) => (c ? esc('≥') : GT);
  const and = (a, b) => `${num(lo)} ${le(a)} x ${le(b)} ${num(hi)}`; const orr = (a, b) => `x ${le(a)} ${num(lo)} or x ${ge(b)} ${num(hi)}`;
  const shown = or ? `${dot(cl)} circle at ${num(lo)} shaded LEFT; ${dot(ch)} circle at ${num(hi)} shaded RIGHT.` : `${dot(cl)} circle at ${num(lo)}, ${dot(ch)} circle at ${num(hi)}, shaded BETWEEN them.`;
  return { ask: 'Write the compound inequality for the graph', prompt: shown,
    ...mc(rand, or ? orr(cl, ch) : and(cl, ch), [or ? and(cl, ch) : orr(cl, ch), or ? orr(!cl, !ch) : and(!cl, !ch), or ? orr(ch, !cl) : and(!cl, ch), or ? and(!cl, !ch) : orr(!cl, !ch)]),
    tell: `${or ? 'two rays pointing apart is an OR' : 'one strip between two numbers is an AND'}; a closed circle includes the number (≤ or ≥), an open one does not.` };
} };

T.absIneqSpecial = { book: 'm6', make(rand) {
  const a = int(rand, 2, 9); const c = int(rand, 1, a - 1); const less = rand() < 0.5; // |x| + a < c  → |x| < negative
  return { ask: 'Solve', prompt: `|x| + ${a} ${less ? LT : GT} ${c}`, ...mc(rand, less ? 'no solution' : 'all real numbers', ['no solution', 'all real numbers', `${num(c - a)} ${LT} x ${LT} ${a - c}`, `x ${LT} ${num(c - a)} or x ${GT} ${a - c}`]),
    tell: `subtract ${a}: |x| ${less ? LT : GT} ${num(c - a)}. An absolute value is never negative, so it is ${less ? `NEVER less than ${num(c - a)} — no solution` : `ALWAYS greater than ${num(c - a)} — all real numbers`}.` };
} };

T.flipCheck = { book: 'm6', make(rand) {
  const a = -int(rand, 2, 6); const x = nz(rand, -6, 6); const b = nz(rand, -9, 9); const k = pick(rand, [['lt', LT, GT], ['gt', GT, LT]]);
  const sol = (s, n) => `x ${s} ${num(n)}`;
  return { ask: 'Solve', prompt: `${lin(a, b)} ${k[1]} ${num(a * x + b)}`, ...mc(rand, sol(k[2], x), [sol(k[1], x), sol(k[2], -x), sol(k[1], -x), sol(k[2], frac(a * x + 2 * b, a))]),
    tell: `${b < 0 ? 'add' : 'subtract'} ${Math.abs(b)}: ${num(a)}x ${k[1]} ${num(a * x)}. Dividing by ${num(a)} (a negative) FLIPS the symbol: x ${k[2]} ${num(x)}.` };
} };

// the packet's sections per module
module.exports = weighted(makeBank(BOOKS, T), { m1: 4, m2: 7, m3: 4, m4: 5, m5: 5, m6: 5 });
