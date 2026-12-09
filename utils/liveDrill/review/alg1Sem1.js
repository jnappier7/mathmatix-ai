/**
 * Semester Exam Review: Algebra 1 — Semester 1 (Modules 1–6), built from Mr. Nappier's Semester Exam
 * Practice quiz (50 question types, four versions of each: Q1–5 expressions, Q6–13 equations, Q14–19
 * functions, Q20–26 slope and graphs, Q27–39 writing lines, Q40–50 inequalities) and his "Semester 1
 * Review by Module" packet.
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
 * And the practice exam's own forms where a module bank asks the idea another way (the block marked
 * "the practice exam's forms"): the bracketed order of operations (Q1), m/n + pq² (Q2), "times the
 * quotient of 7 less than a number" (Q3), two brackets to distribute (Q4), k|x − a| − |y| (Q5), a
 * proportion of binomials (Q11), the vertical line test (Q17), slope read off a graph (Q21), a
 * prediction from two data points (Q31), solve-then-graph (Q43), the shaded half-plane's inequality
 * (Q49), and which ordered pair is a solution (Q50). The "which GRAPH shows it" questions (Q23 the
 * line, Q43 the solved inequality, Q46 the "or" compound) have PICTURES for choices, as the exam does
 * (kit.lineGraph / kit.numberLine).
 *
 * Scored on the Test Prep clocks (engine.js `scoring: 'prep'`): an exam question is not a
 * six-second move.
 */
const { adopt, weighted, int, pick, sample, makeBank, mc, esc, frac, slopeIntercept, lineGraph, numberLine } = require('../prep/kit');
const { table: xyTable, plane, fr } = require('./alg2Kit');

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

// ------------------------------------------------------------------ the practice exam's forms
const sup = (e) => `<sup>${e}</sup>`;
const LE = esc('≤'); const GE = esc('≥');
const TIMES = { 2: 'twice', 3: 'three times', 4: 'four times', 5: 'five times' };

/** Q1: a[b²(c − d + 1)² ÷ e] */
T.nestedOrderOps = { book: 'm1', make(rand) {
  const a = int(rand, 2, 6); const b = int(rand, 2, 5); const inner = int(rand, 2, 4); const d = int(rand, 2, 6); const c = inner - 1 + d;
  const prod = b * b * inner * inner; const e = pick(rand, [2, 3, 4, 5, 6, 8, 9, 10, 12, 16].filter((v) => prod % v === 0 && v < prod));
  return { ask: 'Evaluate the expression', prompt: `${a}[${b}${sup(2)}(${c} − ${d} + 1)${sup(2)} ÷ ${e}]`, typed: (a * prod) / e,
    tell: `innermost first: ${c} − ${d} + 1 = ${inner}. Exponents: ${b}² = ${b * b} and ${inner}² = ${inner * inner}. Then ${b * b} · ${inner * inner} = ${prod}, ÷ ${e} = ${prod / e}, and last × ${a} = ${(a * prod) / e}.` };
} };

/** Q2: m/n + pq² */
T.evaluateFour = { book: 'm1', make(rand) {
  const n = int(rand, 2, 8); const k = int(rand, 2, 6); const m = n * k; const p = int(rand, 2, 5); const q = int(rand, 2, 5);
  return { ask: `Evaluate for m = ${m}, n = ${n}, p = ${p} and q = ${q}`, prompt: `${fr('m', 'n')} + pq${sup(2)}`, typed: k + p * q * q,
    tell: `${m}/${n} = ${k}; the exponent belongs to q only: ${p} · ${q}² = ${p} · ${q * q} = ${p * q * q}. ${k} + ${p * q * q} = ${k + p * q * q}. (Squaring pq together gives ${k + (p * q) ** 2} — the usual slip.)` };
} };

/** Q3: "four times the quotient of 7 less than a number w and 3" */
T.translateQuotient = { book: 'm1', make(rand) {
  const k = int(rand, 2, 5); const c = int(rand, 2, 9); const d = int(rand, 2, 9); const v = pick(rand, ['w', 't', 'n', 'k']); if (c === d || k === d) return T.translateQuotient.make(rand); // k = d would make k(v/d) − c the same value as the key
  return { ask: 'Which expression represents the phrase?', prompt: `“${TIMES[k]} the quotient of ${c} less than a number ${v} and ${d}”`,
    ...mc(rand, `${k}(${fr(`${v} − ${c}`, d)})`, [`${k}(${fr(`${c} − ${v}`, d)})`, fr(`${k}${v} − ${c}`, d), `${k}(${fr(v, d)}) − ${c}`]),
    tell: `"${c} less than a number" is ${v} − ${c} (not ${c} − ${v}); "the quotient of THAT and ${d}" puts all of it over ${d}; "${TIMES[k]}" multiplies the whole quotient.` };
} };

