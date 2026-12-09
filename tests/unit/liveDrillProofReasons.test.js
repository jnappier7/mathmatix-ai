/**
 * Live drill — Proof Reasons, Chapters 5 and 6 (utils/liveDrill/proof/hgeoProofs.js), added to the
 * published Honors Geometry drill page's bank by the engine.
 *
 * What these pin:
 *   - EVERY PLAY IS RE-DERIVED FROM ITS OWN PRINTED LINES. `reasonFor` below is a small proof
 *     checker: it reads the statements a student sees and works out, from the rules of the course
 *     typed here by hand, which reason justifies the highlighted line — never from the bank's key.
 *     It also checks the mathematics the line claims (the angle really is opposite that side, the
 *     side really is between those two angles, the parts really do correspond);
 *   - exactly ONE rule fits each play, so no wrong choice is also right;
 *   - the reasons are the teacher's words, and a reason the page already has is never renamed;
 *   - the page's own playbooks deal exactly what they dealt before, and "Full Season" now runs
 *     through Chapter 6;
 *   - if the Course Planner publishes these playbooks itself, the extension steps aside; if a
 *     publish drops a reason these plays need, the Chapter 2–3 game still works (and this fails).
 */
const E = require('../../utils/liveDrill/engine');
const P = require('../../utils/liveDrill/proof/hgeoProofs');
const search = require('../../utils/liveDrill/search');

const NEW = ['tri', 'cong', 'rel'];
const text = (h) => String(h).replace(/<[^>]+>/g, '').replace(/&mdash;/g, '—').replace(/\s+/g, ' ').trim();

/** A play as a student reads it: the lines above (statement, reason) and the highlighted statement. */
function read(play) {
  const rows = [...play.card.matchAll(/<tr( class="now")?><td class="n">\d+<\/td><td class="s">([\s\S]*?)<\/td><td class="r">([\s\S]*?)<\/td><\/tr>/g)]
    .map((m) => ({ now: !!m[1], s: text(m[2]), r: text(m[3]) }));
  return { lines: rows.filter((r) => !r.now), stmt: rows.find((r) => r.now).s };
}
const deal = (book, n, seed = 'proof') => E.dealPlay('geometry', book, seed, n, []);

// ---------------------------------------------------------------------------
// the rules of the course, by hand
// ---------------------------------------------------------------------------
const L = '[A-HJ-NP-Z]';
const same = (a, b) => [...a].sort().join('') === [...b].sort().join('');
const others = (triName, ...used) => [...triName].filter((c) => !used.includes(c));
/** Parts stated congruent on a line: sides "AB ≅ DE" and single-letter angles "∠A ≅ ∠D". */
function parts(s) {
  const out = [];
  for (const m of s.matchAll(new RegExp(`(${L}${L}) ≅ (${L}${L})(?!${L})`, 'g'))) out.push({ kind: 'S', a: m[1], b: m[2] });
  for (const m of s.matchAll(new RegExp(`∠(${L}) ≅ ∠(${L})(?!${L})`, 'g'))) out.push({ kind: 'A', a: m[1], b: m[2] });
  return out;
}
/** Does a part of triangle p match the part of triangle q in the same positions? */
function corresponds(part, p, q) {
  const at = (t, x) => [...x].map((c) => t.indexOf(c));
  const [ia, ib] = [at(p, part.a), at(q, part.b)];
  const [ja, jb] = [at(q, part.a), at(p, part.b)];
  const ok = (x, y) => x.every((i) => i >= 0) && y.every((i) => i >= 0) && same(x.join(''), y.join(''));
  return ok(ia, ib) || ok(ja, jb);
}
/** Where in triangle p a part sits: the vertex indices it uses. */
const where = (part, p, q) => { const x = [...part.a].every((c) => p.includes(c)) ? part.a : part.b; const t = [...x].every((c) => p.includes(c)) ? p : q; return [...x].map((c) => t.indexOf(c)).sort(); };

