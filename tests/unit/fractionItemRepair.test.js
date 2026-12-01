/**
 * FRACTION ITEM REPAIR — operands in lowest terms, and wrong answers a
 * student could actually reach.
 *
 * Owner-hit, 2026-12-01:
 *   - a printed pack asked "Subtract: 2/8 - 1/5" and "Multiply: 6/4 × 4/15";
 *   - in a game, "the correct answer was the only answer that was not a whole
 *     number" — e.g. `Multiply: 5/3 × 4/5` with choices `5 ; 6 ; 3 ; 4/3`.
 *
 * The live bank held ~800 of the second kind. Cause: scripts/convertToMC.js
 * ran parseFloat('4/3') → 4 and wrote neighbours of 4.
 */

const F = require('../../utils/fractionDistractors');
const { assessOptions } = require('../../utils/distractorQuality');
const { planRepair, givesItselfAway, wholeKeyAlone, TAG_WHOLE, TAG_DUP } = require('../../scripts/repairFractionItems');
const gen = require('../../scripts/generate-fraction-problems');

const mc = (id, skillId, prompt, value, texts, extra = {}) => ({
  _id: id, skillId, prompt, isActive: true, answerType: 'multiple-choice',
  answer: { type: 'auto', value, equivalents: [] },
  options: texts.map((text, i) => ({ label: 'ABCD'[i], text })), ...extra,
});
const texts = set => set.options.map(o => o.text);
const value = t => { const f = F.parseValue(t); return f.n / f.d; };

describe('operands go to lowest terms — when that leaves the same problem', () => {
  test('the owner\'s two prompts', () => {
    expect(F.reduceOperands('Subtract: 2/8 - 1/5')).toEqual({ action: 'rewrite', prompt: 'Subtract: 1/4 - 1/5' });
    expect(F.reduceOperands('Multiply: 6/4 × 4/15')).toEqual({ action: 'rewrite', prompt: 'Multiply: 3/2 × 4/15' });
  });

  test('the bare "a/b ∘ c/d = ?" shape keeps its shape', () => {
    expect(F.reduceOperands('4/5 ÷ 2/6 = ?')).toEqual({ action: 'rewrite', prompt: '4/5 ÷ 1/3 = ?' });
  });

  test('a like-denominator sum is left alone: 3/8 − 2/8 is that item BECAUSE of the 2/8', () => {
    expect(F.reduceOperands('Subtract: 3/8 - 2/8')).toEqual({ action: 'keep' });
    expect(F.reduceOperands('Add: 2/6 + 1/6')).toEqual({ action: 'keep' });
    // …but multiplication has no such reason
    expect(F.reduceOperands('Multiply: 4/6 × 2/6').action).toBe('rewrite');
  });

  test('a whole number in disguise retires the item instead of rewriting it', () => {
    expect(F.reduceOperands('Multiply: 4/5 × 2/2')).toEqual({ action: 'retire', reason: 'operand-is-whole-number' });
    expect(F.reduceOperands('Divide: 6/3 ÷ 1/4').action).toBe('retire');
  });

  test('anything that is not bare arithmetic is never rewritten', () => {
    for (const p of ['Solve the proportion: 2/10 = 5/x', 'What fraction is shaded if 6 out of 8 parts are shaded?', 'Add: 1/2 + 1/3 + 1/4', '']) {
      expect(F.reduceOperands(p)).toEqual({ action: 'keep' });
    }
  });

  test('the rewrite never changes the value', () => {
    for (const p of ['Add: 6/8 + 2/3', 'Divide: 7/4 ÷ 6/9', 'Subtract: 3/5 - 2/8', 'Multiply: 4/13 × 10/14']) {
      const after = F.reduceOperands(p).prompt;
      expect(F.sameValue(F.evaluate(F.parseArithmetic(p)), F.evaluate(F.parseArithmetic(after)))).toBe(true);
    }
  });
});