/** Q4: a(bx − c) − d(x − e) */
T.twoDistribute = { book: 'm1', make(rand) {
  const a = int(rand, 2, 6); const b = int(rand, 2, 5); const c = int(rand, 1, 6); const d = int(rand, 2, 6); const e = int(rand, 1, 6);
  const X = a * b - d; const K = -a * c + d * e; if (X === 0 || K === 0 || X === 1) return T.twoDistribute.make(rand);
  return { ask: 'Simplify the expression', prompt: `${a}(${lin(b, -c)}) − ${d}(${lin(1, -e)})`,
    ...mc(rand, lin(X, K), [lin(X, -a * c - d * e), lin(a * b + d, K), lin(X, -a * c + e), lin(X, -a * c - e)]),
    tell: `distribute BOTH, the minus too: ${lin(a * b, -a * c)} − ${d}x + ${d * e}. The second bracket's −${e} times −${d} is +${d * e}. Combine: ${lin(X, K)}.` };
} };

/** Q5: k|x − a| − |y| */
T.absEvaluate = { book: 'm1', make(rand) {
  const k = int(rand, 2, 4); const x = int(rand, 1, 6); const a = x + int(rand, 2, 7); const y = -int(rand, 2, 12); const ans = k * (a - x) + y;
  return { ask: `Evaluate for x = ${x} and y = ${num(y)}`, prompt: `${k}|x − ${a}| − |y|`, typed: ans, ...(ans < 0 ? { neg: true } : {}),
    tell: `|${x} − ${a}| = |${num(x - a)}| = ${a - x} and |${num(y)}| = ${-y}: ${k}(${a - x}) − ${-y} = ${num(ans)}. An absolute value comes out positive BEFORE you multiply or subtract.` };
} };

/** Q11: a/(y − b) = c/(y + d) */
T.binomialProportion = { book: 'm2', make(rand) {
  const u = int(rand, 1, 5); const t = int(rand, 2, 4); const a = int(rand, 2, 5); const y = int(rand, u + 1, u + 9); const b = y - u; const d = t * u - y;
  if (d <= 0) return T.binomialProportion.make(rand);
  return { ask: 'Solve for y', prompt: `${fr(a, `y − ${b}`)} = ${fr(a * t, `y + ${d}`)}`, typed: y,
    tell: `cross-multiply: ${a}(y + ${d}) = ${a * t}(y − ${b}) → ${a}y + ${a * d} = ${a * t}y − ${a * t * b} → ${a * d + a * t * b} = ${a * t - a}y → y = ${y}.` };
} };

/** Q17: the vertical line test, in words */
T.verticalLineTest = { book: 'm3', make(rand) {
  const Y = 'Yes. Each x-value is paired with exactly one y-value.'; const N = 'No. At least one x-value is paired with two y-values.';
  const Q = [
    ['A circle centered at the origin.', false, 'a vertical line through the middle hits the circle twice'], ['A parabola that opens to the RIGHT.', false, 'a vertical line hits the top branch and the bottom branch'],
    ['A vertical line.', false, 'one x-value is paired with every y-value'], ['A graph that some vertical line crosses at two points.', false, 'that is exactly what the vertical line test rules out'],
    ['A parabola that opens UP.', true, 'every vertical line crosses it once'], ['A slanted straight line.', true, 'every vertical line crosses it once'],
    ['A horizontal line.', true, 'a y-value may repeat; each x still has only one y'], ['A V-shaped graph that opens up.', true, 'every vertical line crosses it once'],
  ];
  const [g, yes, why] = pick(rand, Q);
  return { ask: 'Does the graph represent a function?', prompt: g, choices: [yes ? Y : N, yes ? N : Y, 'Yes. The graph is one curve with no breaks.', 'No. The graph is not a straight line.'], answer: 0,
    tell: `vertical line test — ${why}.` };
} };

