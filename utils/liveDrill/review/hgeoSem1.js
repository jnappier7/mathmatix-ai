/**
 * Semester Exam Review: Honors Geometry — Semester 1 (Chapters 1–5), built from Mr. Nappier's
 * Semester Exam Practice quiz (50 question types, three versions of each).
 *
 * Chapters 1, 3, 4 and 5 are their own banks on one shelf each (kit.adopt — the same templates the
 * chapter reviews and the Chapter 3 Test Prep deal). Chapter 2 had no bank of its own — the course
 * page's Proof Reasons drill is the only Chapter 2 game — so its exam questions are written here
 * (Q9–Q20): if-then form, converse / inverse / contrapositive, counterexamples, biconditionals,
 * patterns, the Laws of Detachment and Syllogism (with the affirm-the-conclusion trap), properties
 * of equality and congruence, the reasons in a two-column proof, and the angle theorems. So are the
 * practice exam's question types the chapter banks did not have: perimeter in the coordinate plane
 * (Q5), the supplement/complement story (Q8), what else is needed for ASA/SAS/AAS (Q46), and the
 * largest angle of a triangle (Q40).
 *
 * The practice exam has no question whose CHOICES are pictures — its figures are all in the question.
 * Three of those are also asked the other way round here, with four pictures to choose from
 * (kit.transversalFig / shapeGraph / triangleFig): which diagram marks the named angle pair (Q22),
 * which graph shows the named transformation (Q38), which triangle is the named kind (Q39).
 *
 * Scored on the Test Prep clocks (engine.js `scoring: 'prep'`).
 */
const { adopt, weighted, int, pick, sample, makeBank, mc, shapeGraph, triangleFig, transversalFig } = require('../prep/kit');

const BOOKS = {
  all: { name: 'Whole Exam', ch: 'Sem 1', blurb: 'Basics, reasoning and proofs, parallel and perpendicular lines, transformations, congruent triangles — the whole first semester, mixed.' },
  ch1: { name: 'Basics of Geometry', ch: 'Ch. 1', blurb: 'Points, lines and planes, segment and angle addition, midpoint and distance, perimeter on the coordinate plane, angle pairs.' },
  ch2: { name: 'Reasoning & Proofs', ch: 'Ch. 2', blurb: 'Conditionals and their relatives, counterexamples, biconditionals, patterns, Detachment and Syllogism, properties, proof reasons.' },
  ch3: { name: 'Parallel & Perpendicular Lines', ch: 'Ch. 3', blurb: 'Skew and parallel, angle pairs on a transversal, solve for x, proving lines parallel, slopes and equations of lines.' },
  ch4: { name: 'Transformations', ch: 'Ch. 4', blurb: 'Translations and vectors, reflections, rotations, compositions, symmetry.' },
  ch5: { name: 'Congruent Triangles', ch: 'Ch. 5', blurb: 'Triangle sum and exterior angles, corresponding parts, SSS SAS ASA AAS HL, isosceles and equilateral, CPCTC.' },
};

const M = '−';
const num = (n) => (n < 0 ? `${M}${-n}` : String(n));
const nz = (rand, lo, hi) => { let v = 0; while (v === 0) v = int(rand, lo, hi); return v; };
const pt = (x, y) => `(${num(x)}, ${num(y)})`;
const expr = (a, b, v = 'x') => `(${a === 1 ? '' : a}${v}${b === 0 ? '' : ` ${b < 0 ? M : '+'} ${Math.abs(b)}`})°`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const T = {
  ...adopt(require('./hgeoCh1'), 'c1', { basics: 'ch1', segments: 'ch1', coord: 'ch1', angles: 'ch1' }),
  ...adopt(require('../prep/hgeoCh3'), 'c3', { space: 'ch3', pairs: 'ch3', alg: 'ch3', thm: 'ch3', coord: 'ch3' }),
  ...adopt(require('./hgeoCh4'), 'c4', { trans: 'ch4', refl: 'ch4', rot: 'ch4', comp: 'ch4', sym: 'ch4' }),
  ...adopt(require('./hgeoCh5'), 'c5', { angles: 'ch5', congr: 'ch5', crit: 'ch5', iso: 'ch5', cpctc: 'ch5' }),
};