describe('wrong answers are procedural errors, not neighbours of the numerator', () => {
  test.each([
    ['Add: 2/3 + 3/5', '5/8'],          // added tops and bottoms
    ['Subtract: 3/4 - 2/3', '1/12'],    // (the key — must NOT appear)
    ['Multiply: 5/3 × 4/5', '25/12'],   // cross-multiplied
    ['Divide: 1/3 ÷ 2/5', '2/15'],      // never flipped
  ])('%s', (prompt, marker) => {
    const parsed = F.parseArithmetic(prompt);
    const key = F.evaluate(parsed);
    const d = F.arithmeticDistractors(parsed);
    expect(d).toHaveLength(3);
    // distinct in VALUE from the key and from each other, all in lowest terms
    const vals = [F.fractionText(key), ...d].map(value);
    expect(new Set(vals.map(v => v.toFixed(9))).size).toBe(4);
    for (const t of d) expect(F.fractionText(F.parseValue(t))).toBe(t);
    if (marker === F.fractionText(key)) expect(d).not.toContain(marker);
    else expect(d).toContain(marker);
  });

  test('a fraction key is never left alone among whole numbers', () => {
    for (let a = 1; a <= 9; a++) for (let b = 2; b <= 9; b++) for (let c = 1; c <= 9; c++) for (let d = 2; d <= 9; d++) {
      for (const op of ['add', 'subtract', 'multiply', 'divide']) {
        const parsed = { verb: '', op, a, b, c, d, tail: '' };
        const key = F.evaluate(parsed);
        if (!key || key.n <= 0 || key.d === 1) continue;
        const wrong = F.arithmeticDistractors(parsed);
        if (!wrong) continue;
        expect(wrong.filter(t => !/^-?\d+$/.test(t)).length).toBeGreaterThanOrEqual(2);
        expect(wrong.every(t => value(t) > 0 && Math.abs(value(t) - key.n / key.d) > 1e-12)).toBe(true);
      }
    }
  });

  test('a whole-number key is never the only whole number either', () => {
    for (const prompt of ['Add: 2/3 + 1/3', 'Multiply: 3/5 × 5/3', 'Divide: 4/5 ÷ 1/5', 'Divide: 8/9 ÷ 1/9']) {
      const parsed = F.parseArithmetic(prompt);
      const key = F.evaluate(parsed);
      expect(key.d).toBe(1);
      const d = F.arithmeticDistractors(parsed);
      expect(d).toHaveLength(3);
      expect(d.some(t => /^\d+$/.test(t))).toBe(true);
      expect(d.some(t => t.includes('/'))).toBe(true);
      expect(new Set([String(key.n), ...d].map(value)).size).toBe(4);
    }
  });

  test('a slope offers the sign and reciprocal errors', () => {
    expect(F.keyDistractors('-3/5', { signed: true }).sort()).toEqual(['-5/3', '3/5', '5/3']);
    expect(F.keyDistractors('3/2', { signed: true })).toEqual(expect.arrayContaining(['-3/2', '2/3']));
  });

  test('a part of a whole is never offered a choice above 1', () => {
    for (const k of ['1/6', '1/2', '3/8', '5/6']) {
      const d = F.keyDistractors(k, { proper: true });
      expect(d).toHaveLength(3);
      for (const t of d) expect(value(t)).toBeLessThan(1);
    }
  });

  test('a key written as counted keeps company with its own denominator', () => {
    // "6/8" beside reduced fractions would be the only unreduced choice.
    const d = F.keyDistractors('6/8', { proper: true });
    expect(d).toHaveLength(3);
    expect(d.filter(t => t.endsWith('/8')).length).toBeGreaterThanOrEqual(2);
    for (const t of d) expect(value(t)).not.toBeCloseTo(0.75, 9);
  });

  test('nothing is invented for a key that is not a plain fraction', () => {
    for (const k of ['6.5', '4', 'x + 2', '', null]) expect(F.keyDistractors(k)).toBeNull();
  });
});