/** Q21: the slope of a graphed line, two lattice points marked */
T.slopeFromGraph = { book: 'm4', make(rand) {
  const [p, q] = pick(rand, [[1, 3], [-1, 3], [2, 3], [-2, 3], [3, 2], [-3, 2], [1, 2], [-1, 2], [2, 1], [-2, 1], [3, 1], [-3, 1]]); const b = int(rand, -3, 3);
  if (Math.abs(b + p) > 5) return T.slopeFromGraph.make(rand);
  const P = plane(6, 24);
  return { ask: 'What is the slope of the line?', prompt: 'Use the graph.', fig: P.svg(`${P.line(p / q, b)}${P.dot(0, b)}${P.dot(q, b + p)}`, 'a line on a grid'),
    ...mc(rand, frac(p, q), [frac(q, p), frac(-p, q), frac(-q, p), frac(p + q, 1)]),
    tell: `from (0, ${num(b)}) to (${q}, ${num(b + p)}): rise ${num(p)}, run ${q}, so the slope is ${frac(p, q)}. Rise over run — and a line falling left to right is negative.` };
} };

/** Q31: two data points, a linear relationship, predict a third */
T.predictLinear = { book: 'm5', make(rand) {
  const S = [
    { m: -pick(rand, [20, 30, 40, 50]), x1: int(rand, 3, 5), gap: 1, ahead: int(rand, 2, 3), tell: (x1, y1, x2, y2, x3) => [`A food truck sells ${y1} tacos per day when the price is $${x1}. It sells ${y2} per day when the price is $${x2}. Assuming a linear relationship, predict the daily sales at $${x3}.`, 'tacos'] },
    { m: pick(rand, [25, 30, 40, 45]), x1: int(rand, 1, 3), gap: 3, ahead: 3, tell: (x1, y1, x2, y2, x3) => [`An electrician charges $${y1} for a ${x1}-hour job and $${y2} for a ${x2}-hour job. Assuming a linear relationship, predict the cost of a ${x3}-hour job.`, 'dollars'] },
    { m: pick(rand, [4, 6, 8, 12]), x1: int(rand, 2, 4), gap: 2, ahead: 4, tell: (x1, y1, x2, y2, x3) => [`A plant is ${y1} cm tall after ${x1} weeks and ${y2} cm tall after ${x2} weeks. Assuming a linear relationship, predict its height after ${x3} weeks.`, 'cm'] },
  ];
  const s = pick(rand, S); const x2 = s.x1 + s.gap; const x3 = x2 + s.ahead; const b = s.m < 0 ? -s.m * (x3 + int(rand, 1, 3)) : int(rand, 2, 9) * 10;
  const y = (x) => s.m * x + b; const [story, unit] = s.tell(s.x1, y(s.x1), x2, y(x2), x3);
  return { ask: `Predict (${unit})`, prompt: story, typed: y(x3),
    tell: `rate of change = (${y(x2)} − ${y(s.x1)}) ÷ (${x2} − ${s.x1}) = ${num(s.m)} per unit. From ${x2} to ${x3} is ${x3 - x2} more: ${y(x2)} ${s.m < 0 ? M : '+'} ${Math.abs(s.m) * (x3 - x2)} = ${y(x3)}.` };
} };

/** Q23: which graph shows y = (p/q)x + b — four pictures: the line, its slope upside down, its slope negated, its intercept negated */
T.whichGraphLine = { book: 'm4', make(rand) {
  const [p, q] = pick(rand, [[1, 3], [-1, 3], [2, 3], [-2, 3], [3, 2], [-3, 2], [1, 2], [-1, 2], [2, 1], [-2, 1], [3, 1], [-3, 1]]); const b = pick(rand, [-3, -2, -1, 1, 2, 3]);
  const recip = [q * Math.sign(p), Math.abs(p)]; // the slope upside down, same direction
  return { ask: 'Which graph shows the line?', prompt: `${slopeIntercept(p, q, b)} <span style="display:block;font-size:.55em;opacity:.7">(each grid square is 1 unit)</span>`,
    choices: [lineGraph(p, q, b), lineGraph(recip[0], recip[1], b), lineGraph(-p, q, b), lineGraph(p, q, -b)], answer: 0,
    say: `the line through (0, ${num(b)}) that ${p < 0 ? 'falls' : 'rises'} ${Math.abs(p)} for every ${q} to the right`,
    tell: `start at the y-intercept, (0, ${num(b)}); the slope ${frac(p, q)} is rise over run — ${p < 0 ? 'down' : 'up'} ${Math.abs(p)}, right ${q}. The other graphs have the slope upside down, its sign flipped, or the intercept on the wrong side.` };
} };

