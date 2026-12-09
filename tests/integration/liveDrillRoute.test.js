/**
 * Live Two-Minute Drill over HTTP (routes/liveDrill.js), plus the three pieces of app wiring a
 * public, whole-class endpoint needs and would silently lose otherwise:
 *
 *   1. the player router is mounted ABOVE the `app.use('/api', isAuthenticated, …)` catch-alls
 *      in config/routes.js — below them, every student without an account gets a 401;
 *   2. it is off the global apiLimiter — a class shares one school IP, and 300 requests per
 *      15 minutes is gone in the first minute of a 30-student drive;
 *   3. it is CSRF-exempt — players carry a bearer token in a header, not a cookie session.
 */
// Class rosters for the class-bound game / chat banner. teacher-1 owns class-1 (Marcus enrolled);
// teacher-2 owns class-2. Only the query shapes routes/liveDrill.js uses are modelled.
jest.mock('../../models/enrollmentCode', () => {
  const CLASSES = [
    { _id: 'class-1', teacherId: 'teacher-1', className: 'Algebra 1', period: 'P3', enrolledStudents: [{ studentId: 'stu-marcus' }] },
    { _id: 'class-2', teacherId: 'teacher-2', className: 'Geometry', enrolledStudents: [{ studentId: 'stu-other' }] },
  ];
  const match = (q) => (c) => (!q._id || c._id === String(q._id)) && (!q.teacherId || c.teacherId === String(q.teacherId))
    && (!q['enrolledStudents.studentId'] || c.enrolledStudents.some((e) => e.studentId === String(q['enrolledStudents.studentId'])));
  const chain = (v) => ({ lean: () => Promise.resolve(v), sort: () => chain(v) });
  return { find: (q) => chain(CLASSES.filter(match(q))), findOne: (q) => chain(CLASSES.find(match(q)) || null) };
});

// Graded solo rounds and accounts, for the class leaderboard: only the shapes the run router uses.
jest.mock('../../models/drillResult', () => {
  const ROWS = [];
  const chain = (v) => ({ lean: () => Promise.resolve(v), sort: () => chain(v) });
  return {
    _rows: ROWS,
    create: async (row) => { ROWS.push({ ...row }); return row; },
    findOne: (q) => chain([...ROWS].filter((r) => String(r.userId) === String(q.userId) && r.drill === q.drill && (q.graded == null || r.graded === q.graded)).sort((a, b) => b.score - a.score)[0] || null),
    aggregate: async (pipeline) => {
      const m = pipeline[0].$match; const ids = m.userId.$in.map(String);
      const best = new Map();
      for (const r of ROWS) {
        if (!ids.includes(String(r.userId)) || r.drill !== m.drill || r.playbook !== m.playbook || r.seconds !== m.seconds || r.graded !== m.graded) continue;
        const b = best.get(String(r.userId)) || { _id: String(r.userId), score: 0, rounds: 0 };
        b.score = Math.max(b.score, r.score); b.rounds++; best.set(String(r.userId), b);
      }
      return [...best.values()];
    },
  };
});
jest.mock('../../models/user', () => {
  const USERS = { 'stu-marcus': { _id: 'stu-marcus', firstName: 'Marcus', lastName: 'Thompson' }, 'stu-other': { _id: 'stu-other', firstName: 'Olivia', lastName: 'Park' } };
  const chain = (v) => ({ lean: () => Promise.resolve(v), sort: () => chain(v), select: () => chain(v) });
  return { find: (q) => chain((q._id && q._id.$in ? q._id.$in : []).map(String).filter((id) => USERS[id]).map((id) => USERS[id])), findOne: (q) => chain(USERS[String(q._id)] || null), findById: (id) => chain(USERS[String(id)] || null) };
});
const fs = require('fs');
const path = require('path');
const express = require('express');
const supertest = require('supertest');
const G = require('../../utils/liveDrill/games');
const soloRun = require('../../utils/liveDrill/soloRun');
const { dealPlay, RECENT } = require('../../utils/liveDrill/engine');
const { hostRouter, playRouter, mineRouter, soloRouter, runRouter, isLiveDrillPlayPath } = require('../../routes/liveDrill');

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/live-drill/host', (req, _res, next) => { req.user = { _id: req.get('X-Test-User') || 'teacher-1' }; next(); }, hostRouter);
  // public; X-Test-Student signs a student in for the one call that reads an account (a game played alone)
  app.use('/api/live-drill/play', (req, _res, next) => {
    const stu = req.get('X-Test-Student');
    if (stu) { req.user = { _id: stu, roles: ['student'], firstName: 'Marcus', lastName: 'Thompson' }; req.isAuthenticated = () => true; }
    next();
  }, playRouter);
  app.use('/api/live-drill/solo', soloRouter); // no user: solo practice is public
  // Server-scored runs: public; X-Test-Student signs a student in (a session cookie in life)
  app.use('/api/live-drill/run', (req, _res, next) => {
    const stu = req.get('X-Test-Student');
    if (stu) { req.user = { _id: stu, roles: ['student'], firstName: 'Marcus', lastName: 'Thompson' }; req.isAuthenticated = () => true; }
    next();
  }, runRouter);
  // Signed-in users: X-Test-Student names a student account; otherwise a teacher is signed in.
  app.use('/api/live-drill/mine', (req, _res, next) => {
    const stu = req.get('X-Test-Student');
    req.user = stu
      ? { _id: stu, roles: ['student'], firstName: 'Marcus', lastName: 'Thompson' }
      : { _id: 'teacher-1', roles: ['teacher'], firstName: 'Jason', lastName: 'Nappier' };
    next();
  }, mineRouter);
  return app;
}

afterEach(() => { G._reset(); soloRun._reset(); });