describe('planRepair', () => {
  test('the owner\'s game card: same prompt, same key, real choices', () => {
    const p = mc('a1', 'multiply-fractions', 'Multiply: 5/3 × 4/5', '4/3', ['5', '6', '3', '4/3'], { correctOption: 'C' });
    expect(givesItselfAway(p)).toBe(true);
    const { updates, retire, failed } = planRepair([p]);
    expect([retire, failed]).toEqual([[], []]);
    const { set, why } = updates[0];
    expect(why).toEqual(['choices']);
    expect(set.prompt).toBeUndefined();
    expect(set['answer.value']).toBeUndefined();
    // the stale correctOption ('C' pointed at "3") is replaced with the key's real slot
    expect(texts(set)[['A', 'B', 'C', 'D'].indexOf(set.correctOption)]).toBe('4/3');
    expect(texts(set).filter(t => /^\d+$/.test(t))).toEqual([]);
    expect(assessOptions({ ...p, ...set }).ok).toBe(true);
  });

  test('unreduced operands and an unreduced key are fixed together, old key still accepted', () => {
    const p = mc('a2', 'divide-fractions', '4/5 ÷ 2/6 = ?', '24/10', ['24/10', '25', '23', '26']);
    const { set, why } = planRepair([p]).updates[0];
    expect(set.prompt).toBe('4/5 ÷ 1/3 = ?');
    expect(set['answer.value']).toBe('12/5');
    expect(set['answer.equivalents']).toEqual(expect.arrayContaining(['24/10', '12/5', '2 2/5']));
    expect(texts(set)).toContain('12/5');
    expect(why).toEqual(expect.arrayContaining(['operands', 'key']));
  });

  test('a rewrite that would duplicate another item retires instead', () => {
    const keep = mc('b1', 'subtract-fractions', 'Subtract: 3/5 - 1/4', '7/20', ['7/20', '2/5', '17/20', '1/10']);
    const twin = mc('b2', 'subtract-fractions', 'Subtract: 3/5 - 2/8', '7/20', ['9', '8', '6', '7/20']);
    const plan = planRepair([keep, twin]);
    expect(plan.retire).toEqual([{ p: twin, tag: TAG_DUP }]);
    expect(plan.updates).toEqual([]);
  });

  test('a whole-number operand retires the item', () => {
    const p = mc('c1', 'multiply-fractions', 'Multiply: 4/5 × 2/2', '4/5', ['5', '4/5', '3', '6']);
    expect(planRepair([p]).retire).toEqual([{ p, tag: TAG_WHOLE }]);
  });

  test('a whole-number key whose option was written "1/1" gets an option the app can resolve', () => {
    const p = mc('c2', 'multiply-fractions', 'Multiply: 3/5 × 5/3', '1', ['2', '1/1', '0', '3']);
    delete p.correctOption;
    const { set } = planRepair([p]).updates[0];
    expect(texts(set)[['A', 'B', 'C', 'D'].indexOf(set.correctOption)]).toBe('1');
    expect(texts(set)).not.toContain('1/1');
    expect(texts(set)).not.toContain('0');
    expect(wholeKeyAlone({ ...p, ...set })).toBe(false);
  });

  test('a key that does not match the arithmetic is reported, never "fixed"', () => {
    const p = mc('d1', 'subtract-fractions', 'Subtract: 4/5 - 1/5', '5', ['5', '3/5', '4', '6']);
    const plan = planRepair([p]);
    expect(plan.updates).toEqual([]);
    expect(plan.failed[0].error).toMatch(/stored key "5" is not 3\/5/);
  });

  test('a letter-keyed item is not rewritten', () => {
    const p = mc('e1', 'adding-fractions-different-denominators', 'Add: 1/4 + 2/8', 'B', ['3/12', '1/2', '3/8', '2/6'], { correctOption: 'B' });
    expect(planRepair([p])).toEqual({ updates: [], retire: [], failed: [] });
  });

  test('an authored item with a whole-number key among fractions is not second-guessed', () => {
    const p = mc('f0', 'act-function-composition', 'If f(x) = (5x - 9)/2, what is the value of f⁻¹(-12)?', '-3', ['-3', '-69/2', '-15/2', '33/5']);
    expect(planRepair([p])).toEqual({ updates: [], retire: [], failed: [] });
  });

  test('good items, word problems and inactive items are left exactly alone', () => {
    const good = mc('f1', 'add-fractions', 'Add: 1/2 + 1/3', '5/6', ['5/6', '2/5', '1/3', '1/6']);
    const word = mc('f2', 'solve-proportions', 'Solve the proportion: 2/10 = 5/x', '25', ['25', '20', '10', '50']);
    const off = mc('f3', 'multiply-fractions', 'Multiply: 6/4 × 4/15', '2/5', ['2', '3', '4', '2/5'], { isActive: false });
    expect(planRepair([good, word, off])).toEqual({ updates: [], retire: [], failed: [] });
  });

  test('tier 2: a slope is rebuilt from its key, the stored key text untouched', () => {
    const p = mc('g1', 'slope', 'Find the slope between (0, 4) and (5, 1)', '-3/5', ['-2', '-1', '-3/5', '-4']);
    const { set } = planRepair([p]).updates[0];
    expect(Object.keys(set).sort()).toEqual(['correctOption', 'options']);
    expect(texts(set).sort()).toEqual(['-3/5', '-5/3', '3/5', '5/3']);
  });

  test('idempotent: the repaired bank plans nothing', () => {
    const before = [
      mc('h1', 'multiply-fractions', 'Multiply: 5/3 × 4/5', '4/3', ['5', '6', '3', '4/3']),
      mc('h2', 'divide-fractions', '4/5 ÷ 2/6 = ?', '24/10', ['24/10', '25', '23', '26']),
      mc('h3', 'slope', 'Find the slope between (0, 4) and (5, 1)', '-3/5', ['-2', '-1', '-3/5', '-4']),
      mc('h4', 'fraction-concepts', 'What fraction is shaded if 6 out of 8 parts are shaded?', '6/8', ['6/8', '7', '8', '5']),
    ];
    const plan = planRepair(before);
    expect(plan.updates).toHaveLength(4);
    const after = plan.updates.map(({ p, set }) => ({
      ...p, ...set, answer: { ...p.answer, value: set['answer.value'] ?? p.answer.value, equivalents: set['answer.equivalents'] ?? p.answer.equivalents },
    }));
    expect(planRepair(after)).toEqual({ updates: [], retire: [], failed: [] });
  });
});