/** Q43: solve, then pick the graph — four pictures: open or closed, left or right */
T.solveThenGraph = { book: 'm6', make(rand) {
  const a = -int(rand, 2, 5); const n = int(rand, -5, 5); const b = int(rand, -6, 6); if (b === 0 || n + b === 0) return T.solveThenGraph.make(rand);
  const k = pick(rand, ['lt', 'le', 'gt', 'ge']); const SYM = { lt: LT, le: LE, gt: GT, ge: GE }; const flip = { lt: 'gt', le: 'ge', gt: 'lt', ge: 'le' };
  const sol = flip[k]; // dividing by the negative a flips it
  const closed = sol === 'le' || sol === 'ge'; const left = sol === 'lt' || sol === 'le';
  const pic = (c, l) => numberLine([{ at: n, closed: c, dir: l ? 'left' : 'right' }]);
  return { ask: 'Which graph shows the solution?', prompt: `${num(a)}(x ${b < 0 ? M : '+'} ${Math.abs(b)}) ${SYM[k]} ${num(a * (n + b))}`,
    choices: [pic(closed, left), pic(closed, !left), pic(!closed, left), pic(!closed, !left)], answer: 0,
    say: `${closed ? 'CLOSED' : 'OPEN'} circle at ${num(n)}, shaded ${left ? 'LEFT' : 'RIGHT'}`,
    tell: `divide by ${num(a)} and FLIP: x ${b < 0 ? M : '+'} ${Math.abs(b)} ${SYM[sol]} ${num(n + b)}, so x ${SYM[sol]} ${num(n)}. ${closed ? '"Or equal to" is a closed circle' : 'A strict symbol is an open circle'}.` };
} };

/** Q46: an "or" compound inequality — four pictures: the two rays with each circle open or closed */
T.whichGraphCompound = { book: 'm6', make(rand) {
  const lo = int(rand, -6, -1); const hi = int(rand, 1, 6); const a = int(rand, 2, 4); const b = int(rand, 1, 9); const c = int(rand, 2, 4); const d = int(rand, 1, 9);
  const cl = rand() < 0.5; const ch = rand() < 0.5; // closed at lo / at hi
  const pic = (x, y) => numberLine([{ at: lo, closed: x, dir: 'left' }, { at: hi, closed: y, dir: 'right' }]);
  return { ask: 'Which graph shows the solution?', prompt: `${lin(a, b)} ${cl ? LE : LT} ${num(a * lo + b)} or ${lin(c, -d)} ${ch ? GE : GT} ${num(c * hi - d)}`,
    choices: [pic(cl, ch), pic(!cl, ch), pic(cl, !ch), pic(!cl, !ch)], answer: 0,
    say: `${cl ? 'CLOSED' : 'OPEN'} circle at ${num(lo)} shaded LEFT, ${ch ? 'CLOSED' : 'OPEN'} circle at ${num(hi)} shaded RIGHT`,
    tell: `solve each part: x ${cl ? LE : LT} ${num(lo)} or x ${ch ? GE : GT} ${num(hi)}. "Or" keeps both rays; a circle is closed only where the symbol has "or equal to".` };
} };