const RULES = [
  // ----- 5.1 -----
  function triangleSum({ lines, stmt }) {
    const m = stmt.match(new RegExp(`^m∠(${L}) \\+ m∠(${L}) \\+ m∠(${L}) = 180°$`));
    const t = lines.length === 1 && lines[0].s.match(new RegExp(`^△(${L}{3})$`));
    return m && t && same(m[1] + m[2] + m[3], t[1]) ? 'Triangle Sum Theorem' : null;
  },
  function exteriorAngle({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^∠(${L})(${L})(${L}) is an exterior angle of △(${L}{3})$`));
    const m = stmt.match(new RegExp(`^m∠(${L}{3}) = m∠(${L}) \\+ m∠(${L})$`));
    if (!g || !m) return null;
    // the exterior angle sits at its middle letter; the two REMOTE interior angles are the triangle's other two
    return m[1] === g[1] + g[2] + g[3] && g[4].includes(g[2]) && same(m[2] + m[3], others(g[4], g[2]).join('')) ? 'Exterior Angle Theorem' : null;
  },
  function linearPair({ lines, stmt }) {
    const m = stmt.match(/^(∠\S+) and (∠\S+) are supplementary$/);
    return m && lines.some((l) => l.s === `${m[1]} and ${m[2]} form a linear pair` && l.r === 'Given') ? 'Linear Pair Postulate' : null;
  },
  function rightTriangleCorollary({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^△(${L}{3}) is a right triangle with right angle (${L})$`));
    const m = stmt.match(new RegExp(`^∠(${L}) and ∠(${L}) are complementary$`));
    return g && m && g[1].includes(g[2]) && same(m[1] + m[2], others(g[1], g[2]).join('')) ? 'Corollary to the Triangle Sum Theorem' : null;
  },
  function complementary({ lines, stmt }) {
    const m = stmt.match(new RegExp(`^m∠(${L}) \\+ m∠(${L}) = 90°$`));
    return m && lines.some((l) => l.s === `∠${m[1]} and ∠${m[2]} are complementary`) ? 'Definition of complementary angles' : null;
  },
  function thirdAngles({ lines, stmt }) {
    const g = lines[0] && lines[0].s.match(new RegExp(`^In △(${L}{3}) and △(${L}{3}), `));
    if (!g || lines.length !== 2) return null;
    const given = lines.flatMap((l) => parts(l.s));
    const [c] = parts(stmt);
    if (given.length !== 2 || !given.every((p) => p.kind === 'A' && corresponds(p, g[1], g[2])) || !c || c.kind !== 'A' || !corresponds(c, g[1], g[2])) return null;
    // the pair concluded is the one not given
    return same(given.map((p) => p.a).join('') + c.a, g[1]) ? 'Third Angles Theorem' : null;
  },
  // ----- 5.2: the properties of triangle congruence -----
  function triangleProperties({ lines, stmt }) {
    const m = stmt.match(new RegExp(`^△(${L}{3}) ≅ △(${L}{3})$`));
    if (!m) return null;
    const tris = lines.map((l) => (l.r === 'Given' ? l.s.match(new RegExp(`^△(${L}{3}) ≅ △(${L}{3})$`)) : null));
    if (!lines.length && m[1] === m[2]) return 'Reflexive Property of Triangle Congruence';
    if (lines.length === 1 && tris[0] && tris[0][1] === m[2] && tris[0][2] === m[1]) return 'Symmetric Property of Triangle Congruence';
    if (lines.length === 2 && tris[0] && tris[1] && tris[0][2] === tris[1][1] && tris[0][1] === m[1] && tris[1][2] === m[2]) return 'Transitive Property of Triangle Congruence';
    return null;
  },
  // ----- the Chapter 2 algebra, inside a triangle problem -----
  function substitution({ lines, stmt }) {
    if (lines.length !== 2 || lines[1].r !== 'Given') return null;
    const vals = [...lines[1].s.matchAll(new RegExp(`m∠(${L}+) = (\\d+)°`, 'g'))];
    if (vals.length !== 2) return null;
    let swapped = lines[0].s;
    for (const v of vals) swapped = swapped.replace(new RegExp(`m∠${v[1]}(?!${L})`), `${v[2]}°`); // m∠X, not the m∠X of m∠XJC
    return swapped === stmt && swapped !== lines[0].s ? 'Substitution Property of Equality' : null;
  },
  function subtraction({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].r === '(previous step)' && lines[0].s.match(new RegExp(`^(\\d+)° \\+ m∠(${L}) = 180°$`));
    const m = stmt.match(new RegExp(`^m∠(${L}) = (\\d+)°$`));
    return g && m && g[2] === m[1] && 180 - Number(g[1]) === Number(m[2]) ? 'Subtraction Property of Equality' : null;
  },
  // ----- 5.3: the five criteria -----
  function criterion({ lines, stmt }) {
    const m = stmt.match(new RegExp(`^△(${L}{3}) ≅ △(${L}{3})$`));
    if (!m || m[1] === m[2] || lines.some((l) => /^△\S+ ≅ △\S+$/.test(l.s))) return null;
    const [p, q] = [m[1], m[2]];
    const given = lines.flatMap((l) => parts(l.s));
    if (!given.every((x) => corresponds(x, p, q))) return null;
    const S = given.filter((x) => x.kind === 'S'); const A = given.filter((x) => x.kind === 'A');
    const right = lines.map((l) => l.s.match(new RegExp(`^△(${L}{3}) and △(${L}{3}) are right triangles, with right angles (${L}) and (${L})$`))).find(Boolean);
    if (right) {
      // a hypotenuse (the side that does not touch the right angle) and a leg (one that does)
      const v = p.indexOf(right[3]);
      if (v < 0 || q.indexOf(right[4]) !== v || S.length !== 2 || A.length) return null;
      const ws = S.map((x) => where(x, p, q));
      return ws.filter((w) => !w.includes(v)).length === 1 && ws.filter((w) => w.includes(v)).length === 1 ? 'HL Congruence Theorem' : null;
    }
    if (given.length !== 3) return null; // three pairs of parts, no more and no fewer
    if (S.length === 3) return new Set(S.map((x) => where(x, p, q).join(''))).size === 3 ? 'SSS Congruence Theorem' : null;
    if (S.length === 2 && A.length === 1) {
      // the angle has to be BETWEEN the two sides: its vertex is the endpoint they share (otherwise it is SSA — nothing)
      const [s1, s2] = S.map((x) => where(x, p, q)); const [v] = where(A[0], p, q);
      return s1.includes(v) && s2.includes(v) && s1.join('') !== s2.join('') ? 'SAS Congruence Theorem' : null;
    }
    if (A.length === 2 && S.length === 1) {
      const [a1, a2] = A.map((x) => where(x, p, q)[0]); const s = where(S[0], p, q);
      if (a1 === a2) return null;
      return s.includes(a1) && s.includes(a2) ? 'ASA Congruence Theorem' : 'AAS Congruence Theorem';
    }
    return null;
  },
  // ----- 5.7 -----
  function cpctc({ lines, stmt }) {
    const t = lines.map((l) => l.s.match(new RegExp(`^△(${L}{3}) ≅ △(${L}{3})$`))).filter(Boolean).pop();
    const [c, extra] = parts(stmt);
    if (!t || !c || extra || c.a === c.b) return null;
    return corresponds(c, t[1], t[2]) ? 'CPCTC' : null;
  },
  function reflexive({ stmt }) {
    const m = stmt.match(new RegExp(`^(${L}{2}) ≅ (${L}{2})$`));
    return m && m[1] === m[2] ? 'Reflexive Property of Congruence' : null;
  },
  // ----- right triangles -----
  function perpendicular({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^(${L})(${L}) ⊥ (${L})(${L})$`));
    const m = stmt.match(new RegExp(`^∠(${L})(${L})(${L}) is a right angle$`));
    if (!g || !m) return null;
    // the right angle is at the point the two segments share, with one ray along each
    const shared = [g[1], g[2]].filter((c) => [g[3], g[4]].includes(c));
    return shared.length === 1 && m[2] === shared[0] && same(m[1] + m[3], [g[1], g[2], g[3], g[4]].filter((c) => c !== shared[0]).join('')) ? 'Definition of perpendicular lines' : null;
  },
  function rightAngles({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^∠(${L}) and ∠(${L}) are right angles$`));
    if (!g) return null;
    if (stmt === `∠${g[1]} ≅ ∠${g[2]}`) return 'Right Angles Congruence Theorem';
    const m = stmt.match(new RegExp(`^△(${L}{3}) and △(${L}{3}) are right triangles$`));
    return m && m[1].includes(g[1]) && m[2].includes(g[2]) ? 'Definition of a right triangle' : null;
  },
  // ----- 5.4 -----
  function baseAngles({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^In △(${L}{3}), (.*)$`));
    if (!g) return null;
    const [have] = parts(g[2]); const [want] = parts(stmt);
    if (!have || !want || have.kind === want.kind) return null;
    const opp = (sideName) => others(g[1], ...sideName)[0]; // the angle opposite a side is at the vertex not on it
    const [S, A] = have.kind === 'S' ? [have, want] : [want, have];
    if (![...S.a + S.b].every((c) => g[1].includes(c))) return null;
    if (!same(opp(S.a) + opp(S.b), A.a + A.b)) return null;
    return have.kind === 'S' ? 'Base Angles Theorem' : 'Converse of the Base Angles Theorem';
  },
  function equilateral({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^△(${L}{3}) is (equilateral|equiangular)$`));
    const m = stmt.match(new RegExp(`^△(${L}{3}) is (equilateral|equiangular)$`));
    if (!g || !m || g[1] !== m[1] || g[2] === m[2]) return null;
    return g[2] === 'equilateral' ? 'Corollary to the Base Angles Theorem' : 'Corollary to the Converse of the Base Angles Theorem';
  },
  // ----- the free parts -----
  function verticalAngles({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^(${L})(${L}) and (${L})(${L}) intersect at (${L})$`));
    const m = stmt.match(new RegExp(`^∠(${L})(${L})(${L}) ≅ ∠(${L})(${L})(${L})$`));
    if (!g || !m || m[2] !== g[5] || m[5] !== g[5]) return null;
    // each angle takes one end of each segment, and the second angle takes the OPPOSITE ends
    const [s1, s2] = [[g[1], g[2]], [g[3], g[4]]];
    const a = [m[1], m[3]]; const b = [m[4], m[6]];
    const one = (x) => x.filter((c) => s1.includes(c)).length === 1 && x.filter((c) => s2.includes(c)).length === 1;
    return one(a) && one(b) && !a.some((c) => b.includes(c)) ? 'Vertical Angles Theorem' : null;
  },
  function alternateInterior({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^(${L})(${L}) ∥ (${L})(${L}), with transversal (${L})(${L})$`));
    const m = stmt.match(new RegExp(`^∠(${L})(${L})(${L}) ≅ ∠(${L})(${L})(${L})$`));
    if (!g || !m) return null;
    const [l1, l2, t] = [[g[1], g[2]], [g[3], g[4]], [g[5], g[6]]];
    // each angle has its vertex where the transversal meets its line, one ray along the line, one along the transversal
    const fits = (x, line, v) => x[1] === v && line.includes(v) && t.includes(v) && [x[0], x[2]].some((c) => line.includes(c) && c !== v) && [x[0], x[2]].some((c) => t.includes(c) && c !== v);
    const a = [m[1], m[2], m[3]]; const b = [m[4], m[5], m[6]];
    return (fits(a, l1, a[1]) && fits(b, l2, b[1]) && a[1] !== b[1]) || (fits(a, l2, a[1]) && fits(b, l1, b[1]) && a[1] !== b[1]) ? 'Alternate Interior Angles Theorem' : null;
  },
  function midpoint({ lines, stmt }) {
    const g = lines.map((l) => l.s.match(new RegExp(`^(${L}) is the midpoint of (${L})(${L})$`))).filter(Boolean).pop();
    const m = stmt.match(new RegExp(`^(${L}{2}) ≅ (${L}{2})$`));
    if (!g || !m || m[1] === m[2]) return null;
    return same(m[1], g[1] + g[2]) && same(m[2], g[1] + g[3]) ? 'Definition of midpoint' : null;
  },
  function angleBisector({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^(${L})(${L}) bisects ∠(${L})(${L})(${L})$`));
    const m = stmt.match(new RegExp(`^∠(${L})(${L})(${L}) ≅ ∠(${L})(${L})(${L})$`));
    if (!g || !m || g[1] !== g[4] || m[2] !== g[4] || m[5] !== g[4]) return null;
    // each half runs from one side of the angle to the bisecting ray
    const halves = [[m[1], m[3]], [m[4], m[6]]];
    return halves.every((h) => h.includes(g[2])) && same(halves.flat().filter((c) => c !== g[2]).join(''), g[3] + g[5]) ? 'Definition of angle bisector' : null;
  },
  // ----- Chapter 6 -----
  function perpendicularBisector({ lines, stmt }) {
    const pb = lines.map((l) => l.s.match(new RegExp(`^Line (\\S+) is the perpendicular bisector of (${L})(${L})$`))).find(Boolean);
    const on = lines.map((l) => l.s.match(new RegExp(`^(${L}) is on line (\\S+)$`))).find(Boolean);
    const eq = (s) => s.match(new RegExp(`^(${L})(${L}) = (${L})(${L})$`));
    if (pb && on && on[2] === pb[1] && lines.length === 2) {
      const m = eq(stmt);
      return m && m[1] === on[1] && m[3] === on[1] && same(m[2] + m[4], pb[2] + pb[3]) ? 'Perpendicular Bisector Theorem' : null;
    }
    const g = lines.length === 1 && lines[0].r === 'Given' && eq(lines[0].s);
    const m = stmt.match(new RegExp(`^(${L}) lies on the perpendicular bisector of (${L})(${L})$`));
    return g && m && g[1] === m[1] && g[3] === m[1] && same(g[2] + g[4], m[2] + m[3]) ? 'Converse of the Perpendicular Bisector Theorem' : null;
  },
  function congruentSegments({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^(${L}{2}) = (${L}{2})$`));
    return g && lines[0].r !== 'Given' && stmt === `${g[1]} ≅ ${g[2]}` ? 'Definition of congruent segments' : null;
  },
  function angleBisectorDistance({ lines, stmt }) {
    const perp = new RegExp(`(${L})(${L}) ⊥ (${L})(${L})(?:,| and) (${L})(${L}) ⊥ (${L})(${L})`);
    const bis = (s) => s.match(new RegExp(`^(${L})(${L}) bisects ∠(${L})(${L})(${L})$`));
    const eq = (s) => s.match(new RegExp(`(${L})(${L}) = (${L})(${L})$`));
    if (lines.length !== 2) return null;
    const d = lines[1].s.match(perp);
    if (!d) return null;
    // the two distances are perpendicular segments from the SAME point to the two sides of the angle
    const sound = (b, e) => d[1] === d[5] && d[3] === b[1] && d[7] === b[1] && same(d[4] + d[8], b[3] + b[5]) && b[2] === d[1] && b[1] === b[4]
      && e[1] === d[1] && e[3] === d[1] && same(e[2] + e[4], d[2] + d[6]);
    const b1 = bis(lines[0].s);
    if (b1 && eq(stmt) && !eq(lines[1].s)) return sound(b1, eq(stmt)) ? 'Angle Bisector Theorem' : null;
    const inside = lines[0].s.match(new RegExp(`^(${L}) is in the interior of ∠(${L})(${L})(${L})$`));
    const b2 = bis(stmt);
    if (inside && b2 && eq(lines[1].s)) return inside[1] === b2[2] && inside[3] === b2[1] && sound(b2, eq(lines[1].s)) ? 'Converse of the Angle Bisector Theorem' : null;
    return null;
  },
  function centers({ lines, stmt }) {
    const g = lines[0] && lines[0].s.match(new RegExp(`^(${L}) is the (circumcenter|incenter|centroid) of △(${L}{3})`));
    if (!g) return null;
    const three = stmt.match(new RegExp(`^(${L})(${L}) = (${L})(${L}) = (${L})(${L})$`));
    if (g[2] === 'circumcenter') return lines.length === 1 && three && [three[1], three[3], three[5]].every((c) => c === g[1]) && same(three[2] + three[4] + three[6], g[3]) ? 'Circumcenter Theorem' : null;
    if (g[2] === 'incenter') {
      const feet = lines[1] && lines[1].s.match(new RegExp(`^(${L})(${L}), (${L})(${L}) and (${L})(${L}) are the perpendicular segments from (${L}) to the sides$`));
      return feet && three && feet[7] === g[1] && [three[1], three[3], three[5]].every((c) => c === g[1]) && same(three[2] + three[4] + three[6], feet[2] + feet[4] + feet[6])
        && ![...g[3]].some((c) => (three[2] + three[4] + three[6]).includes(c)) ? 'Incenter Theorem' : null; // distances to the SIDES, not to the vertices
    }
    const med = lines[0].s.match(new RegExp(`, and (${L})(${L}) is a median$`));
    const m = stmt.match(new RegExp(`^(${L})(${L}) = 23 (${L})(${L})$`)); // the fraction prints as 2 over 3
    return lines.length === 1 && med && m && g[3].includes(med[1]) && m[1] === med[1] && m[2] === g[1] && m[3] === med[1] && m[4] === med[2] ? 'Centroid Theorem' : null;
  },
  function medianAltitude({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^(${L})(${L}) is (a median|an altitude) of △(${L}{3})$`));
    if (!g || !g[4].includes(g[1])) return null;
    const base = others(g[4], g[1]).join('');
    if (g[3] === 'a median') { const m = stmt.match(new RegExp(`^(${L}) is the midpoint of (${L}{2})$`)); return m && m[1] === g[2] && same(m[2], base) ? 'Definition of a median' : null; }
    const m = stmt.match(new RegExp(`^(${L}{2}) ⊥ (${L}{2})$`));
    return m && m[1] === g[1] + g[2] && same(m[2], base) ? 'Definition of an altitude' : null;
  },
  function midsegment({ lines, stmt }) {
    const g = lines[0] && lines[0].s.match(new RegExp(`^(${L}) is the midpoint of (${L}{2}), and (${L}) is the midpoint of (${L}{2})$`));
    if (!g) return null;
    const shared = [...g[2]].filter((c) => g[4].includes(c));
    if (shared.length !== 1) return null; // two different sides of one triangle
    const third = [...g[2] + g[4]].filter((c) => c !== shared[0]).join('');
    const named = new RegExp(`^(${L}{2}) is a midsegment of △(${L}{3})$`);
    const isMid = (s) => { const m = s.match(named); return !!m && same(m[1], g[1] + g[3]) && same(m[2], shared[0] + third); };
    if (lines.length === 1) return isMid(stmt) ? 'Definition of a midsegment' : null;
    if (lines.length !== 2 || !isMid(lines[1].s)) return null;
    const par = stmt.match(new RegExp(`^(${L}{2}) ∥ (${L}{2})$`));
    const half = stmt.match(new RegExp(`^(${L}{2}) = 12 (${L}{2})$`)); // the fraction prints as 1 over 2
    const m = par || half;
    return m && same(m[1], g[1] + g[3]) && same(m[2], third) ? 'Triangle Midsegment Theorem' : null;
  },
  function sidesAndAngles({ lines, stmt }) {
    const g = lines.length === 1 && lines[0].s.match(new RegExp(`^In △(${L}{3}), (.*) > (.*)$`));
    const m = stmt.match(/^(.*) > (.*)$/);
    if (!g || !m) return null;
    const opp = (x) => (x.startsWith('m∠') ? others(g[1], x.slice(2)).join('') : others(g[1], ...x)[0]);
    const isSide = (x) => new RegExp(`^${L}{2}$`).test(x); const isAng = (x) => new RegExp(`^m∠${L}$`).test(x);
    // the bigger one stays opposite the bigger one
    if (isSide(g[2]) && isSide(g[3]) && isAng(m[1]) && isAng(m[2])) return m[1] === `m∠${opp(g[2])}` && m[2] === `m∠${opp(g[3])}` ? 'Triangle Longer Side Theorem' : null;
    if (isAng(g[2]) && isAng(g[3]) && isSide(m[1]) && isSide(m[2])) return same(m[1], opp(g[2])) && same(m[2], opp(g[3])) ? 'Triangle Larger Angle Theorem' : null;
    return null;
  },
  function threePoints({ lines, stmt }) {
    const m = stmt.match(new RegExp(`^(${L}{2}) \\+ (${L}{2}) (>|=) (${L}{2})$`));
    if (!m || lines.length !== 1) return null;
    const t = lines[0].s.match(new RegExp(`^△(${L}{3})$`));
    const between = lines[0].s.match(new RegExp(`^(${L}) is between (${L}) and (${L})$`));
    const sides = new Set([m[1], m[2], m[4]].map((x) => [...x].sort().join('')));
    if (t && m[3] === '>') return sides.size === 3 && [...sides].every((x) => [...x].every((c) => t[1].includes(c))) ? 'Triangle Inequality Theorem' : null;
    if (between && m[3] === '=') return same(m[1], between[2] + between[1]) && same(m[2], between[1] + between[3]) && same(m[4], between[2] + between[3]) ? 'Segment Addition Postulate' : null;
    return null;
  },
];

/** The reason the course's rules give for the highlighted line — and it must be the only one. */
function reasonFor(play) {
  const view = read(play);
  const hits = RULES.map((rule) => rule(view)).filter(Boolean);
  return { hits, view };
}

describe('every play, re-derived from its own printed lines', () => {
  test.each(NEW)('%s: the keyed reason is the one the lines justify, and the only one', (book) => {
    const seen = new Map();
    for (let n = 1; n <= 900; n++) {
      const play = deal(book, n);
      const { hits, view } = reasonFor(play);
      const where = `${play.id}: ${view.lines.map((l) => `${l.s} [${l.r}]`).join(' / ')} ⟹ ${view.stmt}`;
      expect({ where, hits }).toEqual({ where, hits: [play.answerHtml] });
      seen.set(play.id, (seen.get(play.id) || 0) + 1);
    }
    // every template of the book was dealt, many times, with different letters and numbers
    const ids = P.templates(Math.random).filter((t) => t.pb === book).map((t) => t.id);
    expect([...seen.keys()].sort()).toEqual(ids.sort());
    for (const c of seen.values()) expect(c).toBeGreaterThanOrEqual(8);
  });

  test('the checker itself refuses the classic wrong moves (it is not a rubber stamp)', () => {
    const fake = (lines, stmt) => ({ card: `<table>${lines.map(([s, r], i) => `<tr><td class="n">${i + 1}</td><td class="s">${s}</td><td class="r">${r}</td></tr>`).join('')}<tr class="now"><td class="n">9</td><td class="s">${stmt}</td><td class="r">?</td></tr></table>` });
    const hits = (lines, stmt) => reasonFor(fake(lines, stmt)).hits;
    // SSA: two sides and an angle that is NOT between them proves nothing
    expect(hits([['AB ≅ DE', 'Given'], ['BC ≅ EF', 'Given'], ['∠A ≅ ∠D', 'Given']], '△ABC ≅ △DEF')).toEqual([]);
    // …the same sides with the angle between them is SAS
    expect(hits([['AB ≅ DE', 'Given'], ['BC ≅ EF', 'Given'], ['∠B ≅ ∠E', 'Given']], '△ABC ≅ △DEF')).toEqual(['SAS Congruence Theorem']);
    // AAA proves nothing; parts that do not correspond prove nothing
    expect(hits([['∠A ≅ ∠D', 'Given'], ['∠B ≅ ∠E', 'Given'], ['∠C ≅ ∠F', 'Given']], '△ABC ≅ △DEF')).toEqual([]);
    expect(hits([['AB ≅ EF', 'Given'], ['BC ≅ DE', 'Given'], ['AC ≅ DF', 'Given']], '△ABC ≅ △DEF')).toEqual([]);
    // a side between the two angles is ASA, not AAS
    expect(hits([['∠A ≅ ∠D', 'Given'], ['∠B ≅ ∠E', 'Given'], ['AB ≅ DE', 'Given']], '△ABC ≅ △DEF')).toEqual(['ASA Congruence Theorem']);
    expect(hits([['∠A ≅ ∠D', 'Given'], ['∠B ≅ ∠E', 'Given'], ['BC ≅ EF', 'Given']], '△ABC ≅ △DEF')).toEqual(['AAS Congruence Theorem']);
    // HL needs the hypotenuse: two legs of right triangles are not HL
    expect(hits([['△ABC and △DEF are right triangles, with right angles B and E', 'Definition of a right triangle'], ['AB ≅ DE', 'Given'], ['BC ≅ EF', 'Given']], '△ABC ≅ △DEF')).toEqual([]);
    // CPCTC only for parts that match by position
    expect(hits([['△ABC ≅ △DEF', 'SSS Congruence Theorem']], '∠A ≅ ∠E')).toEqual([]);
    expect(hits([['△ABC ≅ △DEF', 'SSS Congruence Theorem']], 'BC ≅ EF')).toEqual(['CPCTC']);
    // the base angles are the ones OPPOSITE the congruent sides
    expect(hits([['In △ABC, AB ≅ AC', 'Given']], '∠A ≅ ∠B')).toEqual([]);
    expect(hits([['In △ABC, AB ≅ AC', 'Given']], '∠B ≅ ∠C')).toEqual(['Base Angles Theorem']);
    // the exterior angle is the sum of the REMOTE interior angles, not the one beside it
    expect(hits([['∠ACD is an exterior angle of △ABC', 'Given']], 'm∠ACD = m∠A + m∠C')).toEqual([]);
    // bigger side, bigger angle — the right way round
    expect(hits([['In △ABC, AB > AC', 'Given']], 'm∠B > m∠C')).toEqual([]);
    expect(hits([['In △ABC, AB > AC', 'Given']], 'm∠C > m∠B')).toEqual(['Triangle Longer Side Theorem']);
    // the midsegment is parallel to the THIRD side
    expect(hits([['D is the midpoint of AC, and E is the midpoint of BC', 'Given'], ['DE is a midsegment of △ABC', 'Definition of a midsegment']], 'DE ∥ AC')).toEqual([]);
  });
});

describe('the choices', () => {
  test('four different reasons, the answer among them, every one a reason of the bank with its tell', () => {
    const bank = E.getDrill('geometry').bank;
    const names = new Set(Object.values(bank.R));
    for (const book of NEW) {
      for (let n = 1; n <= 300; n++) {
        const play = deal(book, n, 'choices');
        const shown = play.choices.map((c) => c.html);
        expect(new Set(shown).size).toBe(4);
        expect(shown).toContain(play.answerHtml);
        for (const s of shown) expect(names.has(s)).toBe(true);
        expect(play.tell).toMatch(/^<b>.+\.<\/b> .{20,}/);
        expect(play.head).toBe('Which reason justifies the highlighted line?');
        expect(play.revealCard).toContain(`<span class="q ok">${play.answerHtml}</span>`);
      }
    }
    for (const k of Object.keys(P.R)) { expect(bank.R[k]).toBe(P.R[k]); expect(bank.TELL[k]).toBe(P.TELL[k]); }
  });

  test('every answer is a different place on the card: the right reason is not always first', () => {
    const at = [0, 0, 0, 0];
    for (let n = 1; n <= 400; n++) { const p = deal('cong', n, 'spread'); at[p.choices.findIndex((c) => c.k === p.answer)]++; }
    for (const c of at) expect(c).toBeGreaterThan(60);
  });

  test('the teacher\'s words: the reasons are named as his own reason banks name them', () => {
    expect(P.R).toMatchObject({
      SSS: 'SSS Congruence Theorem', SAS: 'SAS Congruence Theorem', ASA: 'ASA Congruence Theorem', AAS: 'AAS Congruence Theorem',
      HL: 'HL Congruence Theorem', CPCTC: 'CPCTC', RTTRI: 'Definition of a right triangle', RAC: 'Right Angles Congruence Theorem',
      BAT: 'Base Angles Theorem', CBAT: 'Converse of the Base Angles Theorem', TSUM: 'Triangle Sum Theorem', EXT: 'Exterior Angle Theorem',
      THIRD: 'Third Angles Theorem', SYMT: 'Symmetric Property of Triangle Congruence',
      PBT: 'Perpendicular Bisector Theorem', CPBT: 'Converse of the Perpendicular Bisector Theorem',
      ABT: 'Angle Bisector Theorem', CABT: 'Converse of the Angle Bisector Theorem',
      CIRC: 'Circumcenter Theorem', INC: 'Incenter Theorem', CENT: 'Centroid Theorem', MIDSEG: 'Triangle Midsegment Theorem', TINEQ: 'Triangle Inequality Theorem',
    });
    // a reason the page already has keeps the page's name: nothing is named twice
    const page = E.getDrill('geometry').bank.R;
    const mine = new Set(Object.values(P.R));
    for (const k of P.NEEDS) { expect(page[k]).toBeTruthy(); expect(mine.has(page[k])).toBe(false); expect(Object.hasOwn(P.R, k)).toBe(false); }
    expect(new Set(Object.values(page)).size).toBe(Object.keys(page).length);
  });
});

describe('beside the published page', () => {
  test('the playbooks: the page\'s three, then Chapters 5 and 6, then Full Season through Chapter 6', () => {
    const books = E.listPlaybooks('geometry');
    expect(books.map((b) => b.key)).toEqual(['alg', 'def', 'par', 'tri', 'cong', 'rel', 'all']);
    expect(books.map((b) => b.ch)).toEqual(['Ch. 2', 'Ch. 2', 'Ch. 3', 'Ch. 5', 'Ch. 5', 'Ch. 6', 'Ch. 2–6']);
    expect(E.getDrill('geometry').bank.extendSkipped).toBeUndefined();
    expect(E.resolvePlaybook('geometry', 'cong')).toMatchObject({ key: 'cong', name: 'Congruent Triangles' });
    expect(E.resolvePlaybook('geometry', 'tri,cong').books).toEqual(['tri', 'cong']);
  });

  test('the page\'s own playbooks deal exactly what the page alone deals', () => {
    // the same page, loaded with no extension, by hand
    const fs = require('fs'); const path = require('path'); const vm = require('vm');
    const html = fs.readFileSync(path.join(__dirname, '../../public/courses/geometry/two-minute-drill.html'), 'utf8');
    const code = E._extractBank(html);
    const rng = { next: Math.random };
    const seeded = Object.create(Math); seeded.random = () => rng.next();
    const bare = vm.runInContext(`${code}\n;({ R, T, BOOKS, makePlay })`, vm.createContext({ Math: seeded, module: { exports: {} } }));
    expect(Object.keys(bare.BOOKS)).toEqual(['alg', 'def', 'par', 'all']); // if this fails the page has changed: read `install`
    const crypto = require('crypto');
    const mul = (a) => () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    for (const book of ['alg', 'def', 'par']) {
      for (let n = 1; n <= 60; n++) {
        rng.next = mul(crypto.createHash('sha256').update(`page:${n}`).digest().readUInt32LE(0));
        const it = bare.makePlay(book, []);
        const play = E.dealPlay('geometry', book, 'page', n, []);
        expect(play.id).toBe(it.id);
        expect(play.answerHtml).toBe(bare.R[it.ans]);
        expect(play.card).toContain(it.stmt);
      }
    }
  });

  test('Full Season mixes all six books, and a play is still a pure function of (seed, n)', () => {
    const seen = new Set();
    for (let n = 1; n <= 400; n++) seen.add(deal('all', n, 'season').playbook);
    expect([...seen].sort()).toEqual(['alg', 'cong', 'def', 'par', 'rel', 'tri']);
    for (const n of [1, 17, 230]) expect(deal('all', n, 'again')).toEqual(deal('all', n, 'again'));
    expect(deal('cong', 5, 'x').card).not.toBe(deal('cong', 5, 'y').card);
  });

  test('if the Course Planner publishes a playbook itself, the page\'s wins; if a publish drops a needed reason, nothing is added', () => {
    const page = () => ({
      R: Object.fromEntries([...P.NEEDS].map((k) => [k, `page ${k}`])), TELL: {}, T: [{ pb: 'alg', id: 'a', f() {} }],
      BOOKS: { alg: { name: 'Algebra Moves', ch: 'Ch. 2' }, all: { name: 'Full Season', ch: 'Ch. 2–3' } },
    });
    const a = page();
    expect(P.install(a, Math.random)).toEqual(['tri', 'cong', 'rel']);
    expect(Object.keys(a.BOOKS)).toEqual(['alg', 'tri', 'cong', 'rel', 'all']);
    expect(a.BOOKS.all.ch).toBe('Ch. 2–6');
    expect(a.T.length).toBe(1 + P.templates(Math.random).length);
    // the page now has Chapter 5's congruence book and its own name for CPCTC
    const b = page();
    b.BOOKS = { alg: b.BOOKS.alg, cong: { name: 'His Own Congruent Triangles', ch: 'Ch. 5' }, all: b.BOOKS.all };
    b.R.CPCTC = 'Corresponding Parts of Congruent Triangles are Congruent';
    b.TELL.CPCTC = 'his tell';
    expect(P.install(b, Math.random)).toEqual(['tri', 'rel']);
    expect(b.BOOKS.cong.name).toBe('His Own Congruent Triangles');
    expect(b.R.CPCTC).toBe('Corresponding Parts of Congruent Triangles are Congruent');
    expect(b.TELL.CPCTC).toBe('his tell');
    expect(b.T.some((t) => t.pb === 'cong')).toBe(false);
    // …and all three: nothing to do
    const c = page();
    Object.assign(c.BOOKS, { tri: {}, cong: {}, rel: {} });
    expect(P.install(c, Math.random)).toEqual([]);
    expect(c.T).toHaveLength(1);
    expect(c.BOOKS.all.ch).toBe('Ch. 2–3');
    // a publish that renames a reason these plays lean on: the Chapter 2–3 game is left whole
    const d = page();
    delete d.R.VAT;
    expect(P.install(d, Math.random)).toEqual([]);
    expect(d.extendSkipped).toEqual(['VAT']);
    expect(Object.keys(d.BOOKS)).toEqual(['alg', 'all']);
    expect(d.T).toHaveLength(1);
  });

  test('a class game and the practice page both offer the new playbooks, and Find a topic reaches them', () => {
    const G = require('../../utils/liveDrill/games');
    const solo = require('../../utils/liveDrill/solo');
    const g = G.createGame({ hostId: 'proof-t', drill: 'geometry', playbook: 'rel', mode: 'drive' });
    expect(g).toMatchObject({ playbook: 'rel', playbookName: 'Inside Triangles' });
    G._reset();
    const hub = solo.hubView('geometry').games.find((x) => x.drill === 'geometry');
    expect(hub.playbooks.map((b) => b.key)).toEqual(['alg', 'def', 'par', 'tri', 'cong', 'rel', 'all']);
    expect(hub.blurb).toMatch(/Chapters 2 through 6/);
    const hit = (q, book) => search.search(q, { hub: 'geometry' }).some((r) => r.drill === 'geometry' && r.key === book);
    expect(hit('cpctc', 'cong')).toBe(true);
    expect(hit('exterior angle', 'tri')).toBe(true);
    expect(hit('midsegments', 'rel')).toBe(true);
  });
});