// ------------------------------------------------------------------ Chapter 1: the exam's own
/** Q5: a right triangle with horizontal and vertical legs, sides from a Pythagorean triple. */
T.coordPerimeter = { book: 'ch1', make(rand) {
  const [a, b, c] = pick(rand, [[3, 4, 5], [5, 12, 13], [8, 15, 17], [7, 24, 25], [20, 21, 29]]); const k = pick(rand, [1, 1, 2]); const x0 = int(rand, -9, 2); const y0 = int(rand, -9, 2);
  const A = [x0, y0]; const B = [x0 + a * k, y0]; const C = [x0 + a * k, y0 + b * k]; const P = (a + b + c) * k;
  return { ask: 'Find the perimeter (units)', prompt: `△ABC has vertices A${pt(...A)}, B${pt(...B)} and C${pt(...C)}.`, typed: P,
    tell: `AB = ${a * k} (horizontal), BC = ${b * k} (vertical), and AC = √(${a * k}² + ${b * k}²) = ${c * k}: ${a * k} + ${b * k} + ${c * k} = ${P}.` };
} };

/** Q8: an angle is c more than k times its supplement (or complement). */
T.supplementStory = { book: 'ch1', make(rand) {
  const supp = rand() < 0.5; const total = supp ? 180 : 90; const k = int(rand, 2, 5); const other = int(rand, supp ? 12 : 8, Math.floor((total - 10) / (k + 1)));
  const c = (total - other * (k + 1)); if (c <= 0 || c > 30) return T.supplementStory.make(rand);
  const angle = k * other + c; const word = { 2: 'twice', 3: 'three times', 4: 'four times', 5: 'five times' }[k];
  return { ask: 'Find the measure of the angle (degrees)', prompt: `An angle measures ${c}° more than ${word} its ${supp ? 'supplement' : 'complement'}.`, typed: angle,
    tell: `let the ${supp ? 'supplement' : 'complement'} be s: the angle is ${k}s + ${c}, and together they make ${total}: ${k}s + ${c} + s = ${total} → s = ${other}, so the angle is ${angle}°. (${other}° is the ${supp ? 'supplement' : 'complement'} — not the answer.)` };
} };

// ------------------------------------------------------------------ Chapter 2: reasoning & proofs
/** [the statement as a sentence, hypothesis, conclusion, not-hypothesis, not-conclusion] */
const COND = [
  ['Perpendicular lines form right angles.', 'two lines are perpendicular', 'they form right angles', 'two lines are not perpendicular', 'they do not form right angles'],
  ['Supplementary angles add to 180°.', 'two angles are supplementary', 'their measures add to 180°', 'two angles are not supplementary', 'their measures do not add to 180°'],
  ['Vertical angles are congruent.', 'two angles are vertical angles', 'they are congruent', 'two angles are not vertical angles', 'they are not congruent'],
  ['A square has four right angles.', 'a figure is a square', 'it has four right angles', 'a figure is not a square', 'it does not have four right angles'],
  ['An angle that measures 30° is acute.', 'an angle measures 30°', 'it is acute', 'an angle does not measure 30°', 'it is not acute'],
  ['A number divisible by 6 is divisible by 3.', 'a number is divisible by 6', 'it is divisible by 3', 'a number is not divisible by 6', 'it is not divisible by 3'],
  ['Collinear points lie on the same line.', 'points are collinear', 'they lie on the same line', 'points are not collinear', 'they do not lie on the same line'],
  ['The midpoint of a segment divides it into two congruent segments.', 'a point is the midpoint of a segment', 'it divides the segment into two congruent segments', 'a point is not the midpoint of a segment', 'it does not divide the segment into two congruent segments'],
];
const ifThen = (p, q) => `If ${p}, then ${q}.`;

T.ifThenForm = { book: 'ch2', make(rand) {
  const [s, p, q, np, nq] = pick(rand, COND);
  return { ask: 'Which is the statement written in if-then form?', prompt: s,
    ...mc(rand, ifThen(p, q), [ifThen(q, p), ifThen(np, nq), `${cap(p)} if and only if ${q}.`]),
    tell: 'the hypothesis (what you are given) follows "if"; the conclusion follows "then". Swapping them writes the converse instead.' };
} };

T.relatedConditional = { book: 'ch2', make(rand) {
  const [, p, q, np, nq] = pick(rand, COND); const kind = pick(rand, ['converse', 'inverse', 'contrapositive']);
  const forms = { converse: ifThen(q, p), inverse: ifThen(np, nq), contrapositive: ifThen(nq, np) };
  return { ask: `Which statement is the ${kind} of the conditional?`, prompt: ifThen(p, q),
    ...mc(rand, forms[kind], [...Object.values(forms).filter((f) => f !== forms[kind]), ifThen(q, np)]),
    tell: { converse: 'converse: SWAP the hypothesis and conclusion.', inverse: 'inverse: NEGATE both, keep the order.', contrapositive: 'contrapositive: swap AND negate — it is always true exactly when the conditional is.' }[kind] };
} };