describe('the two places that made these items, and the game that dealt them', () => {
  const fs = require('fs');

  test('convertToMC tests for a fraction before parseFloat', () => {
    const src = fs.readFileSync(require.resolve('../../scripts/convertToMC.js'), 'utf8');
    expect(src.indexOf('const asFraction')).toBeGreaterThan(-1);
    expect(src).toContain('const num = asFraction ? NaN : parseFloat(');
  });

  test('the generator only emits lowest-terms operands and non-giveaway choices', () => {
    const makers = [gen.generateFractionAddition, gen.generateFractionSubtraction, gen.generateFractionMultiplication, gen.generateFractionDivision];
    for (const make of makers) for (const diff of [-1, 0, 1.5]) for (let i = 0; i < 25; i++) {
      const item = gen.cleanItem(() => make(diff));
      expect(F.reduceOperands(item.content)).toEqual({ action: 'keep' });
      const asBank = { ...item, prompt: item.content, answer: { value: item.answer } };
      expect(assessOptions(asBank).ok).toBe(true);
      expect(item.options[['A', 'B', 'C', 'D'].indexOf(item.correctOption)].text).toBe(item.answer);
    }
  });

  test('a game does not deal a card whose key is the only fraction', () => {
    const src = fs.readFileSync(require.resolve('../../utils/liveDrill/catalog.js'), 'utf8');
    expect(src).toContain("i.code === 'wrong_type_distractors'");
  });
});
