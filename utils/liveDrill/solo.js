/**
 * Solo practice — the Live Drill banks, played alone, no host (public/drill.html at /drill/<hub>).
 *
 * A HUB is a course's games on one page: everything Algebra 1 students can drill, everything
 * Geometry students can. Each game is a Live Drill bank (engine.js DRILLS), so the questions,
 * figures and tells are the very ones a class game deals — a new Course Planner publish or a new
 * Test Prep bank shows up here the moment it is added to a hub below.
 *
 * Nothing is graded or saved on the server. The page gets whole plays, answer included, and keeps
 * its own score — the same trust the course site's own drill page runs on (it is all client-side).
 * That is why this can be public with no account: there is no record to protect and no score to
 * cheat. A class game's plays never come through here; a solo seed is the student's own.
 */
const { defOf, dealPlay, listPlaybooks, listSections, resolvePlaybook, RECENT } = require('./engine');
const { settingsFor, SCORING } = require('./games');
const { FOCUSABLE, FOCUS_MAX, normalizeFocus } = require('./facts');

const HUBS = {
  algebra: {
    title: 'Algebra 1',
    games: [
      { drill: 'algebra', name: 'Two-Minute Drill', blurb: 'Every module of the course, one quick question at a time.' },
      { drill: 'alg1m1', name: 'Module 1 Review', blurb: 'Expressions — words to symbols, order of operations, properties, like terms, distributing, absolute value, one quick move at a time.' },
      { drill: 'alg1m2', name: 'Module 2 Review', blurb: 'Equations — write it, solve it, special cases, literal equations, absolute value, proportions, one quick move at a time.' },
      { drill: 'alg1m3', name: 'Module 3 Test Prep', blurb: 'Relations & functions — every question type on the Module 3 test, fresh numbers each time.' },
      { drill: 'alg1m4', name: 'Module 4 Review', blurb: 'Linear functions — graphing, slope, slope-intercept form, rate of change, arithmetic sequences, one quick move at a time.' },
      { drill: 'alg1m5', name: 'Module 5 Review', blurb: 'Writing linear equations — slope-intercept, point-slope and standard form, parallel and perpendicular, lines of fit, one quick move at a time.' },
      { drill: 'alg1m6', name: 'Module 6 Review', blurb: 'Inequalities — graphs, the flip, compound and absolute value, two-variable boundaries and shading, one quick move at a time.' },
      { drill: 'alg1s1', name: 'Semester 1 Exam Review', blurb: 'The whole first semester — expressions, equations, functions, slope and graphs, writing lines, inequalities — every question type on the exam review, fresh numbers each time.' },
      { drill: 'alg1m7', name: 'Module 7 Review', blurb: 'Systems of equations and inequalities — graphing, substitution, elimination, one quick move at a time.' },
      { drill: 'alg1m8', name: 'Module 8 Review', blurb: 'Exponents and radicals — the rules, rational exponents, simplifying, one quick move at a time.' },
      { drill: 'alg1m9', name: 'Module 9 Review', blurb: 'Exponential functions and geometric sequences — growth, decay, models, ratios, one quick move at a time.' },
      { drill: 'alg1m10', name: 'Module 10 Review', blurb: 'Polynomials and factoring — add, multiply, FOIL, GCF, trinomials, special products, one quick move at a time.' },
      { drill: 'alg1m11', name: 'Module 11 Review', blurb: 'Quadratics — vertex and axis, solve by factoring, square roots, completing the square, the formula, one quick move at a time.' },
      { drill: 'alg1m12', name: 'Module 12 Review', blurb: 'Statistics — mean, median, mode, range, quartiles and IQR, outliers, box plots, one quick move at a time.' },
      { drill: 'alg1m13', name: 'Semester 2 Exam Review', blurb: 'The whole second semester — systems, exponents, polynomials, quadratics, radicals and stats, one quick move at a time.' },
      { drill: 'facts', name: 'Math Facts', blurb: 'Type the answer. Fluent is right in 3 seconds or less.' },
    ],
  },
  geometry: {
    title: 'Honors Geometry',
    games: [
      { drill: 'geometry', name: 'Proof Reasons', blurb: 'Which reason justifies the step? Chapters 2 through 6: algebra moves, definitions, parallel lines, triangle angles, congruent triangles and CPCTC, bisectors, midsegments.' },
      { drill: 'hgeo1', name: 'Chapter 1 Review', blurb: 'Basics — points, lines and planes, segments and midpoints, the coordinate plane, angles and angle pairs, one quick move at a time.' },
      { drill: 'hgeo3', name: 'Chapter 3 Test Prep', blurb: 'Parallel & perpendicular lines — every question type on the Chapter 3 test.' },
      { drill: 'hgeo4', name: 'Chapter 4 Review', blurb: 'Transformations — translations, reflections, rotations and symmetry, one quick move at a time.' },
      { drill: 'hgeo5', name: 'Chapter 5 Review', blurb: 'Congruent triangles — angles, the criteria, isosceles triangles and CPCTC, one quick move at a time.' },
      { drill: 'congruence', name: 'Congruence Fluency', blurb: 'SSS, SAS, ASA, AAS, HL — or not congruent. Name the shortcut from the marks, fast. Beat your best; climb the class board.' },
      { drill: 'hgeos1', name: 'Semester 1 Exam Review', blurb: 'The whole first semester — basics, reasoning and proofs, parallel lines, transformations, congruent triangles — every question type on the practice exam, fresh each time.' },
      { drill: 'hgeo6', name: 'Chapter 6 Review', blurb: 'Relationships within triangles — bisectors, the four centers, midsegments, inequalities, one quick move at a time.' },
      { drill: 'hgeo7', name: 'Chapter 7 Review', blurb: 'Quadrilaterals — polygon angles, parallelograms, the special ones, trapezoids and kites, one quick move at a time.' },
      { drill: 'hgeo8', name: 'Chapter 8 Review', blurb: 'Similarity — scale factors, AA / SSS / SAS similarity, proportionality, one quick move at a time.' },
      { drill: 'hgeo9', name: 'Chapter 9 Review', blurb: 'Right triangles — Pythagorean Theorem, special right triangles, geometric means, trig ratios, Laws of Sines and Cosines, one quick move at a time.' },
      { drill: 'hgeo10', name: 'Chapter 10 Review', blurb: 'Circles — tangents, arcs and chords, inscribed angles, where-is-the-vertex rules, segment products, equations of circles, one quick move at a time.' },
      { drill: 'hgeo11', name: 'Chapter 11 Review', blurb: 'Measurement — circumference and arcs, areas and sectors, polygons, prisms, pyramids, cones, spheres, one quick move at a time.' },
    ],
  },
  algebra2: {
    title: 'Algebra 2',
    games: [
      { drill: 'alg2', name: 'Two-Minute Drill', blurb: 'Every unit of the course — quadratics and complex numbers, polynomials, radicals, logs, rational expressions, functions, sequences — one quick move at a time.' },
      { drill: 'alg2u0', name: 'Unit 0 Review', blurb: 'Basic algebra skills — equations and inequalities, lines and slope, exponents and distributing, functions and function notation, calculator skills.' },
      { drill: 'alg2u1', name: 'Unit 1 Review', blurb: 'Systems of equations — substitution and elimination, no solution and infinitely many, 3x3 systems, word problems, matrices.' },
      { drill: 'alg2u2', name: 'Unit 2 Review', blurb: 'Function algebra — evaluating functions, composition of functions, average rate of change.' },
      { drill: 'alg2u3', name: 'Unit 3 Review', blurb: 'Function graphs — parent functions, even and odd, inverses, domain and range, features of graphs.' },
      { drill: 'alg2u4', name: 'Unit 4 Review', blurb: 'Transformations of quadratics — vertex form, completing the square, shifts, reflections, stretches and compressions.' },
      { drill: 'alg2s1', name: 'Semester 1 Exam Review', blurb: 'The whole first semester — systems, function algebra, graphs and inverses, quadratics, factoring — every question type on the practice exam, fresh numbers each time.' },
      { drill: 'facts', name: 'Math Facts', blurb: 'Type the answer. Fluent is right in 3 seconds or less.' },
    ],
  },
};

