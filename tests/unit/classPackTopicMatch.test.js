/**
 * CLASS PACK TOPIC MATCH — a class pack is about the skill the teacher asked
 * for, or it is not printed.
 *
 * Owner-hit (2026-11-30): the "Skill / Topic" box in Class Practice Packs sent
 * its text to the server as an exact skillId. "functions" and "Function
 * Parent" are not skill ids, so:
 *
 *   selectProblemsForPack matched 0 problems
 *     → fell through to selectFallbackProblems (any item in the grade band)
 *     → "functions — On Level" printed fraction arithmetic
 *     → "Function Parent — Approaching" printed K-2 fact families
 *
 * and each sheet was headed by the topic it did not contain. Nothing errored.
 * Three seams keep that from coming back: typed text resolves to catalog
 * skills (packTopicResolver), a class request naming a non-skill is refused
 * with suggestions, and a class select is strict — no grade-band fallback.
 */

const router = require('../../routes/practicePack');
const Skill = require('../../models/skill');
const Problem = require('../../models/problem');
const { rankSkills, resolveTopic, stem } = require('../../utils/packTopicResolver');
const taxonomy = require('../../seeds/unified-taxonomy/math_taxonomy.json');

const { selectProblemsForPack, resolveClassPackSkills } = router.__helpers;

const CATALOG = taxonomy.skills.map(s => ({
  skillId: s.skill_id, displayName: s.name, description: s.desc, grade: s.grade,
}));
const names = (q, n = 50) => rankSkills(q, CATALOG).slice(0, n).map(r => r.skill.displayName);

/** A chainable stand-in for a Mongoose query that resolves to `value`. */
const query = (value) => {
  const q = { select: () => q, lean: () => q, limit: () => q, then: (ok, bad) => Promise.resolve(value).then(ok, bad) };
  return q;
};

afterEach(() => jest.restoreAllMocks());

describe('typed topics resolve to catalog skills', () => {
  test('"functions" finds function skills — and nothing about fractions', () => {
    const found = names('functions');
    expect(found.length).toBeGreaterThan(5);
    for (const n of found.slice(0, 12)) expect(n).toMatch(/function/i);
    expect(found.join(' ')).not.toMatch(/fraction/i);
  });

  test('"Function Parent" (words in either order) lands on function skills, not fact families', () => {
    const found = names('Function Parent');
    expect(found.length).toBeGreaterThan(0);
    for (const n of found) expect(n).toMatch(/function/i);
    expect(names('parent functions')).toEqual(found);
  });

  test('every word must match before partial matches are offered', () => {
    // "linear" alone would pull in linear functions, linear inequalities…
    for (const n of names('linear-equations', 4)) expect(n).toMatch(/linear/i);
    for (const n of names('linear-equations', 4)) expect(n).toMatch(/equation/i);
  });

  test('plurals and gerunds are folded', () => {
    expect(stem('functions')).toBe('function');
    expect(stem('inequalities')).toBe('inequality');
    expect(stem('adding')).toBe('add');
    expect(stem('plotting')).toBe('plot');
    expect(stem('string')).toBe('string');
    expect(names('adding fractions', 1)[0]).toMatch(/add.*fraction/i);
  });

  test('an exact skill id still wins outright', () => {
    expect(rankSkills('MS.FNC.3', CATALOG)[0].skill.skillId).toBe('MS.FNC.3');
  });

  test('the plainest name leads a tie', () => {
    expect(names('slope', 1)).toEqual(['Slope']);
  });

  test('nonsense and empty input match nothing', () => {
    expect(rankSkills('zzqx', CATALOG)).toEqual([]);
    expect(rankSkills('', CATALOG)).toEqual([]);
    expect(rankSkills('   ', CATALOG)).toEqual([]);
  });
});

