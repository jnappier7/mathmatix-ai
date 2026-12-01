/**
 * Shared kit for the Test Prep banks (utils/liveDrill/prep/*): seeded picks, multiple-choice
 * assembly, the card markup the live pages already render, and the plain-SVG figures.
 *
 * A Test Prep bank is a native drill (engine.js DRILLS[*].native): `makePlay(book, recentIds,
 * rand)` returns one play in the engine's normalized shape. Every template is a function of `rand`
 * alone, so play n of a game is still a pure function of (seed, n). Templates return either
 *   { choices: [html, …], answer: index }   — multiple choice (the kit shuffles and letters them), or
 *   { typed: integer, neg?: true }          — a typed number on the phone's pad.
 */
const M = '−'; // display minus
const num = (n) => (n < 0 ? `${M}${-n}` : String(n));
const par = (n) => (n < 0 ? `(${num(n)})` : String(n));
const int = (rand, lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = (rand, xs) => xs[Math.floor(rand() * xs.length)];
function shuffle(rand, xs) {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
/** Distinct items from `xs`, `n` of them, in random order. */
const sample = (rand, xs, n) => shuffle(rand, xs).slice(0, n);

/**
 * What a choice SAYS, for telling two choices apart. A product of factors reads the same in any
 * order — (m + 1)(m − 9) and (m − 9)(m + 1) are one answer, and offering both made a correct
 * pick a miss — so the factors are sorted (a squared factor counts twice). Anything else is
 * compared as written.
 */
function choiceKey(html) {
  const s = String(html).replace(/\s+/g, ' ').trim();
  const m = s.match(/^([^()]*?)((?:\([^()]+\)(?:<sup>2<\/sup>)?)+)$/);
  if (!m || !/^(?:−|-)?\d*$/.test(m[1])) return s;
  const factors = [];
  for (const f of m[2].match(/\([^()]+\)(?:<sup>2<\/sup>)?/g)) {
    const base = f.replace(/<sup>2<\/sup>$/, '');
    factors.push(base); if (base !== f) factors.push(base);
  }
  return `${m[1]}${factors.sort().join('')}`;
}
/** Right answer first, then up to three wrongs that don't say the same thing as it or each other. */
function mc(rand, ans, wrongs) {
  const seen = new Set([choiceKey(ans)]); const pool = [];
  for (const w of wrongs) { const k = choiceKey(w); if (!seen.has(k)) { seen.add(k); pool.push(w); } }
  return { choices: [ans, ...sample(rand, pool, 3)], answer: 0 };
}

/** "+ 3", "− 3", "" — for writing mx + b with the right sign. */
const signed = (n) => (n === 0 ? '' : n < 0 ? ` ${M} ${-n}` : ` + ${n}`);
/** "3x", "−x", "x" */
const coef = (m, v = 'x') => (m === 1 ? v : m === -1 ? `${M}${v}` : `${num(m)}${v}`);
/** Slope as text: an integer, or a reduced fraction "−3/4". */
function frac(p, q) {
  if (q < 0) { p = -p; q = -q; }
  const g = gcd(Math.abs(p), q);
  p /= g; q /= g;
  return q === 1 ? num(p) : `${p < 0 ? M : ''}${Math.abs(p)}/${q}`;
}
function gcd(a, b) { return b ? gcd(b, a % b) : a || 1; }
/** y = mx + b with a fractional slope (p/q) and integer b. */
function slopeIntercept(p, q, b) {
  const m = frac(p, q);
  // a fraction slope in parentheses: "(1/4)x", never "1/4x" (which reads as 1 over 4x)
  const paren = (s) => (s.includes('/') ? (s.startsWith(M) ? `${M}(${s.slice(1)})` : `(${s})`) : s);
  const mx = m === '0' ? '' : m === '1' ? 'x' : m === `${M}1` ? `${M}x` : `${paren(m)}x`;
  if (!mx) return `y = ${num(b)}`;
  return `y = ${mx}${signed(b)}`;
}

// ---------------------------------------------------------------- cards

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function posed(ask, prompt, fig, shown) {
  // "Use the graph." is the instruction, not the question: the question gets the big type.
  if (/^Use the /.test(prompt)) [ask, prompt] = [prompt, ask];
  // A label is a few words in small caps; a whole sentence of story in caps is hard to read.
  const story = String(ask).replace(/<[^>]*>/g, '').length > 48 ? ' story' : '';
  return `${fig ? `<div class="fig">${fig}</div>` : ''}<div class="card-body"><div class="posed"><p class="posed-ask${story}">${ask}</p><div class="posed-q">${prompt}</div>${shown != null ? `<div class="posed-ans">${shown}</div>` : ''}</div></div>`;
}
/** A two-column proof with the step in question highlighted; `rows` are [statement, reason]. */
function proof(ask, given, rows, at, fig, shownReason) {
  const tr = rows.map(([s, r], i) => {
    if (i < at) return `<tr><td class="n">${i + 1}</td><td class="s">${s}</td><td class="r">${r}</td></tr>`;
    if (i === at) return `<tr class="now"><td class="n">${i + 1}</td><td class="s">${s}</td><td class="r">${shownReason != null ? `<span class="q ok">${shownReason}</span>` : '<span class="q">?</span>'}</td></tr>`;
    return '';
  }).join('');
  const table = `<table class="pf"><thead><tr><th></th><th>Statements</th><th>Reasons</th></tr></thead><tbody>${tr}</tbody></table>`;
  // A label is a few words in small caps; a whole sentence of story in caps is hard to read.
  const story = String(ask).replace(/<[^>]*>/g, '').length > 48 ? ' story' : '';
  return `${fig ? `<div class="fig">${fig}</div>` : ''}<div class="card-body"><div class="posed"><p class="posed-ask${story}">${ask}</p><div class="posed-q prove">${given}</div></div>${table}</div>`;
}

/**
 * Turn a template's result into the engine's play. `t` = { id, ask, prompt, fig?, choices?/answer?,
 * fixed?, typed?, neg?, tell, proof? }.
 */
function finish(t, book, books, rand) {
  const head = t.ask;
  const text = String(t.prompt || '').replace(/<svg[\s\S]*?<\/svg>/gi, '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const summary = text ? `<span class="pa">${t.ask}</span> ${text.slice(0, 140)}` : `<span class="pa solo">${t.ask}</span>`;
  const base = { id: t.id, playbook: book, playbookName: books[book].name, head, summary };
  let card; let revealCard; let answerHtml;
  if (t.typed != null) {
    answerHtml = num(t.typed);
    card = t.proof ? proof(t.ask, t.prompt, t.proof.rows, t.proof.at, t.fig) : posed(t.ask, t.prompt, t.fig);
    revealCard = t.proof ? proof(t.ask, t.prompt, t.proof.rows, t.proof.at, t.fig, answerHtml) : posed(t.ask, t.prompt, t.fig, answerHtml);
    return { ...base, card, choices: [], input: 'number', ...(t.neg ? { neg: true } : {}), answer: String(t.typed),
      answerHtml, tell: `<b>${answerHtml}</b> &mdash; ${t.tell}`, revealCard };
  }
  const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
  // `fixed`: the choices stay in the order given, every play (a fluency game's buttons never move)
  const mapped = t.choices.map((html, i) => ({ html, right: i === t.answer }));
  const order = t.fixed ? mapped : shuffle(rand, mapped);
  const choices = order.map((c, i) => ({ k: keys[i], html: c.html }));
  const answer = keys[order.findIndex((c) => c.right)];
  answerHtml = t.choices[t.answer];
  card = t.proof ? proof(t.ask, t.prompt, t.proof.rows, t.proof.at, t.fig) : posed(t.ask, t.prompt, t.fig);
  revealCard = t.proof ? proof(t.ask, t.prompt, t.proof.rows, t.proof.at, t.fig, answerHtml) : posed(t.ask, t.prompt, t.fig, answerHtml);
  // picture choices: the tell leads with the answer in WORDS (`say`); the picture itself is still the reveal
  return { ...base, card, choices, answer, answerHtml, tell: `<b>${t.say != null ? t.say : answerHtml}</b> &mdash; ${t.tell}`, revealCard };
}

/**
 * The makePlay every prep bank exports: pick a template from the playbook (avoiding the last few
 * dealt, so the same kind of question doesn't come twice in a row), run it, and finish it. `book`
 * may be a list of book keys — a numbered section that several books cover pools their templates.
 */
function makeBank(BOOKS, TEMPLATES) {
  function makePlay(book, recentIds, rand) {
    // one book, or a list of them (a numbered section that several books cover — engine.js listSections)
    const keys = (Array.isArray(book) ? book : [book]).filter((k) => BOOKS[k]);
    const all = !keys.length || keys.includes('all');
    const pool = Object.entries(TEMPLATES).filter(([, t]) => all || keys.includes(t.book));
    const fresh = pool.filter(([id]) => !(recentIds || []).includes(id));
    const [id, tpl] = pick(rand, fresh.length ? fresh : pool);
    // A template can (rarely) land on two choices that say the same thing; deal it again.
    const dup = (t) => t.choices && new Set(t.choices.map(choiceKey)).size < t.choices.length;
    let t = tpl.make(rand);
    for (let i = 0; i < 25 && dup(t); i++) t = tpl.make(rand);
    return finish({ id, ...t }, tpl.book, BOOKS, rand);
  }
  return { BOOKS, TEMPLATES, makePlay };
}

// ---------------------------------------------------------------- pictures as choices

/**
 * "Which graph shows it?" — a choice may be a picture. A choice's html is dropped as-is into the
 * answer button, the reveal, the review list and the projector's tally, all of which sit on the
 * dark board; so a picture choice is a SELF-CONTAINED svg: its own white ground, its own size
 * (`width` + max-width, so it shrinks inside a narrow button), no <marker>/<defs> ids (a page shows
 * the same picture several times, and a hidden first copy would take the ids with it), and an
 * aria-label that says what is drawn — the words a screen reader, the tests and the play-by-play
 * get instead. A template with picture choices also returns `say`: the right answer in words, which
 * leads the tell where the picture itself would not read.
 */
const PIC = { ink: '#14212a', grid: '#d7dee3', line: '#1f5fae' };
// `sq`: a square picture — four of them stay two-up on a phone (live-drill.css), where four stacked would push
// the last choice off the screen. The font is set here: the answer button's display face has a slashed zero.
const picture = (w, h, width, label, inner, cls = '') => `<svg class="pic${cls}" viewBox="0 0 ${w} ${h}" width="${width}" style="display:block;max-width:100%;height:auto" font-family="Helvetica, Arial, sans-serif" role="img" aria-label="${esc(label)}"><rect width="${w}" height="${h}" rx="6" fill="#fbfbf7"/>${inner}</svg>`;

/** A small coordinate grid, one square a unit, with whatever `draw({ X, Y, R, f1 })` puts on it. */
function gridPic(label, draw, { R = 6, u = 14, width = 150 } = {}) {
  const W = 2 * R * u; const X = (x) => (x + R) * u; const Y = (y) => (R - y) * u; const f1 = (v) => v.toFixed(1);
  let g = '';
  for (let i = -R; i <= R; i++) g += `<line x1="${X(i)}" y1="0" x2="${X(i)}" y2="${W}" stroke="${PIC.grid}" stroke-width="1"/><line x1="0" y1="${Y(i)}" x2="${W}" y2="${Y(i)}" stroke="${PIC.grid}" stroke-width="1"/>`;
  g += `<line x1="0" y1="${Y(0)}" x2="${W}" y2="${Y(0)}" stroke="${PIC.ink}" stroke-width="1.6"/><line x1="${X(0)}" y1="0" x2="${X(0)}" y2="${W}" stroke="${PIC.ink}" stroke-width="1.6"/>`;
  g += `<text x="${W - 4}" y="${Y(0) - 4}" font-size="11" font-style="italic" text-anchor="end" fill="${PIC.ink}">x</text><text x="${X(0) + 5}" y="11" font-size="11" font-style="italic" fill="${PIC.ink}">y</text>`;
  return picture(W, W, width, label, g + draw({ X, Y, R, f1 }), ' sq');
}

/** The line through (0, b) with slope p/q (q > 0), two lattice points marked. */
function lineGraph(p, q, b, opts = {}) {
  const m = p / q;
  return gridPic(`a line through (0, ${num(b)}) and (${num(q)}, ${num(b + p)})`, ({ X, Y, R, f1 }) => {
    const ends = [-R, R].map((x) => { const y = m * x + b; if (Math.abs(y) <= R) return [x, y]; const yy = y > R ? R : -R; return [(yy - b) / m, yy]; });
    return `<line x1="${f1(X(ends[0][0]))}" y1="${f1(Y(ends[0][1]))}" x2="${f1(X(ends[1][0]))}" y2="${f1(Y(ends[1][1]))}" stroke="${PIC.line}" stroke-width="2.6" stroke-linecap="round"/>`
      + `<circle cx="${X(0)}" cy="${Y(b)}" r="3.6" fill="${PIC.line}"/><circle cx="${X(q)}" cy="${Y(b + p)}" r="3.6" fill="${PIC.line}"/>`;
  }, opts);
}

/**
 * The curve y = f(x), sampled and cut where it leaves the window (so 1/x is two pieces), with `dots`
 * ([[x, y], …]) marked — a vertex, an endpoint, the points a student checks.
 */
function curveGraph(f, label, { dots = [], from, to, ...opts } = {}) {
  return gridPic(label, ({ X, Y, R, f1 }) => {
    const runs = []; let run = [];
    for (let x = from != null ? from : -R; x <= (to != null ? to : R) + 1e-9; x += 0.05) {
      const y = f(x);
      if (Number.isFinite(y) && Math.abs(y) <= R + 0.01) run.push(`${f1(X(x))},${f1(Y(y))}`); else if (run.length) { runs.push(run); run = []; }
    }
    if (run.length) runs.push(run);
    return runs.filter((r) => r.length > 1).map((r) => `<polyline points="${r.join(' ')}" fill="none" stroke="${PIC.line}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`).join('')
      + dots.map(([x, y]) => `<circle cx="${f1(X(x))}" cy="${f1(Y(y))}" r="3.6" fill="${PIC.line}"/>`).join('');
  }, { R: 5, u: 16, ...opts });
}

/**
 * Figures on the grid: `shapes` = [{ pts: [[x, y], …], names: ['A', …], image }]. A pre-image is drawn
 * in ink, an image (`image: true`) in the accent — the way the book prints a transformation.
 */
function shapeGraph(shapes, label, opts = {}) {
  return gridPic(label, ({ X, Y, f1 }) => shapes.map((s) => {
    const col = s.image ? '#c0392b' : PIC.ink; const cx = s.pts.reduce((t, v) => t + v[0], 0) / s.pts.length; const cy = s.pts.reduce((t, v) => t + v[1], 0) / s.pts.length;
    const names = (s.names || []).map((n, i) => { const [x, y] = s.pts[i]; const d = Math.hypot(x - cx, y - cy) || 1; return `<text x="${f1(X(x + (0.75 * (x - cx)) / d))}" y="${f1(Y(y + (0.75 * (y - cy)) / d) + 4)}" font-size="11" font-weight="700" text-anchor="middle" fill="${col}">${n}</text>`; }).join('');
    return `<polygon points="${s.pts.map(([x, y]) => `${f1(X(x))},${f1(Y(y))}`).join(' ')}" fill="${col}" fill-opacity="0.14" stroke="${col}" stroke-width="2.2" stroke-linejoin="round"/>${names}`;
  }).join(''), opts);
}

/**
 * A triangle with its three angle measures written in, a tick on each of two (or three) congruent
 * sides and a square in a right angle — what a "classify the triangle" figure shows. `angles` are the
 * measures at the bottom-left, bottom-right and top vertices; they must add to 180.
 */
function triangleFig(angles, label, { width = 150 } = {}) {
  const [a, b] = angles; const rad = (d) => (d * Math.PI) / 180; const f1 = (v) => v.toFixed(1);
  // bottom-left at the origin, bottom-right at (1, 0); the top where the two base angles' rays meet
  const cx0 = Math.tan(rad(b)) / (Math.tan(rad(a)) + Math.tan(rad(b))); const raw = [[0, 0], [1, 0], a === 90 ? [0, Math.tan(rad(b))] : b === 90 ? [1, Math.tan(rad(a))] : [cx0, cx0 * Math.tan(rad(a))]];
  const xs = raw.map((v) => v[0]); const ys = raw.map((v) => v[1]); const W = 170; const H = 132; const pad = 20;
  const k = Math.min((W - 2 * pad) / (Math.max(...xs) - Math.min(...xs)), (H - 2 * pad) / (Math.max(...ys) - Math.min(...ys)));
  const ox = (W - k * (Math.max(...xs) + Math.min(...xs))) / 2; const P = raw.map(([x, y]) => [ox + k * x, H - pad - k * y]);
  const unit = (u, v) => { const d = Math.hypot(v[0] - u[0], v[1] - u[1]); return [(v[0] - u[0]) / d, (v[1] - u[1]) / d]; };
  let g = `<polygon points="${P.map((v) => `${f1(v[0])},${f1(v[1])}`).join(' ')}" fill="${PIC.line}" fill-opacity="0.08" stroke="${PIC.ink}" stroke-width="2.2" stroke-linejoin="round"/>`;
  angles.forEach((deg, i) => {
    const v = P[i]; const u1 = unit(v, P[(i + 1) % 3]); const u2 = unit(v, P[(i + 2) % 3]); const bis = unit([0, 0], [u1[0] + u2[0], u1[1] + u2[1]]);
    if (deg === 90) { const s = 9; g += `<polyline points="${f1(v[0] + s * u1[0])},${f1(v[1] + s * u1[1])} ${f1(v[0] + s * (u1[0] + u2[0]))},${f1(v[1] + s * (u1[1] + u2[1]))} ${f1(v[0] + s * u2[0])},${f1(v[1] + s * u2[1])}" fill="none" stroke="${PIC.ink}" stroke-width="1.4"/>`; }
    const r = deg <= 30 ? 42 : deg <= 45 ? 32 : deg === 90 ? 26 : 22; // a narrow corner has no room near its point: the number sits further in
    g += `<text x="${f1(v[0] + r * bis[0])}" y="${f1(v[1] + r * bis[1] + 4)}" font-size="10.5" text-anchor="middle" fill="${PIC.ink}">${deg}°</text>`;
  });
  // congruent sides lie across from congruent angles: one tick on each side whose opposite angle is repeated
  angles.forEach((deg, i) => {
    if (angles.filter((d) => d === deg).length < 2) return;
    const p = P[(i + 1) % 3]; const q = P[(i + 2) % 3]; const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; const u = unit(p, q); const n = [-u[1], u[0]];
    g += `<line x1="${f1(m[0] - 5 * n[0])}" y1="${f1(m[1] - 5 * n[1])}" x2="${f1(m[0] + 5 * n[0])}" y2="${f1(m[1] + 5 * n[1])}" stroke="${PIC.ink}" stroke-width="1.6"/>`;
  });
  return picture(W, H, width, label, g, ' sq');
}

/**
 * Two parallel lines cut by a transversal, with the angles in `marked` shaded. Angles are numbered the
 * way the book does: 1 2 / 3 4 around the upper crossing (upper-left, upper-right, lower-left,
 * lower-right) and 5 6 / 7 8 around the lower one.
 */
function transversalFig(marked, label, { width = 150 } = {}) {
  const W = 170; const H = 140; const f1 = (v) => v.toFixed(1); const top = [102, 44]; const bot = [72, 98]; // the two crossings
  const d = [(top[0] - bot[0]) / Math.hypot(top[0] - bot[0], top[1] - bot[1]), (top[1] - bot[1]) / Math.hypot(top[0] - bot[0], top[1] - bot[1])]; // up the transversal
  const ext = (p, t) => [p[0] + t * d[0], p[1] + t * d[1]]; const a = ext(top, 38); const z = ext(bot, -36);
  let g = '';
  for (const n of marked) {
    const P = n <= 4 ? top : bot; const pos = (n - 1) % 4; const left = pos % 2 === 0; const up = pos < 2;
    const r1 = Math.atan2(0, left ? -1 : 1); const r2 = Math.atan2(up ? d[1] : -d[1], up ? d[0] : -d[0]);
    let sweep = r2 - r1; while (sweep > Math.PI) sweep -= 2 * Math.PI; while (sweep < -Math.PI) sweep += 2 * Math.PI;
    const fan = [P]; for (let i = 0; i <= 10; i++) { const t = r1 + (sweep * i) / 10; fan.push([P[0] + 19 * Math.cos(t), P[1] + 19 * Math.sin(t)]); }
    g += `<polygon points="${fan.map((v) => `${f1(v[0])},${f1(v[1])}`).join(' ')}" fill="#e0a52b" fill-opacity="0.85"/>`;
  }
  g += `<line x1="14" y1="${top[1]}" x2="${W - 14}" y2="${top[1]}" stroke="${PIC.ink}" stroke-width="2.2"/><line x1="14" y1="${bot[1]}" x2="${W - 14}" y2="${bot[1]}" stroke="${PIC.ink}" stroke-width="2.2"/>`;
  g += `<line x1="${f1(a[0])}" y1="${f1(a[1])}" x2="${f1(z[0])}" y2="${f1(z[1])}" stroke="${PIC.ink}" stroke-width="2.2"/>`;
  return picture(W, H, width, label, g, ' sq');
}

/**
 * A number line from −7 to 7 with rays and/or one segment on it. `marks`: [{ at, closed, dir }] with
 * dir 'left' | 'right' (a ray), or a single { from, to, closedFrom, closedTo } (the strip between).
 */
function numberLine(marks, { lo = -7, hi = 7, width = 250 } = {}) {
  const W = 300; const H = 56; const y = 19; const X = (v) => 12 + ((v - lo) / (hi - lo)) * (W - 24);
  // An answer button is narrow, and thirteen numbers under a 150-px line are unreadable: every unit gets a
  // tick, but only the marked values (and 0, where there is room) get a number — large. (Every choice marks the same values, so the
  // numbers give nothing away.)
  const marked = marks.flatMap((k) => (k.from != null ? [k.from, k.to] : [k.at]));
  const named = new Set(marked.some((v) => Math.abs(v) === 1) ? marked : [0, ...marked]); // a 0 beside a −1 or a 1 would run into it
  let g = `<line x1="4" y1="${y}" x2="${W - 4}" y2="${y}" stroke="${PIC.ink}" stroke-width="1.4"/>`;
  for (let v = lo + 1; v < hi; v++) g += `<line x1="${X(v)}" y1="${y - 5}" x2="${X(v)}" y2="${y + 5}" stroke="${PIC.ink}" stroke-width="1.2"/>${named.has(v) ? `<text x="${X(v)}" y="${y + 27}" font-size="19" font-weight="${v === 0 ? 400 : 700}" text-anchor="middle" fill="${PIC.ink}">${num(v)}</text>` : ''}`;
  const dot = (at, closed) => `<circle cx="${X(at)}" cy="${y}" r="6.5" fill="${closed ? PIC.line : '#fbfbf7'}" stroke="${PIC.line}" stroke-width="2.6"/>`;
  const said = [];
  let dots = '';
  for (const k of marks) {
    if (k.from != null) {
      g += `<line x1="${X(k.from)}" y1="${y}" x2="${X(k.to)}" y2="${y}" stroke="${PIC.line}" stroke-width="4.5"/>`;
      dots += dot(k.from, k.closedFrom) + dot(k.to, k.closedTo);
      said.push(`${k.closedFrom ? 'closed' : 'open'} circle at ${num(k.from)} and ${k.closedTo ? 'closed' : 'open'} circle at ${num(k.to)}, shaded between`);
    } else {
      const end = k.dir === 'left' ? 9 : W - 9; const tip = k.dir === 'left' ? 2 : W - 2;
      g += `<line x1="${X(k.at)}" y1="${y}" x2="${end}" y2="${y}" stroke="${PIC.line}" stroke-width="5"/><polygon points="${tip},${y} ${end},${y - 7} ${end},${y + 7}" fill="${PIC.line}"/>`;
      dots += dot(k.at, k.closed);
      said.push(`${k.closed ? 'closed' : 'open'} circle at ${num(k.at)}, shaded ${k.dir}`);
    }
  }
  return picture(W, H, width, said.join('; '), g + dots);
}

/**
 * Another bank's templates on THIS bank's shelves — how a semester review is built from the chapter
 * banks instead of a second copy of them. `shelf` maps the source book to the book here (a book left
 * out is not adopted); ids get `prefix`, because two chapters both have a "vocab" and a "classify".
 * The template function itself is shared, so a fix in the chapter bank is a fix in the review.
 */
function adopt(bank, prefix, shelf) {
  const out = {};
  for (const [id, t] of Object.entries(bank.TEMPLATES)) {
    if (shelf[t.book]) out[`${prefix}${id[0].toUpperCase()}${id.slice(1)}`] = { book: shelf[t.book], make: t.make };
  }
  return out;
}

/**
 * A bank whose WHOLE-bank deal follows the exam's own mix instead of the template count: `weights`
 * is questions-per-book on the practice exam. Without it a book with sixty adopted templates would
 * crowd out one with ten, whatever the exam asks. A single book (or a list of them) deals as before.
 */
function weighted(bank, weights) {
  const books = Object.keys(weights).filter((k) => bank.BOOKS[k] && weights[k] > 0);
  const total = books.reduce((s, k) => s + weights[k], 0);
  function makePlay(book, recentIds, rand) {
    const keys = (Array.isArray(book) ? book : [book]).filter((k) => bank.BOOKS[k]);
    if (keys.length && !keys.includes('all')) return bank.makePlay(book, recentIds, rand);
    let r = rand() * total; let chosen = books[books.length - 1];
    for (const k of books) { r -= weights[k]; if (r < 0) { chosen = k; break; } }
    return bank.makePlay(chosen, recentIds, rand);
  }
  return { ...bank, makePlay, weights };
}

module.exports = { adopt, weighted, lineGraph, numberLine, gridPic, curveGraph, shapeGraph, triangleFig, transversalFig, M, num, par, int, pick, shuffle, sample, choiceKey, mc, signed, coef, frac, gcd, slopeIntercept, esc, posed, proof, finish, makeBank };
