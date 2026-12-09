/**
 * The under-13 "a parent needs to approve" screen (seen on the live site):
 * pink text on a pink card, an input that stayed live because the code looked
 * for an element that does not exist, and a "Finish setting up" button that
 * looped — chat sent the child to onboarding, onboarding sent them back.
 */
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
const script = read('public/js/script.js');
const onboarding = read('public/js/onboarding.js');
const chat = read('public/chat.html');

const at = script.indexOf('function showConsentRequiredPrompt');
const block = script.slice(at, script.indexOf('function showRateLimitCountdown', at));

describe('chat: the consent-required card', () => {
  test('disables the composer that is actually on the page', () => {
    expect(chat).toContain('id="user-input"');
    expect(chat).not.toContain('id="chat-input"');
    expect(block).toContain("getElementById('user-input')");
    expect(block).not.toContain("getElementById('chat-input')");
    expect(block).toContain("'contenteditable', 'false'");
  });

  test('paints its own readable colours instead of the shared error style', () => {
    expect(block).not.toMatch(/class(Name)?\s*=\s*['"][^'"]*system-error/);
    expect(block).toMatch(/background:#fff8e1; color:#3d2f00/);
  });

  test('takes the trial countdown off a screen where nothing can be used', () => {
    expect(block).toContain("getElementById('trial-banner')");
  });
});

describe('onboarding: a finished questionnaire with a gate still open', () => {
  const start = onboarding.indexOf("fetch('/api/onboarding/status'");
  const status = onboarding.slice(start, start + 1200);

  test('shows the open gate instead of bouncing back to chat', () => {
    const gate = status.indexOf('data.needsDob || data.needsParentalConsent || data.needsSelfConsent');
    const bounce = status.indexOf("window.location.replace('/chat.html')");
    expect(gate).toBeGreaterThan(-1);
    expect(bounce).toBeGreaterThan(gate);
  });

  test('a child already linked to a parent is told to wait, not asked for the code again', () => {
    expect(onboarding).toContain('s.parentLinked');
    expect(read('routes/onboarding.js')).toContain('parentLinked: Array.isArray(u.parentIds)');
  });
});