describe('live drill over HTTP', () => {
  const app = makeApp();
  const req = supertest(app);

  async function host(body) {
    const r = await req.post('/api/live-drill/host/games').send({ drill: 'algebra', playbook: 'm1', mode: 'drive', ...body });
    expect(r.status).toBe(201);
    return r.body;
  }
  async function join(code, name) {
    const r = await req.post('/api/live-drill/play/join').send({ code, name });
    expect(r.status).toBe(201);
    return r.body;
  }

  test('the setup lists every drill with its playbooks and its own settings', async () => {
    const r = await req.get('/api/live-drill/host/drills');
    expect(r.status).toBe(200);
    expect(r.body.drills.map((d) => d.id)).toEqual(['algebra', 'geometry', 'facts', 'alg1m1', 'alg1m2', 'alg1m3', 'alg1m4', 'alg1m5', 'alg1m6', 'alg1s1', 'alg1m7', 'alg1m8', 'alg1m9', 'alg1m10', 'alg1m11', 'alg1m12', 'alg1m13', 'hgeo1', 'hgeo3', 'hgeo4', 'hgeo5', 'hgeos1', 'hgeo6', 'hgeo7', 'hgeo8', 'hgeo9', 'hgeo10', 'hgeo11', 'alg2', 'alg2u0', 'alg2u1', 'alg2u2', 'alg2u3', 'alg2u4', 'alg2s1', 'congruence']);
    expect(r.body.drills.every((d) => d.playbooks.length > 1 && !d.unavailable && d.settings.huddle.secondsPerPlay.length)).toBe(true);
    // the picker groups by course: every drill names one, Math Facts (on every hub) is "Any class", courses come in hub order
    expect(r.body.courses.map((c) => c.id)).toEqual(['algebra', 'geometry', 'algebra2', 'any']);
    const course = Object.fromEntries(r.body.drills.map((d) => [d.id, d.course.id]));
    expect(course).toMatchObject({ algebra: 'algebra', alg1m7: 'algebra', geometry: 'geometry', hgeo9: 'geometry', alg2: 'algebra2', facts: 'any' });
    const facts = r.body.drills.find((d) => d.id === 'facts');
    expect(facts.focusable.books).toContain('mul');
    expect(facts.settings.huddle.secondsPerPlay).toContain(10);
    // the numbered sections a teacher picks mid-module, derived from the banks' own labels
    const m5 = r.body.drills.find((d) => d.id === 'alg1m5');
    expect(m5.sections.map((s) => s.key)).toEqual(['5.1', '5.2', '5.3', '5.4', '5.5']);
    expect(m5.sections.find((s) => s.key === '5.2').books).toEqual(['forms', 'parperp']);
    expect(r.body.drills.find((d) => d.id === 'alg1m4').sections.map((s) => s.key)).toEqual(['4.1', '4.2', '4.3', '4.5']); // the course skips 4.4
    expect(facts.sections).toEqual([]);
  });

  test('a section ("5.2") is a playbook the server deals from every book that covers it', async () => {
    const r = await req.post('/api/live-drill/host/games').send({ drill: 'alg1m5', playbook: '5.2', mode: 'drive' });
    expect(r.status).toBe(201);
    expect(r.body.playbookName).toBe('Section 5.2');
    const g = G.getGame(r.body.code);
    expect(g.playbook).toBe('5.2');
    for (const p of g.deck.slice(0, 15)) expect(['forms', 'parperp']).toContain(p.playbook);
  });

  test('a wrong code is a 404, a bad name a 400', async () => {
    expect((await req.post('/api/live-drill/play/join').send({ code: 'ZZZZZZ', name: 'A' })).status).toBe(404);
    const g = await host();
    expect((await req.post('/api/live-drill/play/join').send({ code: g.code, name: '' })).status).toBe(400);
  });

  test('a drive, end to end: join, kick off, play, grade, final', async () => {
    const g = await host();
    const p = await join(g.code.toLowerCase(), 'Ana R.');
    const tok = { 'X-Live-Drill-Token': p.token };

    expect((await req.get(`/api/live-drill/play/${g.code}/state`)).status).toBe(401);
    expect((await req.get(`/api/live-drill/play/${g.code}/play`).set(tok)).status).toBe(409); // lobby

    const started = await req.post(`/api/live-drill/host/games/${g.code}/start`);
    expect(started.body.phase).toBe('live');

    const play = await req.get(`/api/live-drill/play/${g.code}/play`).set(tok);
    expect(play.status).toBe(200);
    expect(play.body.n).toBe(1);
    expect(play.body.play.answer).toBeUndefined();
    expect(play.headers['cache-control']).toBe('no-store');

    const answer = G.playAt(G.getGame(g.code), 1).answer;
    const r = await req.post(`/api/live-drill/play/${g.code}/answer`).set(tok).send({ n: 1, k: answer });
    expect(r.body).toMatchObject({ ok: true, gain: 15, answer });
    expect((await req.post(`/api/live-drill/play/${g.code}/answer`).set(tok).send({ n: 1, k: answer })).status).toBe(409);

    const end = await req.post(`/api/live-drill/host/games/${g.code}/end`);
    expect(end.body.phase).toBe('over');
    expect(end.body.final.mvps[0][0]).toMatchObject({ name: 'Ana R.', yards: 15 });
    const mine = await req.get(`/api/live-drill/play/${g.code}/state`).set(tok);
    expect(mine.body.me).toMatchObject({ comp: 1, att: 1 });
  });

  test('a huddle, end to end: the teacher reveals, the student sees how they did', async () => {
    const g = await host({ drill: 'geometry', playbook: 'all', mode: 'huddle', plays: 5 });
    const p = await join(g.code, 'Ben');
    const tok = { 'X-Live-Drill-Token': p.token };
    await req.post(`/api/live-drill/host/games/${g.code}/start`);
    const open = await req.get(`/api/live-drill/play/${g.code}/state`).set(tok);
    expect(open.body.round.n).toBe(1);
    expect(open.body.round.answer).toBeUndefined();
    const k = open.body.round.play.choices[0].k;
    expect((await req.post(`/api/live-drill/play/${g.code}/answer`).set(tok).send({ n: 1, k })).body).toEqual({ locked: true, n: 1 });
    const revealed = await req.get(`/api/live-drill/play/${g.code}/state`).set(tok); // only player → closes at once
    expect(revealed.body.phase).toBe('reveal');
    expect(revealed.body.round.mine.k).toBe(k);
    expect(revealed.body.round.tell).toBeTruthy();
    const next = await req.post(`/api/live-drill/host/games/${g.code}/advance`);
    expect(next.body.round.n).toBe(2);
  });

  test('a heist, end to end: the alarm holds the play back, a streak deals safes, a safe opens, a gadget fires', async () => {
    const g = await host({ drill: 'geometry', playbook: 'all', mode: 'heist', seconds: 120 });
    expect(g.mode).toBe('heist');
    expect(g.rules.heist).toMatchObject({ safeEvery: 3, alarmSec: 6 });
    const p = await join(g.code, 'Ben');
    const tok = { 'X-Live-Drill-Token': p.token };
    await req.post(`/api/live-drill/host/games/${g.code}/start`);
    const game = G.getGame(g.code);
    const ben = game.players.get(p.playerId);
    // a wrong answer: cash off, and /play answers with the alarm instead of a play
    let cur = (await req.get(`/api/live-drill/play/${g.code}/play`).set(tok)).body;
    const wrong = cur.play.choices.find((c) => c.k !== G.playAt(game, cur.n).answer).k;
    const miss = await req.post(`/api/live-drill/play/${g.code}/answer`).set(tok).send({ n: cur.n, k: wrong });
    expect(miss.body.heist).toMatchObject({ step: -50, cash: 0 });
    expect(miss.body.heist.lockUntil).toBeGreaterThan(Date.now());
    const held = await req.get(`/api/live-drill/play/${g.code}/play`).set(tok);
    expect(held.body.play).toBeUndefined();
    expect(held.body.alarm).toBe(miss.body.heist.lockUntil);
    expect((await req.post(`/api/live-drill/play/${g.code}/answer`).set(tok).send({ n: cur.n + 1, k: 'x' })).status).toBe(409);
    ben.lockUntil = 0; // the clock clears it in life; here, by hand
    // three right in a row: the vault
    for (let i = 0; i < 3; i++) {
      cur = (await req.get(`/api/live-drill/play/${g.code}/play`).set(tok)).body;
      const r = await req.post(`/api/live-drill/play/${g.code}/answer`).set(tok).send({ n: cur.n, k: G.playAt(game, cur.n).answer });
      expect(r.body.ok).toBe(true);
      if (i === 2) expect(r.body.heist.safe).toEqual({ n: 1, count: 3 });
    }
    expect((await req.get(`/api/live-drill/play/${g.code}/play`).set(tok)).body).toEqual({ n: cur.n + 1, safe: { n: 1, count: 3 } });
    expect((await req.post(`/api/live-drill/play/${g.code}/safe`).set(tok).send({ pick: 9 })).status).toBe(400);
    ben.safe.dealt[2] = { kind: 'gadget', label: 'Gadget', gadget: 'smoke' };
    const opened = await req.post(`/api/live-drill/play/${g.code}/safe`).set(tok).send({ pick: 2 });
    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({ kind: 'gadget', gadget: { kind: 'smoke' } });
    expect((await req.post(`/api/live-drill/play/${g.code}/safe`).set(tok).send({ pick: 0 })).status).toBe(409);
    const fired = await req.post(`/api/live-drill/play/${g.code}/gadget`).set(tok).send({ id: opened.body.gadget.id });
    expect(fired.body).toMatchObject({ kind: 'smoke', label: 'Smoke bomb' });
    expect((await req.post(`/api/live-drill/play/${g.code}/gadget`).set(tok).send({ id: opened.body.gadget.id })).status).toBe(404);
    const hv = (await req.get(`/api/live-drill/host/games/${g.code}`)).body;
    expect(hv.heist.crew[0]).toMatchObject({ name: 'Ben', cash: 450, safes: 1 });
    expect(hv.heist.effects).toEqual([expect.objectContaining({ kind: 'smoke', by: 'Ben' })]);
    const pv = (await req.get(`/api/live-drill/play/${g.code}/state`).set(tok)).body;
    expect(pv.heist).toMatchObject({ cash: 450, rank: 1, effect: null, gadgets: [] }); // the finder's own screen is clear
  });

  test('knockout arena, end to end: drive to an orb, the server rules it, the pit answers its way back', async () => {
    const K = require('../../utils/liveDrill/knockout');
    // Math Facts only: any other drill is refused before a lobby opens
    expect((await req.post('/api/live-drill/host/games').send({ drill: 'geometry', playbook: 'all', mode: 'knockout' })).status).toBe(400);
    const g = await host({ drill: 'facts', playbook: 'mul', mode: 'knockout', seconds: 120, secondsPerPlay: 10 });
    expect(g.rules.knockout).toMatchObject({ comeback: 4, comebackTotal: 8, roundSec: 10, gateSec: 120 });
    const [a, b, c] = [await join(g.code, 'Ana'), await join(g.code, 'Ben'), await join(g.code, 'Cy')];
    const tok = (p) => ({ 'X-Live-Drill-Token': p.token });
    await req.post(`/api/live-drill/host/games/${g.code}/start`);
    const game = G.getGame(g.code);
    // what a phone is sent: the chips, their paths — and nothing about which are right
    const st = (await req.get(`/api/live-drill/play/${g.code}/state`).set(tok(a))).body;
    expect(st.knockout).toMatchObject({ in: true, alive: 3, of: 3, gateOpen: true });
    expect(st.knockout.round.chips.filter((x) => x.ok !== undefined)).toHaveLength(0);
    expect(st.knockout.spawn).toMatchObject({ round: 1 });
    // a position report is a 204 and lands on the server; a bad token is a 401
    expect((await req.post(`/api/live-drill/play/${g.code}/pos`).set(tok(a)).send({ x: 50, y: 60 })).status).toBe(204);
    expect(game.players.get(a.playerId).ko).toMatchObject({ x: 50, y: 60 });
    expect((await req.post(`/api/live-drill/play/${g.code}/pos`).send({ x: 1, y: 1 })).status).toBe(401);
    // the report carries the car's speed (other screens lead it with that, and bounce off where it really is)
    expect((await req.post(`/api/live-drill/play/${g.code}/pos`).set(tok(a)).send({ x: 52, y: 60, vx: 40, vy: -30 })).status).toBe(204);
    expect(game.players.get(a.playerId).ko).toMatchObject({ x: 52, vx: 40, vy: -30 });
    // power-ups: a gold orb pops in mid-round; drive into it (a claim through /grab), and a ⚡ is spent through /boost
    expect((await req.post(`/api/live-drill/play/${g.code}/boost`).set(tok(a)).send({})).status).toBe(409);
    const pw = game.ko.round.powerups[0];
    expect((await req.get(`/api/live-drill/play/${g.code}/state`).set(tok(a))).body.knockout.round.powerups).toEqual([]); // not yet
    Object.assign(pw, { kind: 'speed', at: Date.now() - 50, t0: Date.now() - 50 }); // (its moment has come; the unit suite times this)
    const pAt = K.chipAt(pw, game.ko.round.world, Date.now());
    Object.assign(game.players.get(a.playerId).ko, { x: pAt.x, y: pAt.y, posAt: Date.now() });
    expect((await req.post(`/api/live-drill/play/${g.code}/grab`).set(tok(a)).send({ round: game.ko.round.n, power: pw.id, x: pAt.x, y: pAt.y })).body).toMatchObject({ power: 'speed', boosts: 1 });
    const seen = (await req.get(`/api/live-drill/play/${g.code}/state`).set(tok(b))).body.knockout;
    expect(seen.round.powerups).toEqual([expect.objectContaining({ id: pw.id, kind: 'speed', taken: 1, by: 'Ana' })]);
    expect((await req.get(`/api/live-drill/play/${g.code}/state`).set(tok(a))).body.knockout).toMatchObject({ boosts: 1 });
    const fired = await req.post(`/api/live-drill/play/${g.code}/boost`).set(tok(a)).send({ x: pAt.x, y: pAt.y });
    expect(fired.status).toBe(200);
    expect(fired.body.boosts).toBe(0);
    expect((await req.post(`/api/live-drill/play/${g.code}/boost`).send({})).status).toBe(401);
    // drive two cars onto the two right orbs (the device reports where it is; the server checks it)
    const grab = async (p) => {
      const r = game.ko.round;
      const chip = r.chips.find((x) => x.ok && !x.by);
      const at = K.chipAt(chip, r.world, Date.now());
      Object.assign(game.players.get(p.playerId).ko, { x: at.x, y: at.y, posAt: Date.now() });
      return req.post(`/api/live-drill/play/${g.code}/grab`).set(tok(p)).send({ round: r.n, chip: chip.id, x: at.x, y: at.y });
    };
    expect((await grab(a)).body).toMatchObject({ ok: true, held: 1 });
    expect((await grab(b)).body).toMatchObject({ ok: true, held: 1 });
    // the round closed on the last right orb: Cy is out, and now every screen is told what the orbs were
    const after = (await req.get(`/api/live-drill/play/${g.code}/state`).set(tok(c))).body;
    expect(after.knockout).toMatchObject({ in: false, alive: 2 });
    expect(after.knockout.round).toMatchObject({ closed: true, out: ['Cy'] });
    expect(after.knockout.round.chips.every((x) => typeof x.ok === 'boolean')).toBe(true);
    // a car in the arena is not dealt a play; the pit is, and its answers are graded Math Facts answers
    expect((await req.get(`/api/live-drill/play/${g.code}/play`).set(tok(a))).status).toBe(409);
    for (let i = 0; i < 4; i++) {
      const cur = (await req.get(`/api/live-drill/play/${g.code}/play`).set(tok(c))).body;
      expect(cur.play.input).toBe('number');
      const r = await req.post(`/api/live-drill/play/${g.code}/answer`).set(tok(c)).send({ n: cur.n, k: G.playAt(game, cur.n).answer });
      expect(r.body).toMatchObject({ ok: true, knockout: { row: i + 1, ready: i === 3 } });
      expect(r.body.knockout.pts).toBeGreaterThan(0);
    }
    const hv = (await req.get(`/api/live-drill/host/games/${g.code}`)).body;
    expect(hv.knockout.bench).toEqual([expect.objectContaining({ name: 'Cy', ready: true })]);
    expect(hv.knockout.champs[0]).toMatchObject({ name: 'Cy' });
    // the teacher ends it: the final names the winner, the Fact Champion and every driver
    const fin = (await req.post(`/api/live-drill/host/games/${g.code}/end`)).body;
    expect(fin.final.knockout.champion).toMatchObject({ name: 'Cy' });
    expect(fin.final.knockout.standings.map((p) => p.name).slice(-1)).toEqual(['Cy']);
    expect(fin.final.facts.students.some((x) => x.name === 'Cy')).toBe(true);
  });

  test('knockout arena with a label drill (Triangle Congruence): a diagram per car, think time, and the answer only at the reveal', async () => {
    const K = require('../../utils/liveDrill/knockout');
    // the host's setup is told which drills the arena can play, and how
    const drills = (await req.get('/api/live-drill/host/drills')).body.drills;
    expect(drills.find((d) => d.id === 'congruence').arena).toBe('labels');
    expect(drills.find((d) => d.id === 'facts').arena).toBe('facts');
    expect(drills.find((d) => d.id === 'geometry').arena).toBeUndefined();
    const g = await host({ drill: 'congruence', playbook: 'all', mode: 'knockout', seconds: 120, secondsPerPlay: 15 });
    expect(g.rules.knockout).toMatchObject({ kind: 'labels', thinkSec: K.TUNE.label.thinkMs / 1000, orbs: ['SSS', 'SAS', 'ASA', 'AAS', 'HL', 'Not ≅'] });
    const [a, b, c] = [await join(g.code, 'Ana'), await join(g.code, 'Ben'), await join(g.code, 'Cy')];
    const tok = (p) => ({ 'X-Live-Drill-Token': p.token });
    await req.post(`/api/live-drill/host/games/${g.code}/start`);
    const game = G.getGame(g.code);
    const r = game.ko.round;
    const car = (p) => game.players.get(p.playerId);
    const need = (p) => K.questionFor(game, car(p), r.n).label;
    // each phone is sent its own picture — and nothing that names the answer
    const st = (await req.get(`/api/live-drill/play/${g.code}/state`).set(tok(a))).body.knockout;
    expect(st.round).toMatchObject({ kind: 'labels', target: null });
    expect(st.round.goAt - st.round.openedAt).toBe(K.TUNE.label.thinkMs);
    expect(st.q.fig).toMatch(/^<svg/);
    expect(Object.keys(st.q).sort()).toEqual(['ask', 'fig', 'n']);
    expect(st.round.chips.filter((x) => x.ok !== undefined)).toHaveLength(0);
    expect((await req.get(`/api/live-drill/play/${g.code}/state`).set(tok(b))).body.knockout.q.fig).not.toBe(st.q.fig);
    // the projector gets no question at all
    expect(JSON.stringify((await req.get(`/api/live-drill/host/games/${g.code}`)).body.knockout)).not.toContain('<svg');
    const grab = async (p, chip) => {
      const at = K.chipAt(chip, r.world, Date.now());
      Object.assign(car(p).ko, { x: at.x, y: at.y, posAt: Date.now() });
      return req.post(`/api/live-drill/play/${g.code}/grab`).set(tok(p)).send({ round: r.n, chip: chip.id, x: at.x, y: at.y });
    };
    const own = (p) => r.chips.find((x) => x.text === need(p) && !x.by);
    // think time: a grab is a 409 until GO
    const early = await grab(a, own(a));
    expect(early.status).toBe(409);
    expect(early.body.message || early.body.error).toMatch(/Not yet/);
    r.goAt = Date.now() - 10; // (GO; the unit suite times this)
    // a wrong label stings and leaves the orb; the car's own makes it safe
    const miss = await grab(a, r.chips.find((x) => x.text !== need(a)));
    expect(miss.body).toMatchObject({ ok: false, label: true });
    expect((await grab(a, own(a))).body).toMatchObject({ ok: true, held: 1 });
    expect(game.ko.round.closed).toBe(false);
    // all but one safe: the round closes, the last car is out, and each phone learns its own answer
    expect((await grab(b, own(b))).body).toMatchObject({ ok: true });
    expect(game.ko.round.closed).toBe(true);
    const after = (await req.get(`/api/live-drill/play/${g.code}/state`).set(tok(c))).body.knockout;
    expect(after.round.out).toEqual(['Cy']);
    expect(after.q).toMatchObject({ label: need(c), got: false });
    expect(after.round.chips.every((x) => x.ok === (x.text === need(c)))).toBe(true);
    // the projector's one to look at: the question Ana missed, no name on it
    const look = (await req.get(`/api/live-drill/host/games/${g.code}`)).body.knockout.look;
    expect(look).toMatchObject({ n: 1, answer: K.questionFor(game, car(a), 1).answer });
    expect(JSON.stringify(look)).not.toContain('Ana');
    const fin = (await req.post(`/api/live-drill/host/games/${g.code}/end`)).body;
    expect(fin.final.knockout).toMatchObject({ kind: 'labels' });
    expect(fin.final.knockout.labels.reduce((t, x) => t + x.asked, 0)).toBe(3);
    expect(fin.final.facts).toBeFalsy(); // not Math Facts: no fact tracker
  });

  test('a grab is the opener\'s own pick — offered only the classmates above, and the server refuses a name below', async () => {
    const g = await host({ drill: 'geometry', playbook: 'all', mode: 'heist', seconds: 120 });
    const amy = await join(g.code, 'Amy'); const ben = await join(g.code, 'Ben'); const cal = await join(g.code, 'Cal');
    const tok = { 'X-Live-Drill-Token': ben.token };
    await req.post(`/api/live-drill/host/games/${g.code}/start`);
    const game = G.getGame(g.code);
    game.players.get(amy.playerId).cash = 5000; game.players.get(cal.playerId).cash = 20; // Amy above Ben, Cal below
    const pb = game.players.get(ben.playerId);
    pb.streak = 2;
    let cur = (await req.get(`/api/live-drill/play/${g.code}/play`).set(tok)).body;
    await req.post(`/api/live-drill/play/${g.code}/answer`).set(tok).send({ n: cur.n, k: G.playAt(game, cur.n).answer });
    pb.safe.dealt[0] = { kind: 'grab', label: 'Grab' };
    const opened = await req.post(`/api/live-drill/play/${g.code}/safe`).set(tok).send({ pick: 0 });
    expect(opened.body.kind).toBe('grab');
    expect(opened.body.choose.map((t) => t.name)).toEqual(['Amy']); // never Cal, never Ben himself
    cur = (await req.get(`/api/live-drill/play/${g.code}/play`).set(tok)).body;
    expect(cur.pick).toMatchObject({ kind: 'grab' });
    expect(cur.play).toBeUndefined();
    expect((await req.post(`/api/live-drill/play/${g.code}/target`).set(tok).send({ id: cal.playerId })).status).toBe(400);
    expect((await req.post(`/api/live-drill/play/${g.code}/target`).set(tok).send({ id: ben.playerId })).status).toBe(400);
    const hit = await req.post(`/api/live-drill/play/${g.code}/target`).set(tok).send({ id: amy.playerId });
    expect(hit.body).toMatchObject({ kind: 'grab', target: 'Amy', amount: 1000 });
    expect(game.players.get(amy.playerId).cash).toBe(4000);
    expect(game.players.get(cal.playerId).cash).toBe(20);
    expect((await req.post(`/api/live-drill/play/${g.code}/target`).set(tok).send({ id: amy.playerId })).status).toBe(409); // nothing pending
    expect((await req.get(`/api/live-drill/play/${g.code}/play`).set(tok)).body.play).toBeDefined();
  });

  test('a graded fluency run, end to end: the server deals, times and grades; a guest is scored and saved nowhere', async () => {
    expect(isLiveDrillPlayPath('/live-drill/run/abc/play')).toBe(true); // off the global apiLimiter like /play
    const hub = await req.get('/api/live-drill/solo/hubs/geometry');
    expect(hub.body.games.find((g) => g.drill === 'congruence')).toMatchObject({ graded: true, name: 'Congruence Fluency' });
    expect((await req.post('/api/live-drill/run').send({ drill: 'geometry', book: 'all', seconds: 60 })).status).toBe(400); // not a graded game
    const start = await req.post('/api/live-drill/run').send({ drill: 'congruence', book: 'basic', seconds: 60 });
    expect(start.status).toBe(200);
    expect(start.body).toMatchObject({ drill: 'congruence', playbook: 'basic', seconds: 60, scoring: { gains: [6, 4, 2] } });
    const id = start.body.id;
    const seed = soloRun._seedOf(id);
    const p1 = await req.get(`/api/live-drill/run/${id}/play`);
    expect(p1.body.n).toBe(1);
    expect(p1.body.play.answer).toBeUndefined();
    const full = dealPlay('congruence', 'basic', seed, 1, []);
    expect(p1.body.play.id).toBe(full.id);
    const right = await req.post(`/api/live-drill/run/${id}/answer`).send({ n: 1, k: full.answer });
    expect(right.body).toMatchObject({ ok: true, tier: 0, gain: 6, score: 6, streak: 1 });
    expect(right.body.revealCard).toMatch(/<svg/);
    expect((await req.post(`/api/live-drill/run/${id}/answer`).send({ n: 1, k: full.answer })).status).toBe(409);
    const p2 = await req.get(`/api/live-drill/run/${id}/play`);
    const full2 = dealPlay('congruence', 'basic', seed, 2, [full.id].slice(0, RECENT));
    const wrong = await req.post(`/api/live-drill/run/${id}/answer`).send({ n: 2, k: full2.choices.find((c) => c.k !== full2.answer).k });
    expect(p2.body.n).toBe(2);
    expect(wrong.body).toMatchObject({ ok: false, gain: -2, score: 4, streak: 0 });
    const fin = await req.post(`/api/live-drill/run/${id}/finish`).send({});
    expect(fin.body).toMatchObject({ score: 4, right: 1, att: 2, saved: false });
    expect((await req.get(`/api/live-drill/run/${id}/play`)).status).toBe(409);
    expect((await req.get('/api/live-drill/run/nope/play')).status).toBe(404);
    // a guest gets the empty leaderboard shape, never an error
    const lb = await req.get('/api/live-drill/run/leaderboard?drill=congruence&book=basic&seconds=60');
    expect(lb.body).toEqual({ signedIn: false, saves: false, classes: [], mine: null });
  });

  test('a student\'s graded run is filed and shows on their class leaderboard, classmates by first name and last initial', async () => {
    const DrillResult = require('../../models/drillResult');
    DrillResult._rows.length = 0;
    // a classmate's earlier graded best, and a self-reported round that must NOT count
    DrillResult._rows.push({ userId: 'stu-other', drill: 'congruence', playbook: 'all', seconds: 60, score: 50, right: 9, attempted: 10, graded: true });
    DrillResult._rows.push({ userId: 'stu-other', drill: 'congruence', playbook: 'all', seconds: 60, score: 9999, right: 99, attempted: 99, graded: false });
    const stu = { 'X-Test-Student': 'stu-other' };
    const start = await req.post('/api/live-drill/run').set(stu).send({ drill: 'congruence', book: 'all', seconds: 60 });
    const id = start.body.id; const seed = soloRun._seedOf(id);
    let recent = [];
    for (let n = 1; n <= 3; n++) {
      await req.get(`/api/live-drill/run/${id}/play`).set(stu);
      const full = dealPlay('congruence', 'all', seed, n, recent); recent = [full.id, ...recent].slice(0, RECENT);
      expect((await req.post(`/api/live-drill/run/${id}/answer`).set(stu).send({ n, k: full.answer })).body.ok).toBe(true);
    }
    const fin = await req.post(`/api/live-drill/run/${id}/finish`).set(stu).send({});
    expect(fin.body).toMatchObject({ score: 18, right: 3, att: 3, saved: true, best: { score: 50 } });
    const filed = DrillResult._rows.find((r) => r.graded && r.score === 18);
    expect(filed).toMatchObject({ userId: 'stu-other', hub: 'geometry', drill: 'congruence', playbook: 'all', seconds: 60, graded: true });
    const lb = await req.get('/api/live-drill/run/leaderboard?drill=congruence&book=all&seconds=60').set(stu);
    expect(lb.body.saves).toBe(true);
    expect(lb.body.mine).toEqual({ score: 50, rounds: 2 }); // the graded best, never the 9999
    expect(lb.body.classes).toHaveLength(1); // class-2, Olivia's class
    expect(lb.body.classes[0]).toMatchObject({ name: 'Geometry', played: 1, students: 1, you: { rank: 1, score: 50 } });
    expect(lb.body.classes[0].top).toEqual([{ rank: 1, name: 'Olivia P.', score: 50, you: true }]);
    // a different selection is a different board
    const other = await req.get('/api/live-drill/run/leaderboard?drill=congruence&book=right&seconds=60').set(stu);
    expect(other.body.classes[0].top).toEqual([]);
    expect(other.body.mine).toBeNull();
  });

  test('the Arcade catalogue is public, and /me tells the page whether a teacher is looking', async () => {
    const cat = await req.get('/api/live-drill/solo/arcade');
    expect(cat.status).toBe(200);
    expect(cat.body.games.map((g) => g.id)).toEqual(['drive', 'huddle', 'hill', 'heist', 'knockout']);
    expect(cat.body.hubs.length).toBeGreaterThan(0);
    expect(cat.body.tests.map((t) => t.id)).toEqual(['act', 'sat', 'preact']);
    const guest = await req.get('/api/live-drill/solo/me');
    expect(guest.body).toEqual({ signedIn: false, saves: false, best: null });
  });

  test('a game belongs to the teacher who hosted it', async () => {
    const g = await host();
    const other = await req.get(`/api/live-drill/host/games/${g.code}`).set('X-Test-User', 'teacher-2');
    expect(other.status).toBe(404);
    expect((await req.post(`/api/live-drill/host/games/${g.code}/start`).set('X-Test-User', 'teacher-2')).status).toBe(404);
  });

  test('a teacher who closed the projector gets back in: their own games are listed, nobody else\'s', async () => {
    // (owner, 2026-11-19: "I accidentally exited out of the projector screen and there was no obvious way to get back in")
    expect((await req.get('/api/live-drill/host/games')).body).toEqual({ games: [] });
    const g = await host({ drill: 'facts', playbook: 'mul', mode: 'knockout' });
    await join(g.code, 'Ana');
    await req.post(`/api/live-drill/host/games/${g.code}/start`);
    const mine = await req.get('/api/live-drill/host/games');
    expect(mine.status).toBe(200);
    expect(mine.headers['cache-control']).toBe('no-store');
    expect(mine.body.games).toEqual([expect.objectContaining({ code: g.code, mode: 'knockout', phase: 'live', players: 1, drillTitle: g.drillTitle })]);
    expect((await req.get('/api/live-drill/host/games').set('X-Test-User', 'teacher-2')).body.games).toEqual([]);
    // the list is how the page gets back in: the same state as before, by code
    expect((await req.get(`/api/live-drill/host/games/${g.code}`)).body).toMatchObject({ code: g.code, phase: 'live' });
    // a finished game stays on the list (the results are on its final screen) for half an hour, below any live one
    const g2 = await host({ drill: 'facts', playbook: 'add', mode: 'drive' });
    await req.post(`/api/live-drill/host/games/${g.code}/end`);
    const after = (await req.get('/api/live-drill/host/games')).body.games;
    expect(after.map((x) => [x.code, x.phase])).toEqual([[g2.code, 'lobby'], [g.code, 'over']]);
    G.getGame(g.code).endedAt = Date.now() - G.RECENT_OVER_MS - 1000;
    expect((await req.get('/api/live-drill/host/games')).body.games.map((x) => x.code)).toEqual([g2.code]);
  });

  test('the teacher can move and remove names in the lobby', async () => {
    const g = await host();
    const p = await join(g.code, 'Kid');
    const moved = await req.post(`/api/live-drill/host/games/${g.code}/players/${p.playerId}/team`).send({ team: 1 });
    expect(moved.body.players[0].team).toBe(1);
    await req.post(`/api/live-drill/host/games/${g.code}/players/${p.playerId}/kick`);
    expect((await req.get(`/api/live-drill/play/${g.code}/state`).set('X-Live-Drill-Token', p.token)).status).toBe(401);
  });
});