/** Q49: the inequality a shaded half-plane shows */
T.inequalityFromGraph = { book: 'm6', make(rand) {
  const [p, q] = pick(rand, [[2, 1], [-2, 1], [1, 2], [-1, 2], [3, 1], [-3, 1], [1, 1], [-1, 1], [3, 2], [-3, 2]]); const b = int(rand, -3, 3); const k = pick(rand, ['lt', 'le', 'gt', 'ge']);
  const above = k === 'gt' || k === 'ge'; const solid = k === 'le' || k === 'ge'; const SYM = { lt: LT, le: LE, gt: GT, ge: GE }; const m = p / q;
  const P = plane(6, 24); const R = 6;
  // the line's two ends inside the window, then the window corners on the shaded side, in order around the region
  const ends = [-R, R].map((x) => { const y = m * x + b; if (Math.abs(y) <= R) return [x, y]; const yy = y > R ? R : -R; return [(yy - b) / m, yy]; });
  const corners = [[-R, -R], [R, -R], [R, R], [-R, R]].filter(([x, y]) => (above ? y > m * x + b : y < m * x + b));
  const pts = [...ends, ...corners]; const cx = pts.reduce((t, v) => t + v[0], 0) / pts.length; const cy = pts.reduce((t, v) => t + v[1], 0) / pts.length;
  pts.sort((u, v) => Math.atan2(u[1] - cy, u[0] - cx) - Math.atan2(v[1] - cy, v[0] - cx));
  const xy = (v) => `${P.X(v[0]).toFixed(1)},${P.Y(v[1]).toFixed(1)}`;
  const fig = P.svg(`<polygon points="${pts.map(xy).join(' ')}" fill="#2f6fb3" fill-opacity="0.22"/><polyline points="${ends.map(xy).join(' ')}" fill="none" stroke="#14212a" stroke-width="2.5"${solid ? '' : ' stroke-dasharray="7 5"'}/>${P.dot(0, b)}${P.dot(q, b + p)}`, `a ${solid ? 'solid' : 'dashed'} line with the region ${above ? 'above' : 'below'} it shaded`);
  const ineq = (kk, pp, qq) => slopeIntercept(pp, qq, b).replace('y =', `y ${SYM[kk]}`);
  const toggle = { lt: 'le', le: 'lt', gt: 'ge', ge: 'gt' }; const flip = { lt: 'gt', le: 'ge', gt: 'lt', ge: 'le' };
  return { ask: 'Which inequality is shown in the graph?', prompt: 'Use the graph.', fig,
    ...mc(rand, ineq(k, p, q), [ineq(toggle[k], p, q), ineq(flip[k], p, q), ineq(k, -p, q), ...(Math.abs(p) !== q ? [ineq(k, q * Math.sign(p), Math.abs(p))] : [])]),
    tell: `the line crosses the y-axis at ${num(b)} with slope ${frac(p, q)}; ${solid ? 'SOLID means "or equal to"' : 'DASHED means strict'}; shaded ${above ? 'ABOVE means y is greater' : 'BELOW means y is less'}.` };
} };

/** Q50: which ordered pair is a solution */
T.whichPairSolves = { book: 'm6', make(rand) {
  const m = pick(rand, [-3, -2, -1, 2, 3]); const b = int(rand, -5, 5); const k = pick(rand, ['lt', 'le', 'gt', 'ge']); const SYM = { lt: LT, le: LE, gt: GT, ge: GE };
  const holds = (x, y) => ({ lt: y < m * x + b, le: y <= m * x + b, gt: y > m * x + b, ge: y >= m * x + b }[k]);
  const xs = sample(rand, [-2, -1, 0, 1, 2, 3], 4); const above = k === 'gt' || k === 'ge'; const strict = k === 'lt' || k === 'gt';
  const good = [xs[0], m * xs[0] + b + (above ? 1 : -1) * int(rand, 1, 3)];
  // the wrong pairs: two on the far side, and one ON the line when the symbol is strict (the boundary is not a solution)
  const bad = [[xs[1], m * xs[1] + b + (above ? -1 : 1) * int(rand, 1, 3)], [xs[2], m * xs[2] + b + (above ? -1 : 1) * int(rand, 2, 4)], strict ? [xs[3], m * xs[3] + b] : [xs[3], m * xs[3] + b + (above ? -1 : 1)]];
  const show = ([x, y]) => `(${num(x)}, ${num(y)})`;
  if (!holds(...good) || bad.some((v) => holds(...v))) return T.whichPairSolves.make(rand);
  return { ask: 'Which ordered pair is a solution of the inequality?', prompt: `y ${SYM[k]} ${lin(m, b)}`, choices: [show(good), ...bad.map(show)], answer: 0,
    tell: `substitute ${show(good)}: is ${num(good[1])} ${SYM[k]} ${num(m)}(${num(good[0])}) ${b < 0 ? M : '+'} ${Math.abs(b)} = ${num(m * good[0] + b)}? Yes.${strict ? ' A point ON the line does not count when the symbol is strict.' : ''}` };
} };

// the practice exam's questions per module: Q1–5, Q6–13, Q14–19, Q20–26, Q27–39, Q40–50
module.exports = weighted(makeBank(BOOKS, T), { m1: 5, m2: 8, m3: 6, m4: 7, m5: 13, m6: 11 });