const BATCH = 40; // plays per request: a fast Math Facts round is ~60–80 in two minutes
const MAX_PLAY = 400; // a five-minute facts round at a fact a second is 300; bounds the work per request
const SEED_RE = /^[A-Za-z0-9]{8,32}$/;

const scoringOf = (drill) => SCORING[(defOf(drill) || {}).scoring] || SCORING.standard;

// The skill bank (utils/liveDrill/catalog.js) is a hub of its own at /drill/skills: not a course, and not
// in HUBS — its games are every catalog skill, registered on demand as `skill:<skillId>` drills.
const SKILLS_HUB = 'skills';

const hubList = () => Object.entries(HUBS).map(([id, h]) => ({ id, title: h.title, games: h.games.map((g) => g.name) }));

/** The playbooks of a drill Knockout Arena can play: true (all), a list of keys, or false. */
function arenaBooks(drill) {
  const knockout = require('./knockout');
  const keys = listPlaybooks(drill).map((b) => b.key);
  const ok = keys.filter((k) => knockout.playable(drill, k));
  return ok.length === keys.length ? ok.length > 0 : ok.length ? ok : false;
}

/** Every game type can be played alone against computer rivals: the levels, and how many rivals each seats. */
function versusView() {
  const rivals = require('./rivals');
  return { levels: Object.entries(rivals.LEVELS).map(([id, l]) => ({ id, name: l.name })), level: rivals.DEFAULT_LEVEL, rivals: { ...rivals.RIVALS } };
}