T.counterexample = { book: 'ch2', make(rand) {
  const Q = [
    { s: 'If a number is prime, then it is odd.', ans: '2', wrong: ['3', '7', '9', '15'], why: '2 is prime (the hypothesis holds) but not odd (the conclusion fails)' },
    { s: 'If a number is a multiple of 5, then it ends in 5.', ans: '20', wrong: ['15', '25', '12', '35'], why: '20 is a multiple of 5 but ends in 0' },
    { s: 'If a number is divisible by 3, then it is divisible by 6.', ans: '9', wrong: ['12', '18', '10', '6'], why: '9 is divisible by 3 but not by 6' },
    { s: 'If x² = 25, then x = 5.', ans: `x = ${M}5`, wrong: ['x = 5', 'x = 25', 'x = 0'], why: `(${M}5)² = 25, yet x is not 5` },
    { s: 'If two angles are supplementary, then one of them is obtuse.', ans: '90° and 90°', wrong: ['120° and 60°', '100° and 80°', '45° and 45°'], why: 'two right angles are supplementary and neither is obtuse' },
    { s: 'If a quadrilateral has four congruent sides, then it is a square.', ans: 'a rhombus with a 60° angle', wrong: ['a square', 'a rectangle that is 3 by 5', 'an equilateral triangle'], why: 'it has four congruent sides but no right angles' },
    { s: 'If a number is even, then it is divisible by 4.', ans: '6', wrong: ['8', '12', '7', '16'], why: '6 is even but not divisible by 4' },
    { s: 'If the product of two numbers is positive, then both numbers are positive.', ans: `${M}2 and ${M}3`, wrong: ['2 and 3', `${M}2 and 3`, '0 and 5'], why: `(${M}2)(${M}3) = 6 is positive, but neither number is` },
  ];
  const q = pick(rand, Q);
  return { ask: 'Which is a counterexample to the statement?', prompt: q.s, ...mc(rand, q.ans, q.wrong),
    tell: `a counterexample makes the hypothesis TRUE and the conclusion FALSE: ${q.why}.` };
} };

T.biconditional = { book: 'ch2', make(rand) {
  const TRUE = [
    ['An angle is a straight angle if and only if it measures 180°.', 'both the conditional and its converse are true'],
    ['An angle is a right angle if and only if it measures 90°.', 'both the conditional and its converse are true'],
    ['Two angles are complementary if and only if their measures add to 90°.', 'that is the definition, and every definition is a biconditional'],
    ['Two segments are congruent if and only if they have the same length.', 'that is the definition, and every definition is a biconditional'],
    ['A point is the midpoint of a segment if and only if it divides the segment into two congruent segments.', 'that is the definition, and every definition is a biconditional'],
    ['Two lines are perpendicular if and only if they intersect to form right angles.', 'that is the definition, and every definition is a biconditional'],
  ];
  const FALSE = [
    'An angle is obtuse if and only if it measures 120°.', 'A number is divisible by 2 if and only if it is divisible by 4.', 'Two angles are congruent if and only if they are right angles.',
    'A figure is a rectangle if and only if it is a square.', 'Two angles are supplementary if and only if they form a linear pair.', 'An angle is acute if and only if it measures 45°.',
    'Two angles are vertical angles if and only if they are congruent.', 'A number is positive if and only if its square is positive.',
  ];
  const [ans, why] = pick(rand, TRUE);
  return { ask: 'Which biconditional statement is true?', prompt: 'Only one works in BOTH directions.', choices: [ans, ...sample(rand, FALSE, 3)], answer: 0,
    tell: `a biconditional is true only when the conditional AND its converse are true — ${why}. Each of the others fails in one direction.` };
} };