describe('class games, the chat banner and run it back', () => {
  const req = supertest(makeApp());
  const asMarcus = { 'X-Test-Student': 'stu-marcus' };

  test('the host picks from their own classes, and only those', async () => {
    const r = await req.get('/api/live-drill/host/classes');
    expect(r.body.classes).toEqual([{ id: 'class-1', name: 'Algebra 1 · P3', students: 1, hub: 'algebra' }]);
    const theirs = await req.post('/api/live-drill/host/games').send({ drill: 'algebra', mode: 'drive', classId: 'class-2' });
    expect(theirs.status).toBe(404);
  });

  test('a class game shows on an enrolled student’s chat screen, and nowhere else', async () => {
    expect((await req.get('/api/live-drill/mine').set(asMarcus)).body).toEqual({ student: true, name: 'Marcus T.', games: [] });
    const g = (await req.post('/api/live-drill/host/games').send({ drill: 'algebra', mode: 'huddle', classId: 'class-1' })).body;
    expect(g.className).toBe('Algebra 1 · P3');

    const mine = await req.get('/api/live-drill/mine').set(asMarcus);
    expect(mine.headers['cache-control']).toBe('no-store');
    expect(mine.body.games).toEqual([expect.objectContaining({ code: g.code, className: 'Algebra 1 · P3', mode: 'huddle' })]);
    expect((await req.get('/api/live-drill/mine').set({ 'X-Test-Student': 'stu-other' })).body.games).toEqual([]);
    expect((await req.get('/api/live-drill/mine')).body).toEqual({ student: false, name: null, games: [] }); // a teacher
  });

  test('a signed-in student joins with their account name, once, from any device', async () => {
    const g = (await req.post('/api/live-drill/host/games').send({ drill: 'geometry', mode: 'drive', classId: 'class-1' })).body;
    const first = await req.post('/api/live-drill/mine/join').set(asMarcus).send({ code: g.code });
    expect(first.status).toBe(201);
    expect(first.body.name).toBe('Marcus T.');
    const second = await req.post('/api/live-drill/mine/join').set(asMarcus).send({ code: g.code.toLowerCase() });
    expect(second.body.playerId).toBe(first.body.playerId);
    const host = await req.get(`/api/live-drill/host/games/${g.code}`);
    expect(host.body.players).toEqual([expect.objectContaining({ name: 'Marcus T.', linked: true })]);
    // the token it hands back drives the public player routes like any other
    expect((await req.get(`/api/live-drill/play/${g.code}/state`).set('X-Live-Drill-Token', second.body.token)).body.me.name).toBe('Marcus T.');
    // a teacher signed in on the same browser gets the name form instead
    expect((await req.post('/api/live-drill/mine/join').send({ code: g.code })).status).toBe(403);
  });

  test('the lobby serves a QR code image, to the host only', async () => {
    const g = (await req.post('/api/live-drill/host/games').send({ drill: 'algebra', mode: 'drive' })).body;
    const r = await req.get(`/api/live-drill/host/games/${g.code}/qr.svg`).buffer(true).parse((res, cb) => {
      let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => cb(null, d));
    });
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/image\/svg\+xml/);
    expect(r.body).toMatch(/^<svg/);
    expect((await req.get(`/api/live-drill/host/games/${g.code}/qr.svg`).set('X-Test-User', 'teacher-2')).status).toBe(404);
  });

  test('run it back keeps the code and every seat', async () => {
    const g = (await req.post('/api/live-drill/host/games').send({ drill: 'algebra', mode: 'drive' })).body;
    const p = (await req.post('/api/live-drill/play/join').send({ code: g.code, name: 'Ana' })).body;
    await req.post(`/api/live-drill/host/games/${g.code}/start`);
    expect((await req.post(`/api/live-drill/host/games/${g.code}/rematch`)).status).toBe(409);
    await req.post(`/api/live-drill/host/games/${g.code}/end`);
    const again = await req.post(`/api/live-drill/host/games/${g.code}/rematch`);
    expect(again.body).toMatchObject({ code: g.code, phase: 'lobby', gameNumber: 2 });
    expect((await req.get(`/api/live-drill/play/${g.code}/state`).set('X-Live-Drill-Token', p.token)).body.phase).toBe('lobby');
  });
});

