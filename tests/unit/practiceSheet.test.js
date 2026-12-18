/**
 * The printable practice sheet (utils/practiceSheet.js).
 *
 * Owner's format, 2026-11-26: "2 columns with line. 2 pages tops", modelled
 * on the Paper Practice sheets in public/courses/<course>/pdfs.
 *
 * jsdom has no layout engine, so what is pinned here is the page the browser
 * is handed and the rules its layout script runs by; the printed result is
 * checked by eye in headless Chromium, like the other drawn surfaces.
 */

const fs = require('fs');
const { buildSheetHTML, forPaper, openAnswer, paperMath, WORK, MAX_PAGES } = require('../../utils/practiceSheet');

const problem = (i, extra = {}) => ({ prompt: `Solve $${i}x = ${i * 2}$`, answer: `ANSWER-${i}`, ...extra });
const sheet = (over = {}) => buildSheetHTML({
  title: 'Practice Pack',
  studentName: 'Ava Johnson',
  date: 'November 26, 2026',
  groups: [{ label: 'Two-Step Equations', problems: [1, 2, 3, 4].map(i => problem(i)) }],
  ...over,
});
// The rows as the server writes them, before the page moves them into sheets.
const pool = html => {
  const end = html.indexOf('<div class="key-page">');
  return html.slice(html.indexOf('<div id="pool">'), end > 0 ? end : html.indexOf('<script>\n  ('));
};