T.pattern = { book: 'ch2', make(rand) {
  const kind = pick(rand, ['squares', 'growing', 'geometric', 'arithmetic']); let seq; let next; let why;
  if (kind === 'squares') { const c = int(rand, -2, 4); seq = [1, 2, 3, 4, 5].map((n) => n * n + c); next = 36 + c; why = `the differences are 3, 5, 7, 9 — the next is 11: ${seq[4]} + 11`; }
  else if (kind === 'growing') { const a = int(rand, 1, 6); const d = int(rand, 2, 4); seq = [a]; for (let i = 1; i < 5; i++) seq.push(seq[i - 1] + d * i); next = seq[4] + d * 5; why = `the differences grow by ${d} each time (${d}, ${2 * d}, ${3 * d}, ${4 * d}) — the next is ${5 * d}: ${seq[4]} + ${5 * d}`; }
  else if (kind === 'geometric') { const a = int(rand, 1, 4); const r = pick(rand, [2, 3, -2]); seq = [0, 1, 2, 3, 4].map((i) => a * r ** i); next = a * r ** 5; why = `each term is the one before times ${num(r)}: ${num(seq[4])} · ${r < 0 ? `(${num(r)})` : r}`; }
  else { const a = int(rand, -9, 20); const d = nz(rand, -7, 9); seq = [0, 1, 2, 3, 4].map((i) => a + d * i); next = a + 5 * d; why = `${d < 0 ? 'subtract' : 'add'} ${Math.abs(d)} each time: ${num(seq[4])} ${d < 0 ? M : '+'} ${Math.abs(d)}`; }
  return { ask: 'Look for a pattern. What is the next number?', prompt: `${seq.map(num).join(', ')}, …`, typed: next, ...(next < 0 ? { neg: true } : {}), tell: `${why} = ${num(next)}.` };
} };

T.detachment = { book: 'ch2', make(rand) {
  const S = [
    { p: 'two angles form a linear pair', q: 'they are supplementary', hasP: '∠3 and ∠4 form a linear pair.', hasQ: '∠3 and ∠4 are supplementary.', wrong: ['∠3 ≅ ∠4', '∠3 and ∠4 are vertical angles.'] },
    { p: 'you live in Columbus', q: 'you live in Ohio', hasP: 'Sam lives in Columbus.', hasQ: 'Sam lives in Ohio.', wrong: ['Sam does not live in Ohio.', 'Everyone in Ohio lives in Columbus.'] },
    { p: 'a figure is a square', q: 'it is a rectangle', hasP: 'ABCD is a square.', hasQ: 'ABCD is a rectangle.', wrong: ['ABCD is not a rhombus.', 'Every rectangle is a square.'] },
    { p: 'an angle measures 90°', q: 'it is a right angle', hasP: 'm∠A = 90°.', hasQ: '∠A is a right angle.', wrong: ['∠A is acute.', '∠A is a straight angle.'] },
    { p: 'two lines are parallel', q: 'they do not intersect', hasP: 'Lines m and n are parallel.', hasQ: 'Lines m and n do not intersect.', wrong: ['Lines m and n are perpendicular.', 'Lines m and n are skew.'] },
    { p: 'it is raining', q: 'the game is cancelled', hasP: 'It is raining.', hasQ: 'The game is cancelled.', wrong: ['The game is not cancelled.', 'It always rains on game days.'] },
  ];
  const s = pick(rand, S); const valid = rand() < 0.6;
  return { ask: 'What valid conclusion, if any, follows from the two true statements?', prompt: `${ifThen(s.p, s.q)}<br>${valid ? s.hasP : s.hasQ}`,
    choices: [valid ? s.hasQ : 'No valid conclusion', valid ? 'No valid conclusion' : s.hasP, ...s.wrong], answer: 0,
    tell: valid ? 'Law of Detachment: the hypothesis is true, so the conclusion is true.' : 'you were handed the CONCLUSION, not the hypothesis — Detachment only runs forward, so nothing follows. (That would be assuming the converse.)' };
} };

T.syllogism = { book: 'ch2', make(rand) {
  const S = [
    ['an angle measures 50°', 'it is acute', 'its measure is less than 90°'],
    ['a figure is a square', 'it has four congruent sides', 'it is a rhombus'],
    ['you study', 'you learn the material', 'you pass the exam'],
    ['a number ends in 0', 'it is divisible by 10', 'it is divisible by 5'],
    ['two lines are perpendicular', 'they form right angles', 'they form congruent adjacent angles'],
    ['a polygon is a triangle', 'it has three sides', 'its angle measures add to 180°'],
  ];
  const [p, q, r] = pick(rand, S);
  return { ask: 'Use the Law of Syllogism. Which statement follows?', prompt: `${ifThen(p, q)}<br>${ifThen(q, r)}`,
    ...mc(rand, ifThen(p, r), [ifThen(r, p), ifThen(q, p), 'No valid conclusion']),
    tell: 'the conclusion of the first is the hypothesis of the second, so chain them: if p then q, if q then r → if p then r.' };
} };