describe('every game, played alone against the computer', () => {
  const req = supertest(makeApp());
  const R = require('../../utils/liveDrill/rivals');
  const DrillResult = require('../../models/drillResult');
  const tok = (s) => ({ 'X-Live-Drill-Token': s.token });
  const open = (body, headers = {}) => req.post('/api/live-drill/play/solo').set(headers).send({ drill: 'facts', book: 'mul', mode: 'heist', hub: 'algebra', device: 'device-abcdef12', ...body });

  test('the practice page is told which games a drill can be played as, the levels, and how many rivals each seats', async () => {
    const hub = (await req.get('/api/live-drill/solo/hubs/algebra')).body;
    expect(hub.versus).toEqual({ levels: [{ id: 'easy', name: 'Easy' }, { id: 'medium', name: 'Medium' }, { id: 'hard', name: 'Hard' }], level: 'medium', rivals: R.RIVALS });
    const by = Object.fromEntries(hub.games.map((g) => [g.drill, g.arena]));
    expect(by.facts).toEqual(['all', 'add', 'sub', 'mul', 'div']); // Knockout Arena builds orbs for these
    expect(by.algebra).toBe(false);
    const geo = (await req.get('/api/live-drill/solo/hubs/geometry')).body;
    expect(geo.games.find((g) => g.drill === 'congruence').arena).toBe(true);
    // every game on the Arcade's list has a rival count
    const arcade = (await req.get('/api/live-drill/solo/arcade')).body;
    for (const g of arcade.games) expect(hub.versus.rivals[g.id]).toBeGreaterThanOrEqual(1);
  });

  test('a guest opens a game, starts it, and plays it on the ordinary player routes — no teacher, no code to type', async () => {
    const made = await open({ level: 'easy' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ name: 'You', team: 0 });
    const code = made.body.code;
    const lobby = (await req.get(`/api/live-drill/play/${code}/state`).set(tok(made.body))).body;
    expect(lobby).toMatchObject({ phase: 'lobby', mode: 'heist', solo: { level: 'easy', hub: 'algebra', rivals: R.RIVALS.heist, saves: false } });
    // no host exists for it: the teacher routes cannot see it, start it or end it
    expect((await req.get(`/api/live-drill/host/games/${code}`)).status).toBe(404);
    expect((await req.post(`/api/live-drill/host/games/${code}/start`)).status).toBe(404);
    expect((await req.get('/api/live-drill/host/games')).body.games || []).toEqual([]);
    // the student starts it
    const live = await req.post(`/api/live-drill/play/${code}/begin`).set(tok(made.body));
    expect(live.status).toBe(200);
    expect(live.body.phase).toBe('live');
    expect((await req.post(`/api/live-drill/play/${code}/begin`).set(tok(made.body))).status).toBe(409);
    const cur = (await req.get(`/api/live-drill/play/${code}/play`).set(tok(made.body))).body;
    expect(cur.play.answer).toBeUndefined();
    const game = G.getGame(code);
    const ans = await req.post(`/api/live-drill/play/${code}/answer`).set(tok(made.body)).send({ n: cur.n, k: G.playAt(game, cur.n).answer });
    expect(ans.body).toMatchObject({ ok: true });
    expect((await req.post(`/api/live-drill/play/${code}/next`).set(tok(made.body))).status).toBe(409); // not a Huddle
    // it cannot be run back mid-game; once over it can, at another level
    expect((await req.post(`/api/live-drill/play/${code}/again`).set(tok(made.body)).send({})).status).toBe(409);
    G.endGame(game);
    const again = await req.post(`/api/live-drill/play/${code}/again`).set(tok(made.body)).send({ level: 'hard' });
    expect(again.body).toMatchObject({ phase: 'lobby', gameNumber: 2, solo: { level: 'hard' } });
    G.endGame(game);
  });

  test('what is refused: a drill that is not on a practice page, an unknown game, an arena that cannot play the drill, a stranger\'s token', async () => {
    expect((await open({ drill: 'nope' })).status).toBe(400);
    expect((await open({ mode: 'chess' })).status).toBe(400);
    expect((await open({ drill: 'algebra', book: 'all', mode: 'knockout' })).status).toBe(400);
    const made = await open({ mode: 'drive' });
    expect((await req.post(`/api/live-drill/play/${made.body.code}/begin`)).status).toBe(401);
    expect((await req.post(`/api/live-drill/play/${made.body.code}/begin`).set({ 'X-Live-Drill-Token': 'x'.repeat(32) })).status).toBe(401);
  });

  test('a class game cannot be started, advanced or run back from a phone', async () => {
    const g = (await req.post('/api/live-drill/host/games').send({ drill: 'facts', playbook: 'mul', mode: 'huddle' })).body;
    const p = (await req.post('/api/live-drill/play/join').send({ code: g.code, name: 'Ana' })).body;
    for (const path of ['begin', 'next', 'again']) {
      const r = await req.post(`/api/live-drill/play/${g.code}/${path}`).set(tok(p)).send({});
      expect(r.status).toBe(403);
    }
    expect(G.getGame(g.code).phase).toBe('lobby');
  });

  test('one game per device: a second one closes the first', async () => {
    const a = await open({ device: 'same-device-0001' });
    const b = await open({ device: 'same-device-0001', mode: 'hill' });
    expect((await req.get(`/api/live-drill/play/${a.body.code}/state`).set(tok(a.body))).status).toBe(404);
    expect((await req.get(`/api/live-drill/play/${b.body.code}/state`).set(tok(b.body))).status).toBe(200);
  });

  test('a signed-in student plays under their account name, and the finished game is filed with the game it was played as', async () => {
    const before = DrillResult._rows.length;
    const made = await open({ mode: 'hill' }, { 'X-Test-Student': 'stu-marcus' });
    expect(made.body.name).toBe('Marcus T.');
    const code = made.body.code;
    const st = (await req.post(`/api/live-drill/play/${code}/begin`).set(tok(made.body))).body;
    expect(st.solo.saves).toBe(true);
    const game = G.getGame(code);
    for (let i = 0; i < 4; i++) {
      const cur = (await req.get(`/api/live-drill/play/${code}/play`).set(tok(made.body))).body;
      // The third answer is wrong on purpose: one MORE than the key. (A
      // literal '0' was the right answer whenever the fact was 0 × n — about
      // 1 run in 22 — and the round was then filed as 4 right, not 3.)
      const key = G.playAt(game, cur.n).answer;
      await req.post(`/api/live-drill/play/${code}/answer`).set(tok(made.body)).send({ n: cur.n, k: i === 2 ? String(Number(key) + 1) : key });
    }
    G.endGame(game);
    await new Promise((r) => setImmediate(r));
    const rows = DrillResult._rows.slice(before);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: 'stu-marcus', hub: 'algebra', drill: 'facts', playbook: 'mul', mode: 'hill', graded: true, right: 3, attempted: 4 });
    // a guest's game files nothing
    const guest = await open({ mode: 'hill', device: 'guest-device-0002' });
    await req.post(`/api/live-drill/play/${guest.body.code}/begin`).set(tok(guest.body));
    const gg = G.getGame(guest.body.code);
    const cur = (await req.get(`/api/live-drill/play/${guest.body.code}/play`).set(tok(guest.body))).body;
    await req.post(`/api/live-drill/play/${guest.body.code}/answer`).set(tok(guest.body)).send({ n: cur.n, k: G.playAt(gg, cur.n).answer });
    G.endGame(gg);
    await new Promise((r) => setImmediate(r));
    expect(DrillResult._rows.slice(before)).toHaveLength(1);
  });

  test('a game against the computer never enters a personal best or a class leaderboard', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../routes/liveDrill.js'), 'utf8');
    expect(src).toMatch(/const CLASSIC = \{ mode: \{ \$in: \[null, ''\] \} \};/);
    // the two bests of the classic drill, the best of a graded run, and the leaderboard's match
    expect(src.match(/\.\.\.CLASSIC/g)).toHaveLength(4);
  });
});