describe('practice sheet — the owner\'s format', () => {
  test('two pages tops is the rule the layout runs by', () => {
    expect(MAX_PAGES).toBe(2);
    expect(sheet()).toContain(`"MAX_PAGES":${MAX_PAGES}`);
    // Work space is given up before a problem is: the floor is below the comfortable room.
    expect(WORK.floor).toBeLessThan(WORK.comfy);
    expect(WORK.comfy).toBeLessThan(WORK.max);
  });

  test('a printed page is one fixed letter sheet, so nothing can spill onto a third', () => {
    const html = sheet();
    expect(html).toMatch(/@page\s*\{\s*size:\s*letter;\s*margin:\s*0;?\s*\}/);
    expect(html).toMatch(/\.sheet\s*\{[^}]*height:\s*11in[^}]*overflow:\s*hidden/);
  });

  test('two columns with a line down the middle', () => {
    const html = sheet();
    expect(html).toMatch(/\.cols::before\s*\{[^}]*left:\s*50%[^}]*border-left:\s*1px solid #000/);
    expect(html).toMatch(/\.row\s*\{[^}]*grid-template-columns:\s*1fr 1fr/);
  });

  test('problems read across: 1 left, 2 right, then 3 and 4', () => {
    const rows = pool(sheet()).match(/data-nums="[^"]*"/g);
    expect(rows).toEqual(['data-nums="1,2"', 'data-nums="3,4"']);
  });

  test('NAME / DATE / PERIOD line, and none of the old furniture', () => {
    const html = sheet();
    expect(html).toMatch(/NAME <i>Ava Johnson<\/i>/);
    expect(html).toMatch(/DATE <i>November 26, 2026<\/i>/);
    expect(html).toMatch(/PERIOD <i><\/i>/);
    for (const gone of ['grid-paper', 'difficulty-dots', 'answer-blank', 'Answer:']) {
      expect(html).not.toContain(gone);
    }
  });

  test('a class sheet leaves the name and date to write on', () => {
    const html = sheet({ studentName: '', date: '' });
    expect(html).toMatch(/NAME <i><\/i>/);
    expect(html).toMatch(/DATE <i><\/i>/);
  });

  test('numbering runs through every section; a lone section prints no heading of its own', () => {
    const two = sheet({ groups: [
      { label: 'Slope', problems: [1, 2, 3].map(i => problem(i)) },
      { label: 'Intercepts', problems: [4, 5].map(i => problem(i)) },
    ] });
    // Problems flow across skills: no blank half-row after an odd one (the
    // owner's fractions pack printed #1 and #4 each beside an empty cell).
    expect(pool(two).match(/data-nums="[^"]*"/g)).toEqual(['data-nums="1,2"', 'data-nums="3,4"', 'data-nums="5"']);
    // Each skill is named once, over its first problem — in whichever column.
    expect(pool(two).match(/<div class="c-sec">[^<]+<\/div>/g)).toEqual(
      ['<div class="c-sec">Slope</div>', '<div class="c-sec">Intercepts</div>']);
    // Row 2: "Intercepts" starts in the RIGHT cell; the left holds a blank
    // label line so the two prompts sit level.
    const row2 = pool(two).split('data-nums="3,4"')[1].split('data-nums="5"')[0];
    expect(row2.indexOf('<div class="c-sec"></div>')).toBeGreaterThan(-1);
    expect(row2.indexOf('<div class="c-sec"></div>')).toBeLessThan(row2.indexOf('<div class="c-sec">Intercepts</div>'));
    expect(pool(sheet())).not.toContain('c-sec');
  });

  test('a skill that starts a row keeps the rule above it', () => {
    const even = pool(sheet({ groups: [
      { label: 'Slope', problems: [1, 2].map(i => problem(i)) },
      { label: 'Intercepts', problems: [3, 4].map(i => problem(i)) },
    ] }));
    expect(even.match(/class="item row( brk)?"/g)).toEqual(['class="item row"', 'class="item row brk"']);
  });

  test('plain-text arithmetic is typeset for paper', () => {
    expect(paperMath('Subtract: 4/7 - 1/4')).toBe('Subtract: $\\dfrac{4}{7} - \\dfrac{1}{4}$');
    expect(paperMath('Multiply: 6/4 × 4/15')).toBe('Multiply: $\\dfrac{6}{4} \\times \\dfrac{4}{15}$');
    expect(paperMath('Subtract: 5 1/2 - 2 1/4')).toBe('Subtract: $5\\dfrac{1}{2} - 2\\dfrac{1}{4}$');
    expect(paperMath('-3/4')).toBe('$-\\dfrac{3}{4}$');
    expect(paperMath('10 - 8 = 2. What is 8 + 2?')).toBe('10 − 8 = 2. What is 8 + 2?');
    expect(paperMath('(2, -3)')).toBe('(2, −3)');
  });

  test('…and what is not plain arithmetic is left exactly as written', () => {
    for (const same of ['y = 3/4x + 2', 'Due 1/2/2026', '1/0', '3.5/2', 'a well-known rule', 'Solve $\\frac{1}{2}x - 3 = 5$',
      '<img src="a/1/2.png">', '21 + ? = 31', '']) {
      expect(paperMath(same)).toBe(same);
    }
    expect(paperMath(null)).toBe('');
    expect(paperMath(7)).toBe('7');
  });

  test('the sheet and its key both print the typeset form', () => {
    const html = sheet({ showAnswerKey: true, groups: [{ label: 'Fractions', problems: [{ prompt: 'Add: 1/6 + 3/7', answer: '25/42' }] }] });
    expect(html).toContain('Add: $\\dfrac{1}{6} + \\dfrac{3}{7}$');
    expect(html).toContain('<span class="ak-answer">$\\dfrac{25}{42}$</span>');
  });

  test('the answers are never on the student\'s pages, and the key is only printed when asked for', () => {
    const without = sheet();
    expect(without).not.toContain('ANSWER-1');
    const withKey = sheet({ showAnswerKey: true });
    expect(pool(withKey)).not.toContain('ANSWER-');
    expect(withKey.match(/class="ak-item" data-num="\d+"/g)).toHaveLength(4);
    expect(withKey).toContain('ANSWER-4');
  });

  test('no multiple choice on a practice page: choices handed to the sheet are not printed', () => {
    const html = sheet({ groups: [{ label: '', problems: [problem(1, { options: [{ label: 'A', text: 'CHOICE-TEXT' }] })] }] });
    expect(html).not.toContain('CHOICE-TEXT');
    expect(html).not.toContain('p-option');
  });

  test('a title from the query string cannot write markup into the page', () => {
    const html = sheet({ title: '<img src=x onerror=alert(1)>' });
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x');
  });

  test('a problem dropped to fit is dropped from the key too, and both are renumbered', () => {
    const html = sheet({ showAnswerKey: true });
    expect(html).toContain(".ak-item[data-num=\"' + num + '\"]");
    expect(html).toContain("querySelectorAll('.sheet .p-num')");
    expect(html).toContain("querySelectorAll('.ak-item .ak-num')");
  });
});