T.equalityProperty = { book: 'ch2', make(rand) {
  const x = int(rand, 2, 12); const c = int(rand, 2, 9); const kind = pick(rand, ['add', 'sub', 'mul', 'div', 'dist', 'subst', 'sym', 'refl', 'trans']);
  const P = { add: 'Addition Property of Equality', sub: 'Subtraction Property of Equality', mul: 'Multiplication Property of Equality', div: 'Division Property of Equality', dist: 'Distributive Property', subst: 'Substitution Property of Equality', sym: 'Symmetric Property of Equality', refl: 'Reflexive Property of Equality', trans: 'Transitive Property of Equality' };
  const step = { add: `x ${M} ${c} = ${x} → x = ${x + c}`, sub: `x + ${c} = ${x + c} → x = ${x}`, mul: `x/${c} = ${x} → x = ${c * x}`, div: `${c}x = ${c * x} → x = ${x}`, dist: `${c}(x + ${x}) = ${c}x + ${c * x}`,
    subst: `If y = ${x} and x + y = ${x + c}, then x + ${x} = ${x + c}.`, sym: `If AB = ${x}, then ${x} = AB.`, refl: 'm∠A = m∠A', trans: 'If AB = CD and CD = EF, then AB = EF.' }[kind];
  const how = { add: `${c} was ADDED to both sides`, sub: `${c} was SUBTRACTED from both sides`, mul: `both sides were MULTIPLIED by ${c}`, div: `both sides were DIVIDED by ${c}`, dist: `${c} was multiplied through the parentheses`, subst: `${x} replaced the y it is equal to`, sym: 'the two sides traded places', refl: 'anything equals itself', trans: 'two things equal to the same thing are equal to each other' }[kind];
  return { ask: /→/.test(step) ? 'Which property justifies the step?' : 'Which property is illustrated?', prompt: step, ...mc(rand, P[kind], Object.values(P)), tell: `${how}: ${P[kind]}.` };
} };

T.congruenceProperty = { book: 'ch2', make(rand) {
  const seg = rand() < 0.5; const [a, b, c] = seg ? sample(rand, ['MN', 'PQ', 'RS', 'AB', 'XY'], 3).map((s) => `<span style="text-decoration:overline">${s}</span>`) : sample(rand, ['P', 'Q', 'R', 'A', 'B'], 3).map((s) => `∠${s}`);
  const kind = pick(rand, ['refl', 'sym', 'trans']);
  const P = { refl: 'Reflexive Property of Congruence', sym: 'Symmetric Property of Congruence', trans: 'Transitive Property of Congruence' };
  const shown = { refl: `${a} ≅ ${a}`, sym: `If ${a} ≅ ${b}, then ${b} ≅ ${a}.`, trans: `If ${a} ≅ ${b} and ${b} ≅ ${c}, then ${a} ≅ ${c}.` }[kind];
  return { ask: 'Which property is illustrated?', prompt: shown, ...mc(rand, P[kind], [...Object.values(P), 'Substitution Property of Equality', seg ? 'Definition of congruent segments' : 'Definition of congruent angles']),
    tell: { refl: 'a figure is congruent to ITSELF: Reflexive.', sym: 'the order flips: Symmetric.', trans: 'a chain through a middle figure: Transitive.' }[kind] };
} };

const bar = (s) => `<span style="text-decoration:overline">${s}</span>`;
const PROOFS = [
  { ask: `Prove: AM = ½AB`, given: `Given: M is the midpoint of ${bar('AB')}.`, rows: [[`M is the midpoint of ${bar('AB')}.`, 'Given'], [`${bar('AM')} ≅ ${bar('MB')}`, 'Definition of midpoint'], ['AM = MB', 'Definition of congruent segments'], ['AM + MB = AB', 'Segment Addition Postulate'], ['AM + AM = AB', 'Substitution Property of Equality'], ['AM = ½AB', 'Division Property of Equality']] },
  { ask: 'Prove: m∠ABD = ½m∠ABC', given: 'Given: ray BD bisects ∠ABC.', rows: [['Ray BD bisects ∠ABC.', 'Given'], ['∠ABD ≅ ∠DBC', 'Definition of angle bisector'], ['m∠ABD = m∠DBC', 'Definition of congruent angles'], ['m∠ABD + m∠DBC = m∠ABC', 'Angle Addition Postulate'], ['m∠ABD + m∠ABD = m∠ABC', 'Substitution Property of Equality'], ['m∠ABD = ½m∠ABC', 'Division Property of Equality']] },
  { ask: 'Prove: ∠1 ≅ ∠3', given: 'Given: ∠1 and ∠2 are supplementary; ∠3 and ∠2 are supplementary.', rows: [['∠1 and ∠2 are supplementary; ∠3 and ∠2 are supplementary.', 'Given'], ['m∠1 + m∠2 = 180°; m∠3 + m∠2 = 180°', 'Definition of supplementary angles'], ['m∠1 + m∠2 = m∠3 + m∠2', 'Transitive Property of Equality'], ['m∠1 = m∠3', 'Subtraction Property of Equality'], ['∠1 ≅ ∠3', 'Definition of congruent angles']] },
  { ask: 'Prove: AC = BD', given: 'Given: AB = CD; A, B, C, D are collinear in that order.', rows: [['AB = CD', 'Given'], ['AB + BC = CD + BC', 'Addition Property of Equality'], ['AB + BC = AC; BC + CD = BD', 'Segment Addition Postulate'], ['AC = BD', 'Substitution Property of Equality']] },
];
const PROOF_REASONS = [...new Set(PROOFS.flatMap((p) => p.rows.map((r) => r[1])))].filter((r) => r !== 'Given').concat(['Reflexive Property of Equality', 'Vertical Angles Congruence Theorem', 'Linear Pair Postulate']);

