// tests/unit/moreToolsSheetClearsNav.test.js
//
// QA handoff 2026-10-14 §4, witnessed at 375×812 in a browser harness: the
// More Tools bottom sheet (z 2100) sat under the bottom nav (z 9000) with no
// room reserved — Log Out spanned 708–796 under a nav starting at 753. After:
// every tile clears the nav (Log Out 649–737) and passes elementFromPoint.

const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');

test('the nav reserves its own height inside the More Tools sheet', () => {
  const src = read('public/js/bottom-nav.js');
  expect(src).toMatch(/body\.mbn-space #more-tools-menu\.active\{/);
  expect(src).toMatch(/padding-bottom:calc\(var\(--mm-nav-h,64px\) \+ 16px\) !important;/);
});

test('bottom-nav.js cache-buster moved', () => {
  expect(read('public/chat.html')).toMatch(/\/js\/bottom-nav\.js\?v=7"/); // bumped again for Practice dismissal
});

test('Practice dismisses on worksheet launch, second tap, Escape and composer focus', () => {
  // jsdom 27 needs a native Node module loader outside the Jest worker.
  const probe = function () {
    const { JSDOM } = require('jsdom');
    const assert = require('node:assert/strict');
    const { window } = new JSDOM('<input id="user-input">', { runScripts: 'outside-only' });
    const doc = window.document;
    window.MM_FEATURES = { bottomNav: true };
    window.eval(require('fs').readFileSync('public/js/bottom-nav.js', 'utf8'));
    doc.dispatchEvent(new window.Event('DOMContentLoaded'));
    const tab = doc.querySelector('[data-key="practice"]');
    const sheet = doc.querySelector('.mbn-sheet');
    const link = doc.querySelector('#mbn-pack');
    link.addEventListener('click', e => e.preventDefault());
    for (const dismiss of [
      () => link.click(),
      () => tab.click(),
      () => doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })),
      () => doc.querySelector('input').focus(),
    ]) {
      tab.click();
      assert.equal(sheet.inert, false);
      assert.equal(sheet.classList.contains('open'), true);
      dismiss();
      assert.equal(sheet.inert, true);
      assert.equal(sheet.classList.contains('open'), false);
      assert.equal(tab.getAttribute('aria-expanded'), 'false');
    }
    window.close();
  };
  require('child_process').execFileSync(process.execPath, ['-e', '(' + probe.toString() + ')()'], {
    cwd: path.resolve(__dirname, '../..'), timeout: 8000,
  });
});