describe('no multiple choice on paper (owner, 2026-11-26)', () => {
  const mc = (prompt, over = {}) => ({
    answerType: 'multiple-choice', prompt,
    options: [{ label: 'A', text: '7' }, { label: 'B', text: '12' }, { label: 'C', text: '19' }, { label: 'D', text: '24' }],
    correctOption: 'B', answer: { value: 'B' }, ...over,
  });
  const written = { answerType: 'numeric', prompt: 'Solve 3x = 12', answer: { value: '4' } };

  test('a multiple-choice item asked open is keyed by the choice\'s text, never its letter', () => {
    expect(openAnswer(mc('What is 5 + 7?'))).toBe('12');
    expect(openAnswer(mc('What is 5 + 7?', { correctOption: undefined, answer: { value: '19' } }))).toBe('19');
    expect(openAnswer(written)).toBe('4');
  });

  test('a question that points at its choices is not asked at all', () => {
    for (const prompt of [
      'Which of the following is equal to 12?',
      'Select the expression equivalent to 3(x + 4).',
      'Choose the best estimate.',
      'Which graph shows y = 2x?',
      'True or false: 12 is prime.',
    ]) expect(openAnswer(mc(prompt))).toBeNull();
  });

  test('an item whose key cannot be resolved is left off rather than printed with a guess', () => {
    expect(openAnswer(mc('What is 5 + 7?', { correctOption: undefined, answer: { value: '' } }))).toBeNull();
  });

  test('forPaper keeps what can be asked open, written-answer items first', () => {
    const a = mc('What is 5 + 7?');
    const b = mc('Which of the following is 12?');
    expect(forPaper([a, b, written])).toEqual([written, a]);
  });

  test('every selector in the route goes through forPaper, and the preview shows no choices', () => {
    const src = fs.readFileSync(require.resolve('../../routes/practicePack.js'), 'utf8');
    expect(src.match(/forPaper\(/g).length).toBeGreaterThanOrEqual(4);
    expect(src).not.toContain('normalizeOptions');
    expect(src).toContain("answer: openAnswer(p) ?? '—'");
  });
});

describe('practice pack routes print through the one sheet', () => {
  const src = fs.readFileSync(require.resolve('../../routes/practicePack.js'), 'utf8');

  test('every PDF route waits for the sheet to lay itself out', () => {
    expect(src.match(/await renderWorksheetPdf\(html\)/g)).toHaveLength(3);
    expect(src).toContain("page.waitForFunction('window.__sheet'");
    // The page owns its size and margins; a printer margin would shrink the two pages into three.
    expect(src).toContain('preferCSSPageSize: true');
    expect(src).not.toMatch(/margin:\s*\{\s*top:/);
  });

  test('the class pack does not print one student\'s name on everyone\'s sheet', () => {
    expect(src).toMatch(/generateWorksheetHTML\(representative, problems, \{[^}]*blankName: true/);
  });
});

test('mobile pack picker waits for dashboard visibility and scrolls only once', async () => {
  let visible = false;
  const picker = { getClientRects: () => visible ? [{}] : [], scrollIntoView: jest.fn(), focus: jest.fn() };
  const context = {
    document: { querySelectorAll: () => [], addEventListener() {}, getElementById: id => id === 'practice-pack-skill' ? picker : null },
    location: { hash: '#practice-pack-slot' },
  };
  const source = fs.readFileSync(require.resolve('../../public/js/practicePack.js'), 'utf8');
  const manager = require('vm').runInNewContext(source + '\nnew PracticePackManager()', context);
  manager.revealPicker();
  expect(picker.focus).not.toHaveBeenCalled();
  visible = true;
  manager.revealPicker();
  manager.revealPicker();
  expect(picker.scrollIntoView).toHaveBeenCalledTimes(1);
  expect(picker.focus).toHaveBeenCalledWith({ preventScroll: true });
});

test('a graph-heavy pack retries compact diagrams before dropping rows', () => {
  const html = sheet({ groups: [{ label: 'Linear', problems: Array.from({ length: 16 }, (_, i) => problem(i, { svg: '<svg></svg>' })) }] });
  expect(html).toContain("el.style.maxHeight = '100px'");
  expect(html.indexOf('el.style.maxHeight')).toBeLessThan(html.indexOf('items.splice'));
});
