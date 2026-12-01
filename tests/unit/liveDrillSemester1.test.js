/**
 * Semester 1 Exam Reviews — Algebra 1 (alg1s1), Honors Geometry (hgeos1), Algebra 2 (alg2s1).
 *
 * Each bank is the semester's chapter banks on one shelf apiece (kit.adopt) plus the practice exam's
 * own question types. The adopted templates are re-solved in their own suites; here every play of
 * every template is checked for form, and every NEW template with a computed answer is re-solved
 * from the printed question — the key is never trusted because the bank said so.
 */
const { dealPlay, DRILLS, listPlaybooks, listSections } = require('../../utils/liveDrill/engine');
const solo = require('../../utils/liveDrill/solo');
const { adopt, weighted, makeBank } = require('../../utils/liveDrill/prep/kit');
const A1 = require('../../utils/liveDrill/review/alg1Sem1');
const GEO = require('../../utils/liveDrill/review/hgeoSem1');
const A2 = require('../../utils/liveDrill/review/alg2Sem1');

// a picture CHOICE (svg.pic) reads as its aria-label; a figure on the card is dropped
const plain = (h) => String(h).replace(/<svg class="pic[^"]*"[^>]*aria-label="([^"]*)"[\s\S]*?<\/svg>/g, '[$1]').replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<sup>/g, '^').replace(/<\/sup>/g, '').replace(/<br>/g, ' ; ').replace(/<[^>]*>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/−/g, '-').replace(/\s+/g, ' ').trim();
function deal(bank, id, n = 150) {
  let s = 2468 + id.length * 7919;
  const rand = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const out = [];
  for (let i = 0; i < n; i++) out.push(bank.makePlay(bank.TEMPLATES[id].book, Object.keys(bank.TEMPLATES).filter((k) => k !== id), rand));
  return out;
}
const keyText = (p) => plain(p.choices.find((c) => c.k === p.answer).html);
const wrongs = (p) => p.choices.filter((c) => c.k !== p.answer).map((c) => plain(c.html));
const promptOf = (p) => plain((p.card.match(/<div class="posed-q[^"]*">([\s\S]*?)<\/div>/) || [])[1] || '');
const askOf = (p) => plain((p.card.match(/<p class="posed-ask[^"]*">([\s\S]*?)<\/p>/) || [])[1] || '');
const nums = (s) => (plain(s).match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
const co = (v) => (v === '' || v === '+' ? 1 : v === '-' ? -1 : Number(v));
/** "3x - 4" / "x + 2" / "-2x" → [a, b] */
function linOf(s) { const m = plain(s).replace(/\s/g, '').match(/^(-?\d*)[a-z](?:([+-]\d+))?$/); return [co(m[1]), m[2] ? Number(m[2]) : 0]; }

// ---- polynomials, for the factoring book: text → coefficient array (index = power)
const padd = (a, b) => { const o = []; for (let i = 0; i < Math.max(a.length, b.length); i++) o[i] = (a[i] || 0) + (b[i] || 0); return o; };
const pmul = (a, b) => { const o = Array(a.length + b.length - 1).fill(0); a.forEach((x, i) => b.forEach((y, j) => { o[i + j] += x * y; })); return o; };
const trim = (a) => { const o = [...a]; while (o.length > 1 && !o[o.length - 1]) o.pop(); return o; };
function polyOf(s) {
  let out = [0];
  for (const t of plain(s).replace(/\s/g, '').replace(/-/g, '+-').split('+').filter(Boolean)) {
    const m = t.match(/^(-?\d*)(x)?(?:\^(\d))?$/); if (!m) throw new Error(`not a term: ${t} in ${s}`);
    const e = m[2] ? Number(m[3] || 1) : 0; const term = Array(e + 1).fill(0); term[e] = m[2] ? co(m[1]) : Number(m[1]); out = padd(out, term);
  }
  return trim(out);
}
/** "3x(x - 5)(x + 5)" / "(x + 4)^2(x^2 + 8)" / "4(x^2 + x - 6)" → the expanded polynomial */
function expand(s) {
  const t = plain(s).replace(/\s/g, ''); const lead = t.match(/^[^(]*/)[0]; let out = lead ? polyOf(lead) : [1];
  for (const m of t.slice(lead.length).matchAll(/\(([^()]*)\)(?:\^(\d))?/g)) for (let i = 0; i < Number(m[2] || 1); i++) out = pmul(out, polyOf(m[1]));
  return trim(out);
}
const gcdAll = (xs) => xs.reduce((g, x) => { let [a, b] = [Math.abs(g), Math.abs(x)]; while (b) [a, b] = [b, a % b]; return a; }, 0);

// ---- pictures as choices (kit.lineGraph & co.): a self-contained svg each, four different ones, words in the tell
function picChoices(p) {
  expect(p.choices.length).toBe(4);
  for (const c of p.choices) { expect(c.html).toMatch(/^<svg class="pic[^"]*"[^>]*role="img" aria-label="[^"]+"/); expect(c.html).not.toMatch(/<defs|<marker|\bid="/); expect(c.html).toContain('fill="#fbfbf7"'); expect(c.html).toContain('font-family='); }
  expect(new Set(p.choices.map((c) => c.html)).size).toBe(4); expect(p.tell).not.toContain('<svg'); expect(p.revealCard).toContain('<svg class="pic');
}
const picKey = (p) => p.choices.find((c) => c.k === p.answer).html;
const picWrongs = (p) => p.choices.filter((c) => c.k !== p.answer).map((c) => c.html);
/** every sampled point of the drawn curve(s), as grid coordinates (kit.gridPic: R units each way, u px a unit) */
const drawnCurve = (svg, R, u) => [...svg.matchAll(/<polyline points="([^"]+)"/g)].flatMap((m) => m[1].split(' ').map((q) => q.split(',').map(Number))).map(([x, y]) => [x / u - R, R - y / u]);
/** how much of the drawing lies on y = f(x): the share of its points within a pixel or so of the curve */
function onCurve(svg, f, R, u) {
  const pts = drawnCurve(svg, R, u); expect(pts.length).toBeGreaterThan(20);
  const hit = pts.filter(([x, y]) => { const tol = 0.03 + 1.5 * Math.abs(f(x + 0.006) - f(Math.max(x - 0.006, x === 0 ? 0 : -99))); return Math.abs(y - f(x)) <= tol || Math.abs(y - f(x + 0.004)) <= tol || Math.abs(y - f(x - 0.004)) <= tol; });
  return hit.length / pts.length;
}
/** the drawn polygons' corners, as grid coordinates rounded to the lattice */
const drawnPolys = (svg, R, u) => [...svg.matchAll(/<polygon points="([^"]+)"/g)].map((m) => m[1].split(' ').map((q) => q.split(',').map(Number)).map(([x, y]) => [Math.round(x / u - R), Math.round(R - y / u)]));

const BANKS = [['alg1s1', A1, 'algebra', 'Algebra 1 · Semester 1 Exam Review'], ['hgeos1', GEO, 'geometry', 'Honors Geometry · Semester 1 Exam Review'], ['alg2s1', A2, 'algebra2', 'Algebra 2 · Semester 1 Exam Review']];

describe.each(BANKS)('%s: every play is well formed', (drill, bank, hub, title) => {
  test.each(Object.keys(bank.TEMPLATES))('%s', (id) => {
    for (const p of deal(bank, id, 60)) {
      expect(p.id).toBe(id); expect(p.card).toBeTruthy(); expect(p.tell).toBeTruthy(); expect(p.playbook).toBe(bank.TEMPLATES[id].book);
      // "undefined" is a word of the course (an undefined slope, the undefined terms), so only the NEW templates are held to it
      const leak = /^(m[1-6]|c[1-5]|u[1-4])[A-Z]/.test(id) ? /NaN|\[object|\$\{/ : /undefined|NaN|\[object|\$\{/;
      expect(p.card.replace(/<[^>]*>/g, '')).not.toMatch(/[<>]/); expect(p.card).not.toMatch(leak); expect(p.tell).not.toMatch(leak);
      if (p.input === 'number') { expect(Number.isInteger(Number(p.answer))).toBe(true); if (Number(p.answer) < 0) expect(p.neg).toBe(true); }
      else {
        expect(p.choices.length).toBeGreaterThanOrEqual(2); expect(p.choices.length).toBeLessThanOrEqual(4);
        expect(new Set(p.choices.map((c) => plain(c.html))).size).toBe(p.choices.length); expect(p.choices.map((c) => c.k)).toContain(p.answer);
        for (const c of p.choices) expect(c.html).not.toMatch(leak);
      }
    }
  });

  test('registered on the Test Prep clocks, on its course hub, a book per strand and no numbered sections', () => {
    expect(DRILLS[drill].native).toBe(bank); expect(DRILLS[drill].scoring).toBe('prep'); expect(DRILLS[drill].title).toBe(title);
    expect(solo.HUBS[hub].games.find((g) => g.drill === drill).name).toBe('Semester 1 Exam Review');
    expect(listPlaybooks(drill).map((b) => b.key)).toEqual(Object.keys(bank.BOOKS)); expect(listSections(drill)).toEqual([]);
    for (const book of Object.keys(bank.BOOKS)) expect(dealPlay(drill, book, 's', 1, []).id).toBeTruthy();
    expect(dealPlay(drill, 'all', 'x', 7, [])).toEqual(dealPlay(drill, 'all', 'x', 7, []));
  });

  test('every book has templates, a single book deals only its own, and Whole Exam reaches every template', () => {
    for (const book of Object.keys(bank.BOOKS).filter((k) => k !== 'all')) {
      const own = Object.keys(bank.TEMPLATES).filter((id) => bank.TEMPLATES[id].book === book); expect(own.length).toBeGreaterThanOrEqual(8);
      const seen = new Set(); for (let n = 1; n <= 60 * own.length; n++) seen.add(dealPlay(drill, book, 'seed', n, []).id);
      expect([...seen].sort()).toEqual(own.sort());
    }
    expect(Object.values(bank.TEMPLATES).every((t) => t.book !== 'all' && bank.BOOKS[t.book])).toBe(true);
    const all = new Set(); for (let n = 1; n <= 6000; n++) all.add(dealPlay(drill, 'all', 'seed', n, []).id);
    expect(all.size).toBe(Object.keys(bank.TEMPLATES).length);
  });

  test('Whole Exam follows the practice exam\'s mix, not the template count', () => {
    const total = Object.values(bank.weights).reduce((a, b) => a + b, 0); const N = 4000; const seen = {};
    for (let n = 1; n <= N; n++) { const b = dealPlay(drill, 'all', 'mix', n, []).playbook; seen[b] = (seen[b] || 0) + 1; }
    expect(Object.keys(bank.weights).sort()).toEqual(Object.keys(bank.BOOKS).filter((k) => k !== 'all').sort());
    for (const [book, w] of Object.entries(bank.weights)) expect(Math.abs(seen[book] / N - w / total)).toBeLessThan(0.03);
  });
});

describe('search: a topic lands on the lesson, the semester review by name', () => {
  const { search } = require('../../utils/liveDrill/search');
  const ids = (q, opts) => search(q, opts).map((r) => r.drill);
  test('a topic word never puts a semester review above a lesson drill', () => {
    for (const q of ['slope', 'factoring', 'inverse', 'converse', 'compound inequality', 'y=mx+b', 'congruent triangles', 'systems']) {
      const got = ids(q); const firstRecap = got.findIndex((d) => /s1$/.test(d)); const lastLesson = got.map((d) => /s1$/.test(d)).lastIndexOf(false);
      if (firstRecap >= 0) expect(firstRecap).toBeGreaterThan(lastLesson);
    }
  });
  test('"semester exam" finds each course\'s review, the searcher\'s own course first', () => {
    expect(ids('semester 1 exam', { hub: 'algebra' })[0]).toBe('alg1s1');
    expect(ids('semester exam', { hub: 'geometry' })[0]).toBe('hgeos1');
    expect(ids('semester exam', { hub: 'algebra2' })[0]).toBe('alg2s1');
    expect(ids('exam review', { limit: 50 })).toEqual(expect.arrayContaining(['alg1s1', 'hgeos1', 'alg2s1']));
  });
});

describe('the kit: adopt and weighted', () => {
  const src = makeBank({ all: { name: 'All' }, a: { name: 'A' }, b: { name: 'B' } }, { one: { book: 'a', make: () => ({ ask: 'q', prompt: 'p', typed: 1, tell: 't' }) }, two: { book: 'b', make: () => ({ ask: 'q', prompt: 'p', typed: 2, tell: 't' }) } });
  test('adopt re-shelves the SAME template function under a prefixed id, and leaves out unmapped books', () => {
    const got = adopt(src, 'c9', { a: 'ch9' });
    expect(Object.keys(got)).toEqual(['c9One']); expect(got.c9One.book).toBe('ch9'); expect(got.c9One.make).toBe(src.TEMPLATES.one.make);
  });
  test('the semester banks adopt the chapter banks\' own functions — a fix there is a fix here', () => {
    expect(A1.TEMPLATES.m6AndIneq.make).toBe(require('../../utils/liveDrill/review/alg1Ch6').TEMPLATES.andIneq.make);
    expect(GEO.TEMPLATES.c5Criterion.make).toBe(require('../../utils/liveDrill/review/hgeoCh5').TEMPLATES.criterion.make);
    expect(A2.TEMPLATES.u4TurningPoint.make).toBe(require('../../utils/liveDrill/review/alg2Unit4').TEMPLATES.turningPoint.make);
    // what the exam does not carry is not adopted
    expect(Object.keys(A1.TEMPLATES).some((id) => /^m4(IsArithmetic|NthFormula)/.test(id))).toBe(false);
    expect(Object.keys(A2.TEMPLATES).some((id) => /^u1Matrix/.test(id))).toBe(false);
  });
  test('weighted: one book deals as before; the whole bank picks a book by weight', () => {
    const w = weighted(src, { a: 3, b: 1 }); let s = 7; const rand = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
    expect(w.makePlay('b', [], rand).id).toBe('two');
    let ones = 0; for (let i = 0; i < 2000; i++) if (w.makePlay('all', [], rand).id === 'one') ones++;
    expect(ones / 2000).toBeGreaterThan(0.7); expect(ones / 2000).toBeLessThan(0.8);
  });
});

describe('Algebra 1 Semester 1 — the new templates, re-solved from the question text', () => {
  test('equations: the identity\'s k, the perimeter triangle, the sign-up fee, how many solutions', () => {
    for (const p of deal(A1, 'identityK')) { const m = promptOf(p).match(/^(\d+)\(x ([+-]) (\d+)\) = \1x \+ k$/); expect(Number(p.answer)).toBe(Number(m[1]) * (m[2] === '-' ? -1 : 1) * Number(m[3])); }
    for (const p of deal(A1, 'trianglePerimeter')) {
      const m = promptOf(p).match(/are (.+), (.+) and (.+)\. Its perimeter is (\d+) cm/); const x = Number(p.answer); const sides = [m[1], m[2], m[3]].map(linOf).map(([a, b]) => a * x + b);
      expect(sides.reduce((a, b) => a + b)).toBe(Number(m[4])); for (const s of sides) expect(s).toBeGreaterThan(0);
      for (const s of sides) expect(2 * s).toBeLessThan(Number(m[4])); // a real triangle: each side shorter than the other two together
    }
    for (const p of deal(A1, 'signUpFee')) { const [fee, rate, total] = nums(promptOf(p)); expect(fee + rate * Number(p.answer)).toBe(total); }
    for (const p of deal(A1, 'absHowMany')) { const c = Number(promptOf(p).split('=')[1]); expect(keyText(p)).toBe(c > 0 ? 'two solutions' : c === 0 ? 'one solution' : 'no solution'); }
  });
  test('functions and slope: domain from the range, cost per unit, the candle', () => {
    for (const p of deal(A1, 'domainFromRange')) {
      const m = promptOf(p).match(/y = (.+) is \{(.+)\}/); const [a, b] = linOf(m[1]);
      expect(nums(keyText(p)).map((x) => a * x + b)).toEqual(nums(m[2]));
      for (const w of wrongs(p)) expect(nums(w).map((x) => a * x + b)).not.toEqual(nums(m[2]));
    }
    for (const p of deal(A1, 'costPerUnit')) { const [c1, x1, c2, x2] = nums(promptOf(p)); expect((c2 - c1) / (x2 - x1)).toBe(Number(p.answer)); }
    for (const p of deal(A1, 'burnOut')) { const [r, H] = nums(promptOf(p)); expect(r).toBeLessThan(0); expect(r * Number(p.answer) + H).toBeCloseTo(0, 9); }
  });
  test('writing lines: the point and slope, the same slope, the table\'s model, the prediction', () => {
    for (const p of deal(A1, 'pointAndSlope')) {
      const m = promptOf(p).match(/^y ([+-]) (\d+) = (-?\d+)\(x ([+-]) (\d+)\)$/); const k = (m[1] === '-' ? 1 : -1) * Number(m[2]); const h = (m[4] === '-' ? 1 : -1) * Number(m[5]);
      expect(nums(keyText(p))).toEqual([h, k, Number(m[3])]);
    }
    for (const p of deal(A1, 'sameSlope')) {
      const [m] = linOf(promptOf(p).replace('y = ', '')); const slope = (s) => { const q = s.replace(/\s/g, '').match(/^(-?\d*)x([+-]\d*)y=/); return -co(q[1]) / co(q[2]); };
      expect(slope(keyText(p))).toBe(m); for (const w of wrongs(p)) expect(slope(w)).not.toBe(m);
    }
    for (const p of deal(A1, 'tableModel')) {
      const cells = [...p.card.matchAll(/>([^<>]+)<\/text>/g)].map((c) => c[1]).filter((c) => /^[\d.]+$/.test(c)).map(Number); expect(cells.length).toBe(6);
      const fits = (s) => { const [m, b] = nums(s); return [0, 2, 4].every((i) => Math.abs(m * cells[i] + b - cells[i + 1]) < 1e-9); };
      expect(fits(keyText(p))).toBe(true); for (const w of wrongs(p)) expect(fits(w)).toBe(false);
    }
    for (const p of deal(A1, 'predictFit')) { const [m, b] = nums(promptOf(p)); const [x] = nums(askOf(p)); expect(Number(keyText(p))).toBeCloseTo(m * x + b, 6); }
  });
  test('inequalities: the fewest for a profit, the graph\'s compound inequality, the special cases, the flip', () => {
    for (const p of deal(A1, 'fewestForProfit')) {
      const [price, cost, fixed] = nums(promptOf(p).replace(/\$/g, ' ')); const n = Number(p.answer);
      expect(price * n).toBeGreaterThan(cost * n + fixed); expect(price * (n - 1)).toBeLessThanOrEqual(cost * (n - 1) + fixed);
    }
    for (const p of deal(A1, 'compoundFromGraph')) {
      const t = promptOf(p); const [lo, hi] = nums(t); const dots = t.match(/CLOSED|OPEN/g).map((d) => d === 'CLOSED'); const key = keyText(p);
      const holds = (x) => { const m = key.match(/^(-?\d+) (<|≤) x (<|≤) (-?\d+)$/); if (m) return (m[2] === '≤' ? x >= +m[1] : x > +m[1]) && (m[3] === '≤' ? x <= +m[4] : x < +m[4]); const o = key.match(/^x (<|≤) (-?\d+) or x (>|≥) (-?\d+)$/); return (o[1] === '≤' ? x <= +o[2] : x < +o[2]) || (o[3] === '≥' ? x >= +o[4] : x > +o[4]); };
      const shaded = (x) => (/BETWEEN/.test(t) ? (dots[0] ? x >= lo : x > lo) && (dots[1] ? x <= hi : x < hi) : (dots[0] ? x <= lo : x < lo) || (dots[1] ? x >= hi : x > hi));
      for (let x = -10; x <= 10; x += 0.5) expect(holds(x)).toBe(shaded(x));
    }
    for (const p of deal(A1, 'absIneqSpecial')) { const t = promptOf(p); const [a, c] = nums(t); expect(c).toBeLessThan(a); expect(keyText(p)).toBe(/</.test(t) ? 'no solution' : 'all real numbers'); }
    for (const p of deal(A1, 'flipCheck')) {
      const m = promptOf(p).match(/^(.+) (<|>) (-?\d+)$/); const [a, b] = linOf(m[1]); const k = keyText(p).match(/^x (<|>) (-?\d+)$/);
      for (let x = -30; x <= 30; x += 0.5) { if (x === +k[2]) continue; expect(k[1] === '<' ? x < +k[2] : x > +k[2]).toBe(m[2] === '<' ? a * x + b < +m[3] : a * x + b > +m[3]); }
    }
  });
});

describe('Algebra 1 Semester 1 — the practice exam\'s own forms, re-solved from the question text', () => {
  const fracs = (h) => plain(String(h).replace(/<span class="frac"><span>(.*?)<\/span><span>(.*?)<\/span><\/span>/g, '(($1)/($2))'));
  const val = (s) => { const m = plain(s).match(/^(-?\d+)(?:\/(\d+))?$/); return Number(m[1]) / Number(m[2] || 1); };
  test('expressions: brackets, m/n + pq², the quotient phrase, two brackets, absolute value', () => {
    for (const p of deal(A1, 'nestedOrderOps')) { const [a, b, , c, d, , , e] = nums(promptOf(p).replace(/-/g, ' ')); expect(a * (b ** 2 * (c - d + 1) ** 2 / e)).toBe(Number(p.answer)); }
    for (const p of deal(A1, 'evaluateFour')) { const [m, n, pp, q] = nums(askOf(p)); expect(m / n + pp * q * q).toBe(Number(p.answer)); expect(fracs(p.card)).toContain('((m)/(n)) + pq^2'); }
    for (const p of deal(A1, 'translateQuotient')) {
      const t = promptOf(p).match(/“(.+) the quotient of (\d+) less than a number (\w) and (\d+)”/); const k = { twice: 2, 'three times': 3, 'four times': 4, 'five times': 5 }[t[1]];
      const at = (h, x) => Function(t[3], `return ${fracs(h).replace(/(\d)\(/g, '$1*(').replace(/(\d)([a-z])/g, '$1*$2')};`)(x);
      const key = p.choices.find((c) => c.k === p.answer).html;
      for (const x of [11, 20, -3]) { expect(at(key, x)).toBeCloseTo(k * ((x - +t[2]) / +t[4]), 9); }
      for (const c of p.choices.filter((c) => c.k !== p.answer)) expect([11, 20, -3].every((x) => Math.abs(at(c.html, x) - k * ((x - +t[2]) / +t[4])) < 1e-9)).toBe(false);
    }
    for (const p of deal(A1, 'twoDistribute')) {
      const m = promptOf(p).match(/^(\d+)\((.+)\) - (\d+)\((.+)\)$/); const [b, c] = linOf(m[2]); const [f, g] = linOf(m[4]); const want = [+m[1] * b - +m[3] * f, +m[1] * c - +m[3] * g];
      expect(linOf(keyText(p))).toEqual(want); for (const w of wrongs(p)) expect(linOf(w)).not.toEqual(want);
    }
    for (const p of deal(A1, 'absEvaluate')) { const [x, y] = nums(askOf(p)); const m = promptOf(p).match(/^(\d+)\|x - (\d+)\| - \|y\|$/); expect(+m[1] * Math.abs(x - +m[2]) - Math.abs(y)).toBe(Number(p.answer)); }
  });
  test('equations and functions: the binomial proportion, the vertical line test', () => {
    for (const p of deal(A1, 'binomialProportion')) {
      const m = fracs(p.card).match(/\(\((\d+)\)\/\(y - (\d+)\)\) = \(\((\d+)\)\/\(y \+ (\d+)\)\)/); const y = Number(p.answer);
      expect(y - +m[2]).not.toBe(0); expect(+m[1] / (y - +m[2])).toBeCloseTo(+m[3] / (y + +m[4]), 9);
    }
    const NOT = /circle|opens to the RIGHT|^A vertical line|crosses at two points/;
    for (const p of deal(A1, 'verticalLineTest')) expect(keyText(p).startsWith('No.')).toBe(NOT.test(promptOf(p)));
  });
  test('lines: slope read off the graph, a prediction from two data points', () => {
    for (const p of deal(A1, 'slopeFromGraph')) {
      // the two marked dots, back from pixels to the grid: plane(6, 24) puts the origin at (144, 144), 24 px a unit
      const dots = [...p.card.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)].map((d) => [(+d[1] - 144) / 24, (144 - +d[2]) / 24]); expect(dots.length).toBe(2);
      for (const d of dots) { expect(Number.isInteger(d[0]) && Number.isInteger(d[1])).toBe(true); expect(Math.max(Math.abs(d[0]), Math.abs(d[1]))).toBeLessThanOrEqual(6); }
      const slope = (dots[1][1] - dots[0][1]) / (dots[1][0] - dots[0][0]); expect(val(keyText(p))).toBeCloseTo(slope, 9); for (const w of wrongs(p)) expect(val(w)).not.toBeCloseTo(slope, 9);
    }
    for (const p of deal(A1, 'predictLinear')) {
      const n = nums(promptOf(p).replace(/-hour/g, ' hour')); const t = promptOf(p); const [x1, y1, x2, y2, x3] = /tacos/.test(t) ? [n[1], n[0], n[3], n[2], n[4]] : /electrician/.test(t) ? [n[1], n[0], n[3], n[2], n[4]] : [n[1], n[0], n[3], n[2], n[4]];
      const rate = (y2 - y1) / (x2 - x1); expect(y2 + rate * (x3 - x2)).toBe(Number(p.answer)); expect(Number(p.answer)).toBeGreaterThan(0);
    }
  });
  const cmp = { '<': (a, b) => a < b, '≤': (a, b) => a <= b, '>': (a, b) => a > b, '≥': (a, b) => a >= b };
  test('inequalities: the shaded half-plane, which pair is a solution', () => {
    for (const p of deal(A1, 'inequalityFromGraph')) {
      const dots = [...p.card.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)].map((d) => [(+d[1] - 144) / 24, (144 - +d[2]) / 24]); const slope = (dots[1][1] - dots[0][1]) / (dots[1][0] - dots[0][0]); const b = dots[0][1]; expect(dots[0][0]).toBe(0);
      const poly = p.card.match(/<polygon points="([^"]+)"/)[1].split(' ').map((s) => s.split(',').map(Number)).map(([x, y]) => [(x - 144) / 24, (144 - y) / 24]);
      const cx = poly.reduce((t, v) => t + v[0], 0) / poly.length; const cy = poly.reduce((t, v) => t + v[1], 0) / poly.length; const above = cy > slope * cx + b; const dashed = /stroke-dasharray/.test(p.card);
      for (const v of poly) expect(above ? v[1] >= slope * v[0] + b - 1e-6 : v[1] <= slope * v[0] + b + 1e-6).toBe(true); // the shading never crosses the line
      const k = keyText(p).match(/^y (<|≤|>|≥) (.+)$/); expect(k[1]).toBe(above ? (dashed ? '>' : '≥') : (dashed ? '<' : '≤'));
      const rhs = k[2].replace(/\s/g, '').match(/^(-)?(?:\((\d+)\/(\d+)\)|(\d*))x([+-]\d+)?$/); const mm = (rhs[1] ? -1 : 1) * (rhs[2] ? +rhs[2] / +rhs[3] : rhs[4] === '' ? 1 : +rhs[4]);
      expect(mm).toBeCloseTo(slope, 9); expect(Number(rhs[5] || 0)).toBe(b);
    }
    for (const p of deal(A1, 'whichPairSolves')) {
      const m = promptOf(p).match(/^y (<|≤|>|≥) (.+)$/); const [a, b] = linOf(m[2]); const ok = (s) => { const [x, y] = nums(s); return cmp[m[1]](y, a * x + b); };
      expect(ok(keyText(p))).toBe(true); for (const w of wrongs(p)) expect(ok(w)).toBe(false);
    }
  });
  // ---- "which graph shows it": the choices are PICTURES, so the key is checked by reading the drawing
  // itself (where the dots and rays actually are), never its aria-label, which is the bank's own claim.
  const keyPic = (p) => p.choices.find((c) => c.k === p.answer).html; const wrongPics = (p) => p.choices.filter((c) => c.k !== p.answer).map((c) => c.html);
  /** kit.lineGraph: R = 6, 14 px a unit → the two marked points, as grid coordinates */
  const drawnLine = (svg) => [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)].map((d) => [+d[1] / 14 - 6, 6 - +d[2] / 14]);
  /** kit.numberLine: −7 … 7 across 276 px from x = 12 → [{ at, closed, dir }] from the circles and the arrowheads */
  const drawnRays = (svg) => {
    const dots = [...svg.matchAll(/<circle cx="([\d.]+)"[^>]*fill="(#[0-9a-f]+)"/g)].map((d) => ({ at: Math.round(((+d[1] - 12) / 276) * 14 - 7), closed: d[2] === '#1f5fae' }));
    const tips = [...svg.matchAll(/<polygon points="([\d.]+),/g)].map((t) => (+t[1] < 150 ? 'left' : 'right'));
    expect(tips.length).toBe(dots.length); return dots.map((d, i) => ({ ...d, dir: tips[i] }));
  };
  const onRays = (rays, x) => rays.some((r) => (x === r.at ? r.closed : r.dir === 'left' ? x < r.at : x > r.at));
  const pictureChoices = (p) => { expect(p.choices.length).toBe(4); for (const c of p.choices) { expect(c.html).toMatch(/^<svg class="pic[^"]*"[^>]*role="img" aria-label="[^"]+"/); expect(c.html).not.toMatch(/<defs|<marker|\bid="/); expect(c.html).toContain('fill="#fbfbf7"'); } expect(new Set(p.choices.map((c) => c.html)).size).toBe(4); expect(p.tell).not.toContain('<svg'); expect(p.revealCard).toContain('<svg class="pic'); };
  test('which graph shows the line (Q23): only the key\'s drawing is the printed line', () => {
    for (const p of deal(A1, 'whichGraphLine')) {
      pictureChoices(p);
      const rhs = promptOf(p).replace(/\(each grid.*$/, '').replace(/\s/g, '').match(/^y=(-)?(?:\((\d+)\/(\d+)\)|(\d*))x([+-]\d+)$/); const m = (rhs[1] ? -1 : 1) * (rhs[2] ? +rhs[2] / +rhs[3] : rhs[4] === '' ? 1 : +rhs[4]); const b = +rhs[5];
      const is = (svg) => { const pts = drawnLine(svg); expect(pts.length).toBe(2); for (const v of pts) expect(Math.max(Math.abs(v[0]), Math.abs(v[1]))).toBeLessThanOrEqual(6); return pts.every(([x, y]) => Math.abs(y - (m * x + b)) < 1e-9); };
      expect(is(keyPic(p))).toBe(true); for (const w of wrongPics(p)) expect(is(w)).toBe(false);
      // …and the stroke goes through the same two points as the dots
      const ln = keyPic(p).match(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)" stroke="#1f5fae"/).slice(1).map(Number); const g = (x, y) => [x / 14 - 6, 6 - y / 14];
      for (const [x, y] of [g(ln[0], ln[1]), g(ln[2], ln[3])]) expect(Math.abs(y - (m * x + b))).toBeLessThan(0.02);
    }
  });
  test('which graph shows the solution (Q43, Q46): only the key\'s drawing shades the solution set', () => {
    for (const p of deal(A1, 'solveThenGraph')) {
      pictureChoices(p);
      const m = promptOf(p).match(/^(-\d+)\(x ([+-]) (\d+)\) (<|≤|>|≥) (-?\d+)$/); const solves = (x) => cmp[m[4]](+m[1] * (x + (m[2] === '-' ? -1 : 1) * +m[3]), +m[5]);
      const fits = (svg) => { const rays = drawnRays(svg); expect(rays.length).toBe(1); expect(Math.abs(rays[0].at)).toBeLessThanOrEqual(6); for (let x = -9; x <= 9; x += 0.5) if (onRays(rays, x) !== solves(x)) return false; return true; };
      expect(fits(keyPic(p))).toBe(true); for (const w of wrongPics(p)) expect(fits(w)).toBe(false);
    }
    for (const p of deal(A1, 'whichGraphCompound')) {
      pictureChoices(p);
      const parts = promptOf(p).split(/\s+or\s+/).map((s) => s.replace(/\u00a0|&nbsp;/g, '').trim().match(/^(.+) (<|≤|>|≥) (-?\d+)$/)); expect(parts.length).toBe(2);
      const solves = (x) => parts.some((q) => { const [a, b] = linOf(q[1]); return cmp[q[2]](a * x + b, +q[3]); });
      const fits = (svg) => { const rays = drawnRays(svg); expect(rays.length).toBe(2); for (const r of rays) expect(Math.abs(r.at)).toBeLessThanOrEqual(6); for (let x = -9; x <= 9; x += 0.5) if (onRays(rays, x) !== solves(x)) return false; return true; };
      expect(fits(keyPic(p))).toBe(true); for (const w of wrongPics(p)) expect(fits(w)).toBe(false);
    }
  });
  test('Whole Exam is weighted by the practice exam: 5, 8, 6, 7, 13, 11 questions of 50', () => {
    expect(A1.weights).toEqual({ m1: 5, m2: 8, m3: 6, m4: 7, m5: 13, m6: 11 });
  });
});

describe('Geometry Semester 1 — the new templates, re-solved from the question text', () => {
  const clauses = (s) => { const m = plain(s).match(/^If (.+), then (.+)\.$/); return m && [m[1], m[2]]; };
  test('Chapter 1: perimeter on the coordinate plane, the supplement story', () => {
    for (const p of deal(GEO, 'coordPerimeter')) {
      const v = nums(promptOf(p)); const P = [[v[0], v[1]], [v[2], v[3]], [v[4], v[5]]]; const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      expect(d(P[0], P[1]) + d(P[1], P[2]) + d(P[2], P[0])).toBeCloseTo(Number(p.answer), 9);
    }
    for (const p of deal(GEO, 'supplementStory')) {
      const t = promptOf(p); const c = nums(t)[0]; const k = { twice: 2, 'three times': 3, 'four times': 4, 'five times': 5 }[t.match(/than (.+) its/)[1]]; const total = /supplement/.test(t) ? 180 : 90;
      const angle = Number(p.answer); expect(angle).toBe(k * (total - angle) + c); expect(angle).toBeLessThan(total);
    }
  });
  test('Chapter 2: conditionals — if-then form, converse / inverse / contrapositive, hypothesis and conclusion', () => {
    for (const p of deal(GEO, 'relatedConditional')) {
      const [h, c] = clauses(promptOf(p)); const [kh, kc] = clauses(keyText(p)); const kind = askOf(p).match(/the (\w+) of/)[1]; const neg = (s) => / not /.test(s);
      expect(neg(h) || neg(c)).toBe(false);
      if (kind === 'converse') expect([kh, kc]).toEqual([c, h]);
      else { expect(neg(kh) && neg(kc)).toBe(true); const strip = (s) => s.replace(/ (?:do|does|are|is) not /, ' ').split(' ').slice(0, 2).join(' '); expect(strip(kh).split(' ')[0]).toBe((kind === 'inverse' ? h : c).split(' ')[0]); }
      expect(wrongs(p)).not.toContain(keyText(p));
    }
    for (const p of deal(GEO, 'ifThenForm')) { expect(clauses(keyText(p))).toBeTruthy(); expect(keyText(p)).not.toMatch(/ not |if and only if/); }
    for (const p of deal(GEO, 'hypothesisConclusion')) { const [h, c] = clauses(promptOf(p)); expect(keyText(p).toLowerCase()).toBe((/hypothesis/.test(askOf(p)) ? h : c).toLowerCase()); }
    for (const p of deal(GEO, 'syllogism')) { const [a, b] = promptOf(p).split(' ; ').map(clauses); expect(a[1]).toBe(b[0]); expect(clauses(keyText(p))).toEqual([a[0], b[1]]); }
    for (const p of deal(GEO, 'detachment')) { const [cond, fact] = promptOf(p).split(' ; '); expect(clauses(cond)).toBeTruthy(); expect(fact).toBeTruthy(); expect(p.choices.map((c) => plain(c.html))).toContain('No valid conclusion'); }
  });
  test('Chapter 2: patterns, properties of equality, proof reasons', () => {
    for (const p of deal(GEO, 'pattern')) {
      const s = nums(promptOf(p)); expect(s.length).toBe(5); const d = s.slice(1).map((v, i) => v - s[i]); const dd = d.slice(1).map((v, i) => v - d[i]);
      const ratio = s[1] / s[0]; const geometric = s.every((v, i) => i === 0 || v === s[i - 1] * ratio);
      const next = geometric && ratio !== 1 && !dd.every((v) => v === 0) ? s[4] * ratio : s[4] + d[3] + dd[2];
      if (!geometric) expect(new Set(dd).size).toBe(1); // one rule fits: the differences are constant, or grow by a constant
      expect(Number(p.answer)).toBe(next);
    }
    for (const p of deal(GEO, 'equalityProperty')) {
      const t = promptOf(p); const key = keyText(p); let m;
      if ((m = t.match(/^x - (\d+) = (\d+) → x = (\d+)$/))) { expect(+m[2] + +m[1]).toBe(+m[3]); expect(key).toBe('Addition Property of Equality'); }
      else if ((m = t.match(/^x \+ (\d+) = (\d+) → x = (\d+)$/))) { expect(+m[2] - +m[1]).toBe(+m[3]); expect(key).toBe('Subtraction Property of Equality'); }
      else if ((m = t.match(/^x\/(\d+) = (\d+) → x = (\d+)$/))) { expect(+m[2] * +m[1]).toBe(+m[3]); expect(key).toBe('Multiplication Property of Equality'); }
      else if ((m = t.match(/^(\d+)x = (\d+) → x = (\d+)$/))) { expect(+m[2] / +m[1]).toBe(+m[3]); expect(key).toBe('Division Property of Equality'); }
      else if ((m = t.match(/^(\d+)\(x \+ (\d+)\) = \1x \+ (\d+)$/))) { expect(+m[1] * +m[2]).toBe(+m[3]); expect(key).toBe('Distributive Property'); }
      else expect(key).toMatch(/^(Substitution|Symmetric|Reflexive|Transitive) Property of Equality$/);
    }
    for (const p of deal(GEO, 'proofReason', 300)) {
      expect(p.card).toContain('class="pf"'); const w = wrongs(p); const key = keyText(p); expect(key).not.toBe('Given');
      // Substitution and Transitive justify the same kind of step in different books: never one against the other
      if (/^(Substitution|Transitive) Property of Equality$/.test(key)) expect(w.some((x) => /^(Substitution|Transitive) Property of Equality$/.test(x))).toBe(false);
    }
  });
  test('Chapter 5: the largest angle, and what else a criterion needs', () => {
    for (const p of deal(GEO, 'largestAngle')) {
      const e = [...promptOf(p).matchAll(/\(([^()]+)\)°/g)].map((m) => linOf(m[1])); expect(e.length).toBe(3);
      const x = (180 - e.reduce((s, [, b]) => s + b, 0)) / e.reduce((s, [a]) => s + a, 0); expect(Number.isInteger(x)).toBe(true);
      const ang = e.map(([a, b]) => a * x + b); for (const v of ang) expect(v).toBeGreaterThan(0);
      expect(Number(p.answer)).toBe(/LARGEST/.test(askOf(p)) ? Math.max(...ang) : Math.min(...ang)); expect(new Set(ang).size).toBe(3);
    }
    for (const p of deal(GEO, 'whatElse')) {
      const crit = askOf(p).match(/by (\w+)\?/)[1]; const parts = [...promptOf(p).replace('Given: ', '').replace(/\.$/, '').split(' and '), keyText(p)].map((s) => s.split(' ≅ ')[0]);
      const sides = parts.filter((s) => !s.startsWith('∠')); const angles = parts.filter((s) => s.startsWith('∠')).map((s) => s.slice(1));
      expect(new Set(parts).size).toBe(3);
      if (crit === 'SAS') { expect(sides.length).toBe(2); const shared = [...sides[0]].filter((v) => sides[1].includes(v)); expect(shared).toEqual(angles); }
      else { expect(angles.length).toBe(2); expect(sides.length).toBe(1); const between = angles.every((v) => sides[0].includes(v)); expect(between).toBe(crit === 'ASA'); }
    }
  });
});

describe('Geometry Semester 1 — pictures for choices, checked against the drawings themselves', () => {
  test('which diagram shades the angle pair: the two wedges really are that pair', () => {
    for (const p of deal(GEO, 'whichDiagramPair')) {
      picChoices(p); const asked = askOf(p).match(/pair of (.+)\?/)[1].toLowerCase();
      const kindOf = (svg) => {
        const lines = [...svg.matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"/g)].map((m) => m.slice(1).map(Number)); const flat = lines.filter((l) => l[1] === l[3]); const tr = lines.find((l) => l[1] !== l[3]); expect(flat.length).toBe(2);
        const cross = flat.map((l) => { const t = (l[1] - tr[1]) / (tr[3] - tr[1]); return [tr[0] + t * (tr[2] - tr[0]), l[1]]; }).sort((u, v) => u[1] - v[1]); // upper crossing first
        const up = tr[1] < tr[3] ? [tr[0] - tr[2], tr[1] - tr[3]] : [tr[2] - tr[0], tr[3] - tr[1]]; // the transversal's direction, pointing up the page
        const wedges = [...svg.matchAll(/<polygon points="([^"]+)"/g)].map((m) => m[1].split(' ').map((q) => q.split(',').map(Number))); expect(wedges.length).toBe(2);
        const where = wedges.map((w) => {
          const c = w.slice(1).reduce((t, v) => [t[0] + v[0] / (w.length - 1), t[1] + v[1] / (w.length - 1)], [0, 0]); const at = Math.abs(c[1] - cross[0][1]) < Math.abs(c[1] - cross[1][1]) ? 0 : 1; const P = cross[at];
          return { at, above: c[1] < P[1], left: up[0] * (c[1] - P[1]) - up[1] * (c[0] - P[0]) < 0 };
        });
        const [a, b] = where; const interior = (w) => (w.at === 0 ? !w.above : w.above);
        if (a.at === b.at) return a.above !== b.above && a.left !== b.left ? 'vertical angles' : 'a linear pair';
        if (a.above === b.above && a.left === b.left) return 'corresponding angles';
        if (interior(a) && interior(b)) return a.left === b.left ? 'consecutive interior angles' : 'alternate interior angles';
        if (!interior(a) && !interior(b) && a.left !== b.left) return 'alternate exterior angles';
        return 'none';
      };
      expect(kindOf(picKey(p))).toBe(asked); for (const w of picWrongs(p)) { expect(kindOf(w)).not.toBe(asked); expect(kindOf(w)).not.toBe('none'); }
    }
  });
  test('which graph shows the transformation: only the key\'s image is the named move of the printed triangle', () => {
    const RULE = [[/reflection in the x-axis/, ([x, y]) => [x, -y]], [/reflection in the y-axis/, ([x, y]) => [-x, y]], [/180° rotation/, ([x, y]) => [-x, -y]], [/90° counterclockwise/, ([x, y]) => [-y, x]], [/90° clockwise/, ([x, y]) => [y, -x]],
      [/\(x - 6, y\)/, ([x, y]) => [x - 6, y]], [/\(x, y - 6\)/, ([x, y]) => [x, y - 6]]];
    for (const p of deal(GEO, 'whichGraphTransformation')) {
      picChoices(p); const n = nums(promptOf(p).replace(/\(each.*$/, '')); const ABC = [[n[0], n[1]], [n[2], n[3]], [n[4], n[5]]]; const f = RULE.find(([re]) => re.test(askOf(p)))[1]; const want = JSON.stringify(ABC.map(f));
      for (const c of p.choices) { const [pre, img] = drawnPolys(c.html, 6, 14); expect(pre).toEqual(ABC); for (const v of img) expect(Math.max(Math.abs(v[0]), Math.abs(v[1]))).toBeLessThanOrEqual(6); }
      expect(JSON.stringify(drawnPolys(picKey(p), 6, 14)[1])).toBe(want); for (const w of picWrongs(p)) expect(JSON.stringify(drawnPolys(w, 6, 14)[1])).not.toBe(want);
      // the named corners too: no wrong picture is the right triangle with its letters moved
      const sorted = (pts) => JSON.stringify([...pts].sort((u, v) => u[0] - v[0] || u[1] - v[1])); for (const w of picWrongs(p)) expect(sorted(drawnPolys(w, 6, 14)[1])).not.toBe(sorted(ABC.map(f)));
    }
  });
  test('which triangle is the named kind: classified from the drawn triangle, and its labels tell the truth about it', () => {
    const angleAt = (P, i) => { const u = [P[(i + 1) % 3][0] - P[i][0], P[(i + 1) % 3][1] - P[i][1]]; const v = [P[(i + 2) % 3][0] - P[i][0], P[(i + 2) % 3][1] - P[i][1]]; return (Math.acos((u[0] * v[0] + u[1] * v[1]) / (Math.hypot(...u) * Math.hypot(...v))) * 180) / Math.PI; };
    const kindOf = (svg) => {
      const P = svg.match(/<polygon points="([^"]+)"/)[1].split(' ').map((q) => q.split(',').map(Number)); const ang = [0, 1, 2].map((i) => angleAt(P, i)); expect(ang.reduce((x, y) => x + y)).toBeCloseTo(180, 4);
      const labels = [...svg.matchAll(/>(\d+)°<\/text>/g)].map((m) => +m[1]).sort((x, y) => x - y); expect(labels.length).toBe(3);
      // each measure is written AT the corner that really has it: on that corner's own bisector (a narrow corner's
      // number sits well inside, so "nearest corner" would be the wrong test), and right to within a degree
      const unit = (u, v) => { const d = Math.hypot(v[0] - u[0], v[1] - u[1]); return [(v[0] - u[0]) / d, (v[1] - u[1]) / d]; };
      for (const m of svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>(\d+)°<\/text>/g)) {
        const L = [+m[1], +m[2] - 4]; // the text's baseline is dropped 4 px to centre it
        const off = [0, 1, 2].map((k) => { const a1 = unit(P[k], P[(k + 1) % 3]); const a2 = unit(P[k], P[(k + 2) % 3]); const b = unit([0, 0], [a1[0] + a2[0], a1[1] + a2[1]]); const w = [L[0] - P[k][0], L[1] - P[k][1]]; return w[0] * b[0] + w[1] * b[1] > 0 ? Math.abs(w[0] * b[1] - w[1] * b[0]) : 999; });
        const k = off.indexOf(Math.min(...off)); expect(off[k]).toBeLessThan(0.6); expect(Math.abs(ang[k] - +m[3])).toBeLessThan(1.2);
        // …and inside the triangle, not across an edge
        const side = (u, v) => (v[0] - u[0]) * (L[1] - u[1]) - (v[1] - u[1]) * (L[0] - u[0]); const sg = [0, 1, 2].map((q) => Math.sign(side(P[q], P[(q + 1) % 3]))); expect(new Set(sg).size).toBe(1);
      }
      const r = ang.map(Math.round); const big = Math.max(...labels); const same = new Set(labels).size;
      const ticks = (svg.match(/<line /g) || []).length; expect(ticks).toBe(same === 3 ? 0 : same === 2 ? 2 : 3); expect(/<polyline/.test(svg)).toBe(big === 90);
      for (const v of P) { expect(v[0]).toBeGreaterThanOrEqual(8); expect(v[0]).toBeLessThanOrEqual(162); expect(v[1]).toBeGreaterThanOrEqual(8); expect(v[1]).toBeLessThanOrEqual(124); }
      expect(Math.max(...r)).toBeGreaterThan(0);
      return same === 1 ? 'equilateral' : `${big === 90 ? 'right' : big > 90 ? 'obtuse' : 'acute'} ${same === 3 ? 'scalene' : 'isosceles'}`;
    };
    for (const p of deal(GEO, 'whichTriangle', 300)) { picChoices(p); const asked = askOf(p).match(/is (.+)\?/)[1].toLowerCase(); expect(kindOf(picKey(p))).toBe(asked); for (const w of picWrongs(p)) expect(kindOf(w)).not.toBe(asked); }
  });
});

describe('Algebra 2 Semester 1 — pictures for choices, checked against the drawings themselves', () => {
  test('which graph shows the parent function: only the key\'s curve lies on it', () => {
    const F = { x: (x) => x, 'x^2': (x) => x * x, 'x^3': (x) => x ** 3, '√x': (x) => Math.sqrt(x), '∛x': (x) => Math.cbrt(x), '|x|': (x) => Math.abs(x), '1/x': (x) => 1 / x };
    const seen = new Set();
    for (const p of deal(A2, 'whichGraphParent', 300)) {
      picChoices(p); const eq = promptOf(p).match(/^y = (\S+)/)[1]; const f = F[eq]; expect(f).toBeTruthy(); seen.add(eq);
      expect(onCurve(picKey(p), f, 5, 16)).toBeGreaterThan(0.97); for (const w of picWrongs(p)) expect(onCurve(w, f, 5, 16)).toBeLessThan(0.6);
      // the marked points are on the curve, and on the lattice
      for (const d of [...picKey(p).matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)]) { const x = +d[1] / 16 - 5; const y = 5 - +d[2] / 16; expect(Number.isInteger(x) && Number.isInteger(y)).toBe(true); expect(f(x)).toBeCloseTo(y, 9); }
    }
    expect(seen.size).toBe(Object.keys(F).length);
  });
  test('which graph shows the parabola: only the key has the printed vertex and opens the printed way', () => {
    for (const p of deal(A2, 'whichGraphParabola')) {
      picChoices(p); const m = promptOf(p).match(/^g\(x\) = (-)?\(x ([+-]) (\d+)\)\^2 ([+-]) (\d+)/); const a = m[1] ? -1 : 1; const h = (m[2] === '-' ? 1 : -1) * +m[3]; const k = (m[4] === '-' ? -1 : 1) * +m[5];
      const f = (x) => a * (x - h) ** 2 + k;
      expect(onCurve(picKey(p), f, 6, 14)).toBeGreaterThan(0.97); for (const w of picWrongs(p)) expect(onCurve(w, f, 6, 14)).toBeLessThan(0.6);
      const dots = [...picKey(p).matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)"/g)].map((d) => [+d[1] / 14 - 6, 6 - +d[2] / 14]); expect(dots[0]).toEqual([h, k]); for (const [x, y] of dots) expect(f(x)).toBeCloseTo(y, 9);
    }
  });
});

describe('Algebra 2 Semester 1 — the new templates, re-solved from the question text', () => {
  const FACTOR = ['factorTrinomial', 'factorLeading', 'gcfTrinomial', 'differenceOfSquares', 'cubes', 'gcfThenSquares', 'grouping', 'quadraticForm'];
  test.each(FACTOR)('%s: the key multiplies back to the printed polynomial, and is factored completely', (id) => {
    for (const p of deal(A2, id)) {
      const want = polyOf(promptOf(p)); const key = keyText(p); expect(expand(key)).toEqual(want);
      // completely: no factor still has a common factor, a difference of squares, or integer roots left in a quadratic
      for (const m of key.replace(/\s/g, '').matchAll(/\(([^()]*)\)/g)) {
        const f = polyOf(m[1]); expect(gcdAll(f)).toBe(1);
        if (f.length === 3) { const disc = f[1] * f[1] - 4 * f[2] * f[0]; expect(disc >= 0 && Number.isInteger(Math.sqrt(disc))).toBe(false); }
      }
      // a wrong choice either multiplies to something else or is the right product left unfinished
      for (const w of wrongs(p)) {
        if (JSON.stringify(expand(w)) !== JSON.stringify(want)) continue;
        const unfinished = [...w.replace(/\s/g, '').matchAll(/\(([^()]*)\)/g)].some((m) => { const f = polyOf(m[1]); const disc = f.length === 3 ? f[1] * f[1] - 4 * f[2] * f[0] : -1; return gcdAll(f) > 1 || (disc >= 0 && Number.isInteger(Math.sqrt(disc))); }) || gcdAll(polyOf(w.replace(/\s/g, '').match(/\(([^()]*)\)/)[1])) > 1 || (/^x\(/.test(w.replace(/\s/g, '')));
        expect(unfinished).toBe(true);
      }
    }
  });
  test('which is prime: only the key has no integer factoring', () => {
    const factors = (s) => { const f = polyOf(s); const disc = f[1] * f[1] - 4 * f[2] * f[0]; return gcdAll(f) > 1 || (disc >= 0 && Number.isInteger(Math.sqrt(disc))); };
    for (const p of deal(A2, 'whichIsPrime')) { expect(factors(keyText(p))).toBe(false); for (const w of wrongs(p)) expect(factors(w)).toBe(true); }
  });
  test('which method: the name fits the printed polynomial', () => {
    for (const p of deal(A2, 'factoringMethod')) {
      const f = polyOf(promptOf(p)); const key = keyText(p); const terms = f.filter(Boolean).length; const cube = (n) => Number.isInteger(Math.round(Math.cbrt(Math.abs(n)))) && Math.round(Math.cbrt(Math.abs(n))) ** 3 === Math.abs(n);
      if (key === 'difference of squares') { expect(f.length).toBe(3); expect(terms).toBe(2); expect(f[0]).toBeLessThan(0); expect(Number.isInteger(Math.sqrt(-f[0]))).toBe(true); }
      else if (/cubes/.test(key)) { expect(f.length).toBe(4); expect(terms).toBe(2); expect(cube(f[0])).toBe(true); expect(f[0] > 0).toBe(key === 'sum of cubes'); }
      else if (key === 'grouping') { expect(terms).toBe(4); expect(f[3] * f[0]).toBe(f[2] * f[1]); }
      else { expect(key).toBe('GCF first, then a trinomial'); expect(gcdAll(f)).toBeGreaterThan(1); expect(terms).toBe(3); }
    }
  });
  test('the stories: the largest fenced area, the kicked ball\'s model', () => {
    for (const p of deal(A2, 'maxArea')) { const [F] = nums(promptOf(p)); let best = 0; for (let x = 0; x <= F / 2; x += 0.25) best = Math.max(best, x * (F - 2 * x)); expect(Number(p.answer)).toBe(best); }
    for (const p of deal(A2, 'kickModel')) {
      const [H, Tm] = nums(promptOf(p)); const h = (s, t) => { const m = s.match(/^h = (-?\d+)\(t ([+-]) ([\d.]+)\)\^2 \+ ([\d.]+)$/); return +m[1] * (t + (m[2] === '-' ? -1 : 1) * +m[3]) ** 2 + +m[4]; };
      const fits = (s) => Math.abs(h(s, 0)) < 1e-9 && Math.abs(h(s, Tm) - H) < 1e-9 && h(s, Tm + 1) < H;
      expect(fits(keyText(p))).toBe(true); for (const w of wrongs(p)) expect(fits(w)).toBe(false);
    }
  });
});
