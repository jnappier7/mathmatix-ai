/**
 * Runs the real public/js/survey.js and public/js/tour.js in jsdom and reports
 * whether each dialog opened. Not a test — a probe
 * tests/unit/arrivalDialogs.test.js asserts against. Its own Node process
 * because jsdom's ESM-only dependency cannot be parsed inside a Jest worker.
 *
 * Usage: node arrivalDialogsProbe.js   → JSON on stdout
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const read = (f) => fs.readFileSync(path.join(__dirname, '../../public/js', f), 'utf8');
const SURVEY = read('survey.js');
const TOUR = read('tour.js');

const PAGE = `<!doctype html><body>
  <div id="user-input" contenteditable="true"></div><button id="send-button"></button>
  <div id="tour-modal" class="modal-overlay"><div id="tour-step-content"></div>
    <span id="tour-current-step"></span><span id="tour-total-steps"></span><div id="tour-progress-fill"></div>
    <button id="tour-prev-btn"></button><button id="tour-next-btn"></button>
    <button id="tour-finish-btn"></button><button id="tour-skip-btn"></button></div>
  <div id="survey-modal" class="modal-overlay"><div class="survey-content"><div class="survey-header"></div>
    <form id="survey-form"></form><button id="close-survey-modal-btn"></button>
    <button id="survey-dismiss-btn"></button><button id="survey-submit-btn"></button></div></div>
</body>`;

function page() {
  const dom = new JSDOM(PAGE, { runScripts: 'outside-only', url: 'https://example.test/chat.html' });
  const w = dom.window;
  w.csrfFetch = async () => ({ ok: true, json: async () => ({}) });
  w.fetch = async () => ({ ok: false, json: async () => ({}) });
  w.eval(SURVEY);
  w.eval(TOUR);
  // The scripts wait for DOMContentLoaded; start them now so the probe is synchronous.
  w.MathMatixSurvey.init();
  w.MathMatixTour.init();
  return w;
}
const surveyUp = (w) => w.document.getElementById('survey-modal').classList.contains('is-visible');
const tourUp = (w) => w.document.getElementById('tour-modal').classList.contains('is-visible');

const out = {};
let w;

w = page(); w.MathMatixSurvey.trackMilestone('x');
out.busyIdle = w.MathMatixSurvey.isBusy();

w = page(); w.document.getElementById('user-input').textContent = '2x = 8 so';
out.busyTyping = w.MathMatixSurvey.isBusy();

w = page(); w.document.getElementById('send-button').click();
out.busyJustSent = w.MathMatixSurvey.isBusy();

w = page(); w.document.getElementById('tour-modal').classList.add('is-visible');
out.busyTourUp = w.MathMatixSurvey.isBusy();

w = page(); { const o = w.document.createElement('div'); o.className = 'actt-overlay'; w.document.body.appendChild(o); }
out.busyTestUp = w.MathMatixSurvey.isBusy();
{ const o = w.document.querySelector('.actt-overlay'); o.style.display = 'none'; }
out.busyTestHidden = w.MathMatixSurvey.isBusy();

// A manual open is the student's own click: it is never deferred.
w = page(); w.document.getElementById('user-input').textContent = 'typing';
w.MathMatixSurvey.show();
out.manualOpensWhileTyping = surveyUp(w);

// Tour on arrival.
w = page(); w.MathMatixTour.showOnArrival();
out.tourPlain = tourUp(w);

w = page(); w.localStorage.setItem('mathmatix.actGuestTest', JSON.stringify({ status: 'completed', sessionId: 's', token: 't' }));
w.MathMatixTour.showOnArrival();
out.tourWithFinishedGuestTest = tourUp(w);

w = page(); w.localStorage.setItem('mathmatix.satGuestTest', JSON.stringify({ status: 'active' }));
w.MathMatixTour.showOnArrival();
out.tourWithUnfinishedGuestTest = tourUp(w);

w = page(); { const o = w.document.createElement('div'); o.className = 'actt-overlay'; o.style.display = 'flex'; w.document.body.appendChild(o); }
w.MathMatixTour.showOnArrival();
out.tourWithReportUp = tourUp(w);

w = page(); w.localStorage.setItem('mathmatix.actGuestTest', JSON.stringify({ status: 'completed' }));
w.MathMatixTour.show();
out.tourManual = tourUp(w);

process.stdout.write(JSON.stringify(out));
process.exit(0);
