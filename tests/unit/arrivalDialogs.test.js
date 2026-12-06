/**
 * One dialog at a time, and never on top of work.
 *
 * Seen on the live site: a new student arriving from the public ACT test got
 * the product tour stacked on their score report, and the feedback survey
 * opened over the chat while a review answer was half typed.
 */
const path = require('path');
const { execFileSync } = require('child_process');

let r;
beforeAll(() => {
  const out = execFileSync('node', [path.join(__dirname, '../helpers/arrivalDialogsProbe.js')], { encoding: 'utf8' });
  r = JSON.parse(out);
});

describe('the feedback survey waits for a pause', () => {
  test('an idle student is not busy', () => expect(r.busyIdle).toBe(false));
  test('unsent text in the composer holds it back', () => expect(r.busyTyping).toBe(true));
  test('so does a message sent in the last minute', () => expect(r.busyJustSent).toBe(true));
  test('so does the tour', () => expect(r.busyTourUp).toBe(true));
  test('so does a practice test or its report', () => expect(r.busyTestUp).toBe(true));
  test('a hidden test overlay does not', () => expect(r.busyTestHidden).toBe(false));
  test('opening it yourself is never deferred', () => expect(r.manualOpensWhileTyping).toBe(true));
});

describe('the tour waits its turn on arrival', () => {
  test('a plain first visit gets the tour', () => expect(r.tourPlain).toBe(true));
  test('a finished guest test waiting to be claimed comes first', () => expect(r.tourWithFinishedGuestTest).toBe(false));
  test('an unfinished one does not hold the tour back', () => expect(r.tourWithUnfinishedGuestTest).toBe(true));
  test('a report already on screen comes first', () => expect(r.tourWithReportUp).toBe(false));
  test('asking for the tour always shows it', () => expect(r.tourManual).toBe(true));
});