describe('solo practice (/drill/<hub>)', () => {
  const req = supertest(makeApp());

  test('a hub lists its games with playbooks, clock and scoring — no account needed', async () => {
    const r = await req.get('/api/live-drill/solo/hubs/algebra');
    expect(r.status).toBe(200);
    expect(r.body.games.map((g) => g.drill)).toEqual(['algebra', 'alg1m1', 'alg1m2', 'alg1m3', 'alg1m4', 'alg1m5', 'alg1m6', 'alg1s1', 'alg1m7', 'alg1m8', 'alg1m9', 'alg1m10', 'alg1m11', 'alg1m12', 'alg1m13', 'facts']);
    const facts = r.body.games.find((g) => g.drill === 'facts');
    expect(facts.typed).toBe(true);
    expect(facts.scoring).toEqual({ gains: [6, 4, 2], withinMs: [3000, 6000], miss: 2 });
    expect(r.body.hubs.map((h) => h.id)).toEqual(['algebra', 'geometry', 'algebra2']);
    expect((await req.get('/api/live-drill/solo/hubs')).body.hubs).toHaveLength(3);
    const a2 = await req.get('/api/live-drill/solo/hubs/algebra2');
    // the course drill, then the teacher's unit reviews in teaching order, then Math Facts
    expect(a2.body.games.map((g) => g.drill)).toEqual(['alg2', 'alg2u0', 'alg2u1', 'alg2u2', 'alg2u3', 'alg2u4', 'alg2s1', 'facts']);
    expect(a2.body.games[3].sections.map((s) => s.key)).toEqual(['2.1', '2.2', '2.3']);
    expect(a2.body.games[0].playbooks.map((b) => b.key)).toEqual(['all', 'quad', 'poly', 'rad', 'exp', 'rational', 'func', 'seq']);
  });

  test('search finds a playbook by topic, publicly, and names the page it lives on', async () => {
    // two courses teach it; the page the box is on (hub=) says whose lesson comes first
    const r = await req.get('/api/live-drill/solo/search?q=completing%20the%20square&hub=algebra');
    expect(r.status).toBe(200);
    expect(r.body.q).toBe('completing the square');
    expect(r.body.results[0]).toMatchObject({ drill: 'alg1m11', key: 'roots', hub: 'algebra' });
    expect(r.body.results[1]).toMatchObject({ drill: 'alg2u4', key: 'l2', hub: 'algebra2' });
    const other = await req.get('/api/live-drill/solo/search?q=completing%20the%20square&hub=algebra2');
    expect(other.body.results[0]).toMatchObject({ drill: 'alg2u4', key: 'l2', hub: 'algebra2' });
    const none = await req.get('/api/live-drill/solo/search?q=completing%20the%20square');
    expect(none.body.results.slice(0, 2).map((x) => x.drill).sort()).toEqual(['alg1m11', 'alg2u4']);
    const hub = await req.get(`/api/live-drill/solo/hubs/${r.body.results[0].hub}`);
    expect(hub.body.games.find((g) => g.drill === 'alg1m11').playbooks.some((b) => b.key === 'roots')).toBe(true);
    expect((await req.get('/api/live-drill/solo/search')).body.results).toEqual([]);
    expect((await req.get('/api/live-drill/solo/search?q=xyzzy')).body.results).toEqual([]);
  });

  test('an unknown hub is a 404, prototype names included', async () => {
    for (const h of ['calculus', 'constructor', '__proto__', 'toString']) {
      expect((await req.get(`/api/live-drill/solo/hubs/${h}`)).status).toBe(404);
    }
  });

  test('plays come whole (answer and tell) and page two continues page one', async () => {
    const q = '/api/live-drill/solo/plays?drill=hgeo3&book=coord&seed=Abc12345';
    const a = await req.get(`${q}&from=0`);
    expect(a.status).toBe(200);
    expect(a.body.plays).toHaveLength(40);
    expect(a.body.plays.every((p) => p.answer != null && p.tell && p.revealCard && p.playbook === 'coord')).toBe(true);
    const b = await req.get(`${q}&from=30`);
    expect(b.body.plays.slice(0, 10).map((p) => p.card)).toEqual(a.body.plays.slice(30).map((p) => p.card));
  });

  test('Math Facts takes a focus — every fact has one of the numbers — and nothing else does', async () => {
    const hub = await req.get('/api/live-drill/solo/hubs/algebra');
    expect(hub.body.games.find((g) => g.drill === 'facts').focusable.books).toEqual(['all', 'add', 'sub', 'mul', 'div']);
    expect(hub.body.games.find((g) => g.drill === 'alg1m3').focusable).toBeUndefined();
    const r = await req.get('/api/live-drill/solo/plays?drill=facts&book=mul&seed=Abc12345&focus=2,5,10');
    expect(r.body.plays.every((p) => [p.fact.a, p.fact.b].some((n) => [2, 5, 10].includes(n)))).toBe(true);
    // junk in the list is dropped, not an error; a focus on a playbook that can't take one is ignored
    const j = await req.get('/api/live-drill/solo/plays?drill=facts&book=mul&seed=Abc12345&focus=7,x,99');
    expect(j.body.plays.every((p) => [p.fact.a, p.fact.b].includes(7))).toBe(true);
    const sq = await req.get('/api/live-drill/solo/plays?drill=facts&book=sq&seed=Abc12345&focus=7');
    const plain = await req.get('/api/live-drill/solo/plays?drill=facts&book=sq&seed=Abc12345');
    expect(sq.body.plays.map((p) => p.card)).toEqual(plain.body.plays.map((p) => p.card));
  });

  test('only hub games, a sane seed and a bounded position are dealt', async () => {
    const bad = ['drill=nope&seed=Abc12345', 'drill=facts&seed=short', 'drill=facts&seed=bad%20seed%21', 'drill=facts&seed=Abc12345&from=-1',
      'drill=facts&seed=Abc12345&from=1e9', 'drill=facts&seed=Abc12345&from=2.5'];
    for (const q of bad) expect((await req.get(`/api/live-drill/solo/plays?${q}`)).status).toBe(400);
    // an unknown playbook falls back to the whole bank rather than failing
    expect((await req.get('/api/live-drill/solo/plays?drill=facts&book=zzz&seed=Abc12345')).status).toBe(200);
  });
});

