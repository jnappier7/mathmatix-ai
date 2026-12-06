/**
 * The placement test's generated fallback must be a real, answerable Problem.
 *
 * Site audit, 2026-12-06: question 19 of a placement read "undefined", and
 * submitting any answer returned 404 "Problem not found" — on every retry and
 * after a reload. The screener had fallen back to utils/problemGenerator, whose
 * output (`content`, bare `answer`, no 1-5 difficulty) fails the Problem
 * schema; the save threw, and the unsaved document was served anyway.
 */
const fs = require('fs');
const path = require('path');
const Problem = require('../../models/problem');
const { generateProblem, toProblemDoc, TEMPLATES } = require('../../utils/problemGenerator');

describe('generated problems fit the bank', () => {
  const skills = [...new Set(Object.values(TEMPLATES).map((t) => t.skillId))];

  test('there are templates to check', () => expect(skills.length).toBeGreaterThan(5));

  test.each(skills)('%s: validates, has its question text, and grades its own answer', (skillId) => {
    for (const difficulty of [-2, 0, 2]) {
      const generated = generateProblem(skillId, { difficulty });
      const doc = new Problem(toProblemDoc(generated));
      const err = doc.validateSync();
      expect(err ? err.message : null).toBeNull();
      expect(typeof doc.prompt).toBe('string');
      expect(doc.prompt.length).toBeGreaterThan(0);
      expect(doc.prompt).toBe(generated.content);
      expect(doc.difficulty).toBeGreaterThanOrEqual(1);
      expect(doc.difficulty).toBeLessThanOrEqual(5);
      expect(doc.checkAnswer(String(generated.answer))).toBe(true);
    }
  });

  test('the raw generator output is NOT a valid Problem (why the mapping exists)', () => {
    const raw = new Problem(generateProblem(skills[0], { difficulty: 0 }));
    expect(raw.validateSync()).toBeTruthy();
  });

  test('the screener never serves a problem it has not stored', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../routes/screener.js'), 'utf8');
    expect(src).toMatch(/toProblemDoc\(generateProblem\(/);
    expect(src).not.toMatch(/problem = new Problem\(generated\)/);
  });
});
