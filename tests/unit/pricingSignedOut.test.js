/**
 * The pricing page decides who is signed in by asking the server.
 *
 * Site audit, 2026-12-06: a visitor with no account saw "Current" and a
 * disabled "Your Current Plan" on the free card. Cause: the page tested
 * document.cookie for 'connect.sid', which is httpOnly and invisible to
 * script — so EVERYONE was treated as signed out, and a signed-in student
 * pressing "Get Mathmatix+" was sent to the signup page instead of checkout.
 */
const fs = require('fs');
const path = require('path');
const html = fs.readFileSync(path.join(__dirname, '../../public/pricing.html'), 'utf8');
const code = html.replace(/\/\/[^\n]*/g, '');

test('no script reads the session cookie', () => {
  expect(code).not.toMatch(/document\.cookie/);
  expect(code).not.toMatch(/connect\.sid/);
});
test('the session cookie really is httpOnly (why reading it can never work)', () => {
  expect(fs.readFileSync(path.join(__dirname, '../../config/middleware.js'), 'utf8')).toMatch(/httpOnly:\s*true/);
});
test('the free card claims nothing until the server says so', () => {
  expect(html).toMatch(/<div class="card-badge" style="display:none">Current<\/div>/);
  expect(html).toMatch(/id="free-cta"[^>]*>Start free</);
  expect(html).not.toMatch(/<button class="card-cta card-cta-current" disabled>Your Current Plan<\/button>/);
});
test('a 401 from billing status means signed out, not "session expired"', () => {
  expect(html).toMatch(/await fetch\('\/api\/billing\/status'/);
  expect(html).toMatch(/res\.status === 401 \|\| res\.status === 403\) \{ setupSignedOut\(\); return; \}/);
});
test('checkout is only attempted for a signed-in visitor', () => {
  expect(html).toMatch(/if \(!signedIn\) \{ window\.location\.href = '\/signup\.html'; return; \}/);
});