describe('app wiring', () => {
  const routes = fs.readFileSync(path.join(__dirname, '../../config/routes.js'), 'utf8');

  test('the player router is mounted before the /api isAuthenticated catch-alls', () => {
    const code = routes.split('\n').map((l) => (/^\s*\/\//.test(l) ? '' : l)).join('\n'); // comments mention the catch-all too
    const mount = code.indexOf("app.use('/api/live-drill/play'");
    const catchAll = code.indexOf("app.use('/api', isAuthenticated");
    expect(mount).toBeGreaterThan(0);
    expect(catchAll).toBeGreaterThan(0);
    expect(mount).toBeLessThan(catchAll);
    expect(routes).toMatch(/app\.use\('\/api\/live-drill\/host', isAuthenticated, isTeacher,/);
    // solo practice is public too: same rule
    const solo = code.indexOf("app.use('/api/live-drill/solo'");
    expect(solo).toBeGreaterThan(0);
    expect(solo).toBeLessThan(catchAll);
    expect(routes).toMatch(/app\.get\(\['\/drill', '\/drill\/:hub'\]/);
  });

  test('the Fact Fluency page is teacher-only, like the data behind it', () => {
    expect(routes).toMatch(/app\.get\(\['\/fact-fluency', '\/fact-fluency\.html'\], isAuthenticated, isTeacher,/);
  });

  test('player calls skip the global limiter; host calls do not', () => {
    expect(isLiveDrillPlayPath('/live-drill/play/join')).toBe(true);
    expect(isLiveDrillPlayPath('/live-drill/play/ABC123/answer')).toBe(true);
    expect(isLiveDrillPlayPath('/live-drill/host/games')).toBe(false);
    expect(isLiveDrillPlayPath('/live-drill/solo/plays')).toBe(true);
    expect(isLiveDrillPlayPath('/live-drill/solo/hubs/algebra')).toBe(true);
    const mw = fs.readFileSync(path.join(__dirname, '../../config/middleware.js'), 'utf8');
    expect(mw).toMatch(/isLiveDrillPlayPath\(req\.path\)/);
  });

  test('the signed-in student router requires a session and is NOT CSRF-exempt', () => {
    expect(routes).toMatch(/app\.use\('\/api\/live-drill\/mine', isAuthenticated,/);
    const csrf = fs.readFileSync(path.join(__dirname, '../../middleware/csrf.js'), 'utf8');
    expect(csrf).not.toMatch(/'\/api\/live-drill\/mine'/);
    expect(isLiveDrillPlayPath('/live-drill/mine/join')).toBe(false);
    // The banner's poll is exempt from the global limiter (exact path — the join is not).
    const mw = fs.readFileSync(path.join(__dirname, '../../config/middleware.js'), 'utf8');
    expect(mw).toMatch(/'\/live-drill\/mine',/);
  });

  test('the chat screen loads the banner, outside the bundles', () => {
    const chat = fs.readFileSync(path.join(__dirname, '../../public/chat.html'), 'utf8');
    expect(chat).toMatch(/<script defer src="\/js\/live-drill\/chat-banner\.js/);
  });

  test('the student page never uses csrfFetch (its 401 would send a guest to the login page)', () => {
    const play = fs.readFileSync(path.join(__dirname, '../../public/js/live-drill/play.js'), 'utf8');
    expect(play).not.toMatch(/csrfFetch\(/);
    expect(play).toMatch(/addCsrfToken\(/);
  });

  test('player calls are CSRF-exempt; host calls are not', () => {
    const csrf = fs.readFileSync(path.join(__dirname, '../../middleware/csrf.js'), 'utf8');
    expect(csrf).toMatch(/'\/api\/live-drill\/play'/);
    expect(csrf).not.toMatch(/'\/api\/live-drill\/host'/);
  });
});
