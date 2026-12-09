/**
 * "Check my work" on a whole sheet must tell the student, per problem, which
 * of three things happened (external QA, 2026-12-06: a reply that opened
 * "three verified correct" and then asked "did I read this right?" on four
 * problems without ever saying whether they were right).
 */
const { buildCheckWorkSuffix } = require('../../routes/chat');

const sheet = { verdict: 'mixed', problems: [
  { label: '9', status: 'correct', studentAnswer: '38°', whatIsRight: 'alternate exterior angles' },
  { label: '2', status: 'unverified', studentAnswer: 'PT', readAs: 'Name a segment skew to RV' },
  { label: '12', status: 'unverified', studentAnswer: 'Converse AIA', reading: 'unconfirmed' },
  { label: '21', status: 'has_error', studentAnswer: 'y = 2x - 4', errorStep: 'slope', correctedValue: '-1/2' },
  { label: '23', status: 'blank' },
] };
const text = buildCheckWorkSuffix(sheet);

describe('whole-sheet check: every line carries its verdict', () => {
  test('the summary must give three counts that match the lines', () => {
    expect(text).toMatch(/three counts/);
    expect(text).toMatch(/must match the lines below/);
    expect(text).toMatch(/Verified: 1 of 4 attempted problems correct/);
  });

  test('each line starts with one of three stated verdicts', () => {
    expect(text).toMatch(/EVERY line starts with its verdict/);
    expect(text).toMatch(/✅ "Correct"/);
    expect(text).toMatch(/🔍 "Check this one"/);
    expect(text).toMatch(/❓ "Couldn't check"/);
  });

  test('a clear reading that could not be settled asks for the one thing needed', () => {
    const line = text.split('\n').find((l) => l.startsWith('- #2:'));
    expect(line).toMatch(/name the ONE thing you would need/);
    expect(line).toMatch(/Never assert an error/);
  });

  test('an unsure reading quotes what was read and asks about that', () => {
    const line = text.split('\n').find((l) => l.startsWith('- #12:'));
    expect(line).toMatch(/quote exactly what you read/);
  });

  test('the corrected value of a wrong problem is still withheld', () => {
    expect(text).toMatch(/do NOT say this value/);
    expect(text).toMatch(/never state the corrected value/);
  });
});