// a book may give either of these for the same step, so one is never offered against the other
const LOOKALIKE = ['Substitution Property of Equality', 'Transitive Property of Equality'];

T.proofReason = { book: 'ch2', make(rand) {
  const p = pick(rand, PROOFS); const at = int(rand, 1, p.rows.length - 1); const ans = p.rows[at][1];
  return { ask: p.ask, prompt: p.given, proof: { rows: p.rows, at }, choices: [ans, ...sample(rand, PROOF_REASONS.filter((r) => r !== ans && !(LOOKALIKE.includes(r) && LOOKALIKE.includes(ans))), 3)], answer: 0,
    tell: `${ans} — ask what changed from the line above, and what allows exactly that change.` };
} };

T.angleTheorem = { book: 'ch2', make(rand) {
  const Q = [
    ['∠1 and ∠2 form a linear pair. Which postulate or theorem proves they are supplementary?', 'Linear Pair Postulate'],
    ['∠1 and ∠2 are vertical angles. Which theorem proves ∠1 ≅ ∠2?', 'Vertical Angles Congruence Theorem'],
    ['∠1 and ∠2 are both supplementary to ∠3. Which theorem proves ∠1 ≅ ∠2?', 'Congruent Supplements Theorem'],
    ['∠1 and ∠2 are both complementary to ∠3. Which theorem proves ∠1 ≅ ∠2?', 'Congruent Complements Theorem'],
    ['∠1 and ∠2 are both right angles. Which theorem proves ∠1 ≅ ∠2?', 'Right Angles Congruence Theorem'],
    ['Point D is in the interior of ∠ABC. Which postulate gives m∠ABD + m∠DBC = m∠ABC?', 'Angle Addition Postulate'],
    ['Point B is between A and C. Which postulate gives AB + BC = AC?', 'Segment Addition Postulate'],
  ];
  const [q, ans] = pick(rand, Q);
  return { ask: 'Name the postulate or theorem', prompt: q, ...mc(rand, ans, Q.map((x) => x[1])), tell: `${ans}.` };
} };

T.hypothesisConclusion = { book: 'ch2', make(rand) {
  const [, p, q] = pick(rand, COND); const want = pick(rand, ['hypothesis', 'conclusion']);
  return { ask: `What is the ${want} of the conditional?`, prompt: ifThen(p, q), ...mc(rand, cap(want === 'hypothesis' ? p : q), [cap(want === 'hypothesis' ? q : p), ifThen(q, p), ifThen(p, q)]),
    tell: `the hypothesis follows "if" and the conclusion follows "then": ${want} = "${want === 'hypothesis' ? p : q}".` };
} };

// ------------------------------------------------------------------ pictures for choices
/** Q22, turned around: which diagram marks a pair of … angles (numbered 1 2 / 3 4 over 5 6 / 7 8, as the book does) */
const PAIRS = {
  'corresponding angles': [[1, 5], [2, 6], [3, 7], [4, 8]], 'alternate interior angles': [[3, 6], [4, 5]], 'alternate exterior angles': [[1, 8], [2, 7]],
  'consecutive interior angles': [[3, 5], [4, 6]], 'vertical angles': [[1, 4], [2, 3], [5, 8], [6, 7]],
};
const PAIR_WHY = {
  'corresponding angles': 'the same corner at each crossing', 'alternate interior angles': 'BETWEEN the parallel lines, on OPPOSITE sides of the transversal', 'alternate exterior angles': 'OUTSIDE the parallel lines, on OPPOSITE sides of the transversal',
  'consecutive interior angles': 'BETWEEN the parallel lines, on the SAME side of the transversal', 'vertical angles': 'across from each other at ONE crossing',
};
T.whichDiagramPair = { book: 'ch3', make(rand) {
  const kinds = Object.keys(PAIRS); const kind = pick(rand, kinds.filter((k) => k !== 'vertical angles')); const others = sample(rand, kinds.filter((k) => k !== kind), 3);
  const pic = (k) => transversalFig(pick(rand, PAIRS[k]), `two parallel lines and a transversal with a pair of ${k} shaded`);
  return { ask: `Which diagram shades a pair of ${kind.toUpperCase()}?`, prompt: 'Two parallel lines are cut by a transversal.', choices: [pic(kind), ...others.map(pic)], answer: 0,
    say: `the pair ${PAIR_WHY[kind].replace(/[A-Z]{2,}/g, (w) => w.toLowerCase())}`, tell: `${kind} are ${PAIR_WHY[kind]}.` };
} };