describe('resolveTopic only offers skills that can fill a sheet', () => {
  const FakeSkill = { find: () => query(CATALOG) };

  test('a matching skill with no items in the bank is not offered', async () => {
    const FakeProblem = { aggregate: async () => [{ _id: 'MS.FNC.3', n: 14 }] };
    const out = await resolveTopic('slope', { Skill: FakeSkill, Problem: FakeProblem });
    expect(out).toEqual([expect.objectContaining({ skillId: 'MS.FNC.3', displayName: 'Slope', problemCount: 14 })]);
  });

  test('an empty bank offers nothing rather than something unrelated', async () => {
    const out = await resolveTopic('functions', { Skill: FakeSkill, Problem: { aggregate: async () => [] } });
    expect(out).toEqual([]);
  });
});

describe('a class request must name real skills', () => {
  test('free text is refused with suggestions, not turned into a pack', async () => {
    jest.spyOn(Skill, 'findOne').mockImplementation(() => query(null));
    jest.spyOn(Skill, 'find').mockImplementation(() => query(CATALOG));
    jest.spyOn(Problem, 'aggregate').mockResolvedValue([{ _id: 'MS.FNC.5', n: 9 }]);

    const out = await resolveClassPackSkills('functions');
    expect(out.status).toBe(404);
    expect(out.error.code).toBe('UNKNOWN_SKILL');
    expect(out.error.suggestions.map(s => s.skillId)).toEqual(['MS.FNC.5']);
    expect(out.skills).toBeUndefined();
  });

  test('real ids pass through with their catalog names (the sheet heading)', async () => {
    jest.spyOn(Skill, 'findOne').mockImplementation(() => query({ skillId: 'MS.FNC.3', displayName: 'Slope' }));
    const out = await resolveClassPackSkills('MS.FNC.3');
    expect(out).toEqual({ skills: [{ skillId: 'MS.FNC.3', displayName: 'Slope' }] });
  });

  test('nothing picked is a 400', async () => {
    expect((await resolveClassPackSkills('')).status).toBe(400);
    expect((await resolveClassPackSkills(' , ')).status).toBe(400);
  });
});

describe('a strict select never falls back to the grade band', () => {
  const student = { currentTheta: 0, gradeLevel: '7', skillMastery: new Map() };
  const fractionItem = { problemId: 'p1', skillId: 'adding-fractions', prompt: 'Add: 1/6 + 3/7', answerType: 'fraction', answer: { value: '25/42' } };

  beforeEach(() => {
    jest.spyOn(Problem, 'exists').mockResolvedValue(null);
    // The bank holds items — just none for the requested skill.
    jest.spyOn(Problem, 'find').mockImplementation((filter) => query(filter.skillId ? [] : [fractionItem]));
  });

  test('strict: no items for the skill → an empty pack', async () => {
    const out = await selectProblemsForPack(student, { count: 8, skillIds: ['no-such-skill'], strict: true });
    expect(out).toEqual([]);
  });

  test('only automatic selection can fall back to the grade band', async () => {
    jest.spyOn(require("../../models/tutorPlan"), "findOne").mockReturnValueOnce({ select: () => ({ lean: async () => null }) });
    expect(await selectProblemsForPack(student, { count: 8, skillId: 'no-such-skill' })).toEqual([]);
    const out = await selectProblemsForPack({ ...student, skillMastery: new Map([['missing', {status:'learning'}]]) }, { count: 8 });
    expect(out.map(p => p.problemId)).toEqual(['p1']);
  });

  test('both class endpoints select strictly, by resolved skill', () => {
    const src = require('fs').readFileSync(require.resolve('../../routes/practicePack.js'), 'utf8');
    expect(src.match(/strict: true/g).length).toBeGreaterThanOrEqual(2);
    expect(src.match(/await resolveClassPackSkills\(/g).length).toBe(2);
  });
});

describe('the modal sends picked skills, never the typed text', () => {
  const html = require('fs').readFileSync(require.resolve('../../public/teacher-dashboard.html'), 'utf8');

  test('it searches the typed topic and posts the ticked skill ids', () => {
    expect(html).toContain('/api/practice-pack/class-topic-search?');
    expect(html).toContain("skillIds: skillIds.join(',')");
    expect(html).toContain('const skillIds = [...picked.keys()];');
  });

  test('the text box value is never used as a skill id', () => {
    expect(html).not.toMatch(/skillId\s*=\s*document\.getElementById\('pp-skill-input'\)/);
  });
});