/** One game as the solo page renders it: its playbooks, clock choices and scoring. Any registered drill. */
function gameView(g) {
  const d = defOf(g.drill);
  const { drive } = settingsFor(g.drill);
  const s = scoringOf(g.drill);
  return {
    drill: g.drill, name: g.name, blurb: g.blurb, typed: !!d.typed, graded: !!d.graded,
    playbooks: listPlaybooks(g.drill),
    sections: listSections(g.drill),
    clock: { seconds: drive.seconds, defaultSeconds: drive.defaultSeconds },
    scoring: { gains: s.gains, withinMs: s.driveMs, miss: s.sack },
    ...(d.focus ? { focusable: { books: FOCUSABLE, max: FOCUS_MAX } } : {}),
    // played alone against computer rivals (rivals.js): every game type; Knockout Arena only in the
    // playbooks it can build orbs for (`arenaBooks`, or true for all of them)
    arena: arenaBooks(g.drill),
  };
}

/** One hub, as the page renders it: each game with its playbooks, clock choices and scoring. */
function hubView(hubId) {
  const hub = Object.hasOwn(HUBS, hubId) ? HUBS[hubId] : null;
  if (!hub) return null;
  return { id: hubId, title: hub.title, hubs: hubList(), versus: versusView(), games: hub.games.map(gameView) };
}

/**
 * Which hub a class belongs to, from its course and name ("Honors Geometry · P3", "Algebra 1",
 * "Algebra 2"). Geometry wins over algebra when both appear ("Algebra-based Geometry" is a
 * geometry class); Algebra 2 is told from Algebra 1 by the 2 / II / Two after "alg".
 * Null when nothing matches — the My Class page then shows the /drill index instead of a course.
 */
function hubFor(...labels) {
  const text = labels.filter(Boolean).join(' ').toLowerCase();
  if (/geom/.test(text)) return 'geometry';
  // "Algebra 2", "Algebra II", "Alg 2 Honors", "Algebra Two" — before the plain algebra match
  if (/\balg(?:ebra)?\.?\s*(?:2|ii|two)\b/.test(text)) return 'algebra2';
  if (/alg/.test(text)) return 'algebra';
  return null;
}

/** Is this drill on some hub? Those, and a registered skill-bank drill (routes check that first), are dealt here. */
const onAHub = (drill) => Object.values(HUBS).some((h) => h.games.some((g) => g.drill === drill));
/** A drill the solo page may deal: on a course hub, or a skill registered from the catalog. */
const playable = (drill) => onAHub(drill) || !!(defOf(drill) || {}).dynamic;

/**
 * Plays from+1 … from+count of a solo round. Dealt from play 1 every time so each play's
 * "recent" list (the bank steers away from the last six templates) is the one an unbroken round
 * would have had — page two continues page one exactly.
 */
function deal(drill, playbook, seed, from, count = BATCH, focus = null) {
  const out = [];
  const deck = [];
  for (let n = 1; n <= from + count; n++) {
    const recent = deck.slice(-RECENT).map((p) => p.id).reverse();
    const play = dealPlay(drill, playbook, seed, n, recent, { focus });
    deck.push(play);
    if (n > from) out.push(play);
  }
  return out;
}

/** Validate a deal request; returns { drill, playbook, seed, from, focus } or { error }. */
function parseDeal(q) {
  const drill = String(q.drill || '');
  if (!playable(drill)) return { error: 'Unknown game.' };
  const seed = String(q.seed || '');
  if (!SEED_RE.test(seed)) return { error: 'Bad seed.' };
  const from = Number(q.from || 0);
  if (!Number.isInteger(from) || from < 0 || from > MAX_PLAY - BATCH) return { error: 'Bad position.' };
  const playbook = resolvePlaybook(drill, q.book).key; // a book, a numbered section, or all
  // Math Facts: "only 2s, 5s and 10s" — the same focus a teacher sets in a class game.
  const focus = defOf(drill).focus && FOCUSABLE.includes(playbook) && q.focus
    ? normalizeFocus(String(q.focus).split(',').slice(0, FOCUS_MAX + 1)) : null;
  return { drill, playbook, seed, from, focus };
}

module.exports = { HUBS, SKILLS_HUB, BATCH, MAX_PLAY, hubList, hubView, gameView, versusView, hubFor, deal, parseDeal, onAHub, playable };
