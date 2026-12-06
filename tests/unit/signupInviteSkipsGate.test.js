/**
 * An invited visitor reaches the signup form with their code intact.
 *
 * Site audit, 2026-12-06: a parent's link for their child
 * (/signup.html?parentCode=ML1I8R) bounced to /onboarding.html, asked "Who
 * will be using Mathmatix?", and came back to /signup.html WITHOUT the code —
 * the child's account was created unlinked from the parent who invited them.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '../../public/js/signup-onboarding-gate.js'), 'utf8');

function visit(search, { referrer = '', pending = null, skip = null } = {}) {
  const store = (init) => {
    const m = new Map(Object.entries(init));
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
  };
  let redirected = null;
  const window = {
    location: { search, replace: (u) => { redirected = u; } },
    console: { warn() {} },
  };
  vm.runInNewContext(SRC, {
    window,
    document: { referrer },
    URLSearchParams,
    console: { warn() {} },
    localStorage: store(pending ? { 'mathmatix.pendingOnboardingIntent': pending } : {}),
    sessionStorage: store(skip ? { 'mathmatix.skipOnboardingGate': '1' } : {}),
  });
  return redirected;
}

describe('signup gate', () => {
  test('a first-time visitor with no invite still gets the onboarding prompt', () => {
    expect(visit('')).toBe('/onboarding.html');
    expect(visit('?ref=abc')).toBe('/onboarding.html?ref=abc');
  });
  test("a parent's link for their child stays on the form", () => {
    expect(visit('?parentCode=ML1I8R')).toBeNull();
    expect(visit('?parentCode=MATH-3F9A')).toBeNull();
  });
  test("a teacher's class link stays on the form", () => {
    expect(visit('?code=ALG1-3F9A')).toBeNull();
  });
  test('a malformed code is not an invitation', () => {
    expect(visit('?parentCode=<script>')).toMatch(/^\/onboarding\.html/);
    expect(visit('?code=')).toMatch(/^\/onboarding\.html/);
  });
  test('the existing ways through still work', () => {
    expect(visit('', { referrer: 'https://www.mathmatix.ai/onboarding.html' })).toBeNull();
    expect(visit('', { pending: '{"x":1}' })).toBeNull();
    expect(visit('?skipOnboarding=1')).toBeNull();
  });
});