/** Q38, turned around: which graph shows △ABC after the named transformation */
const MOVES = [
  { name: 'a reflection in the x-axis', f: ([x, y]) => [x, -y], why: '(x, y) → (x, −y): the triangle flips over the x-axis' },
  { name: 'a reflection in the y-axis', f: ([x, y]) => [-x, y], why: '(x, y) → (−x, y): the triangle flips over the y-axis' },
  { name: 'a 180° rotation about the origin', f: ([x, y]) => [-x, -y], why: '(x, y) → (−x, −y): both signs change' },
  { name: 'a 90° counterclockwise rotation about the origin', f: ([x, y]) => [-y, x], why: '(x, y) → (−y, x)' },
  { name: 'a 90° clockwise rotation about the origin', f: ([x, y]) => [y, -x], why: '(x, y) → (y, −x)' },
  { name: 'the translation (x, y) → (x − 6, y)', f: ([x, y]) => [x - 6, y], why: 'every point slides 6 left — a slide never flips or turns the triangle' },
  { name: 'the translation (x, y) → (x, y − 6)', f: ([x, y]) => [x, y - 6], why: 'every point slides 6 down — a slide never flips or turns the triangle' },
];
T.whichGraphTransformation = { book: 'ch4', make(rand) {
  const ABC = pick(rand, [[[1, 1], [5, 2], [2, 4]], [[1, 2], [4, 1], [2, 5]], [[2, 1], [5, 3], [1, 4]], [[1, 1], [4, 1], [2, 5]], [[1, 3], [5, 1], [4, 5]]]);
  const [move, ...wrong] = sample(rand, MOVES, 4);
  const pic = (m) => shapeGraph([{ pts: ABC, names: ['A', 'B', 'C'] }, { pts: ABC.map(m.f), names: ['A′', 'B′', 'C′'], image: true }], `triangle ABC and its image under ${m.name}`);
  const at = (v) => `(${num(v[0])}, ${num(v[1])})`;
  return { ask: `Which graph shows △ABC and its image after ${move.name}?`, prompt: `A${at(ABC[0])}, B${at(ABC[1])}, C${at(ABC[2])} <span style="display:block;font-size:.55em;opacity:.7">(each grid square is 1 unit)</span>`,
    choices: [pic(move), ...wrong.map(pic)], answer: 0, say: `the graph with A′${at(move.f(ABC[0]))}`,
    tell: `${move.why}. A${at(ABC[0])} → A′${at(move.f(ABC[0]))}, B${at(ABC[1])} → B′${at(move.f(ABC[1]))}, C${at(ABC[2])} → C′${at(move.f(ABC[2]))}.` };
} };

/** Q39, turned around: which triangle is the named kind — angle measures written in, a tick on each congruent side */
const TRIANGLES = {
  'acute scalene': [[50, 60, 70], [40, 65, 75], [55, 45, 80]], 'right scalene': [[90, 30, 60], [90, 35, 55], [90, 25, 65]], 'obtuse scalene': [[110, 30, 40], [100, 35, 45], [120, 25, 35]],
  'acute isosceles': [[70, 70, 40], [50, 50, 80], [75, 75, 30]], 'right isosceles': [[90, 45, 45]], 'obtuse isosceles': [[100, 40, 40], [120, 30, 30], [110, 35, 35]], equilateral: [[60, 60, 60]],
};
T.whichTriangle = { book: 'ch5', make(rand) {
  const kinds = Object.keys(TRIANGLES); const kind = pick(rand, kinds); const others = sample(rand, kinds.filter((k) => k !== kind), 3);
  // any angle may sit at any corner, except that an obtuse one stays on the base (at the top it would flatten the picture)
  const pic = (k) => { const set = pick(rand, TRIANGLES[k]); let ang = sample(rand, set, 3); if (ang[2] > 90) ang = [ang[2], ang[1], ang[0]]; return [triangleFig(ang, `a triangle with angles ${ang.join('°, ')}°`), set]; };
  const [right, set] = pic(kind); const big = Math.max(...set); const same = new Set(set).size;
  return { ask: `Which triangle is ${kind === 'equilateral' ? 'EQUILATERAL' : kind.toUpperCase()}?`, prompt: 'Classify by the angles and by the sides.', choices: [right, ...others.map((k) => pic(k)[0])], answer: 0,
    say: `the triangle with angles ${[...set].sort((x, y) => x - y).join('°, ')}°`,
    tell: `by angles: ${big === 90 ? 'one right angle — right' : big > 90 ? `one angle over 90° (${big}°) — obtuse` : 'all three under 90° — acute'}. By sides: ${same === 3 ? 'no two angles match, so no two sides do — scalene' : same === 2 ? 'two equal angles sit across from two congruent sides (the ticks) — isosceles' : 'all three angles are 60°, so all three sides match — equilateral'}.` };
} };

// ------------------------------------------------------------------ Chapter 5: the exam's own
/** Q40: three angles in x; the largest (or smallest) one. */
T.largestAngle = { book: 'ch5', make(rand) {
  const x = int(rand, 8, 24); const a = int(rand, 1, 4); const b = int(rand, 1, 4); const c = int(rand, 1, 3); const p = nz(rand, -9, 9); const q = nz(rand, -9, 9); const r = 180 - (a + b + c) * x - p - q;
  const ang = [a * x + p, b * x + q, c * x + r]; if (Math.abs(r) > 30 || r === 0 || ang.some((v) => v < 15) || new Set(ang).size < 3) return T.largestAngle.make(rand);
  const big = rand() < 0.5; const want = big ? Math.max(...ang) : Math.min(...ang);
  return { ask: `Find the measure of the ${big ? 'LARGEST' : 'SMALLEST'} angle (degrees)`, prompt: `In △ABC, m∠A = ${expr(a, p)}, m∠B = ${expr(b, q)} and m∠C = ${expr(c, r)}.`, typed: want,
    tell: `the three add to 180: ${a + b + c}x ${p + q + r < 0 ? M : '+'} ${Math.abs(p + q + r)} = 180 → x = ${x}. The angles are ${ang.join('°, ')}° — the ${big ? 'largest' : 'smallest'} is ${want}°. (x is not the answer.)` };
} };

/** Q46: two pairs are given; which third pair finishes the named criterion? */
T.whatElse = { book: 'ch5', make(rand) {
  const side = { AB: 'DE', BC: 'EF', AC: 'DF' }; const opp = { A: 'BC', B: 'AC', C: 'AB' }; const ang = { A: 'D', B: 'E', C: 'F' };
  const S = (s) => `${bar(s)} ≅ ${bar(side[s])}`; const A = (v) => `∠${v} ≅ ∠${ang[v]}`;
  const v = pick(rand, ['A', 'B', 'C']); const [u, w] = ['A', 'B', 'C'].filter((z) => z !== v); // sides at v: opp[u], opp[w]
  const crit = pick(rand, ['ASA', 'SAS', 'AAS']); let given; let ans; let wrong;
  if (crit === 'SAS') { given = [S(opp[u]), A(v)]; ans = S(opp[w]); wrong = [S(opp[v]), A(u), A(w)]; } // angle v between the two sides that meet at v
  else if (crit === 'ASA') { given = [S(opp[u]), A(v)]; ans = A(w); wrong = [A(u), S(opp[w]), S(opp[v])]; } // side opp[u] joins v and w
  else { given = [S(opp[u]), A(v)]; ans = A(u); wrong = [A(w), S(opp[w]), S(opp[v])]; } // side opp[u] is NOT between v and u
  return { ask: `What else is needed to prove △ABC ≅ △DEF by ${crit}?`, prompt: `Given: ${given[0]} and ${given[1]}.`, choices: [ans, ...wrong], answer: 0,
    tell: { SAS: 'SAS needs the angle BETWEEN the two sides — so the other side that meets at that angle.', ASA: 'ASA needs the side BETWEEN the two angles — so the angle at the other end of that side.', AAS: 'AAS needs a side that is NOT between the two angles — so the angle across from the given side.' }[crit] };
} };

// the practice exam's questions per chapter: Q1–8, Q9–20, Q21–29, Q30–38, Q39–50
module.exports = weighted(makeBank(BOOKS, T), { ch1: 8, ch2: 12, ch3: 9, ch4: 9, ch5: 12 });
