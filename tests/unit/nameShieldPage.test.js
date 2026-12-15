/**
 * Name Shield (utils/nameShield, /name-shield) — the three promises the page makes.
 *
 *   1. Teachers and admins only. A user is judged by every role they HOLD, not the one in view.
 *   2. Nothing leaves the teacher's computer: the response's own Content-Security-Policy refuses
 *      every kind of outbound request, and the script contains none.
 *   3. The page cannot be reached around the gate, and loads only the files it names.
 *
 * Scans on that page carry student names and handwriting. Each check below is a way the promise
 * could quietly stop being true.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const supertest = require('supertest');
const nameShield = require('../../utils/nameShield');

const ROOT = path.join(__dirname, '..', '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// Signs a user in from a header, the way passport would from a session cookie.
function makeApp() {
  const app = express();
  app.use((req, _res, next) => {
    const raw = req.get('X-Test-User');
    req.user = raw ? JSON.parse(raw) : null;
    req.isAuthenticated = () => !!req.user;
    next();
  });
  app.get(['/name-shield', '/name-shield.html'], nameShield.requireTeacherOrAdmin, nameShield.nameShieldPage);
  return app;
}
const as = (user) => supertest(makeApp()).get('/name-shield').set('X-Test-User', JSON.stringify(user));

describe('Name Shield: who can open it', () => {
  test.each([
    ['a teacher', { role: 'teacher', roles: ['teacher'] }],
    ['an admin', { role: 'admin', roles: ['admin'] }],
    ['a teacher who is viewing as a parent', { role: 'parent', roles: ['parent', 'teacher'] }],
    ['a legacy account with only the role string', { role: 'teacher' }],
  ])('%s gets the page', async (_who, user) => {
    const res = await as(user);
    expect(res.status).toBe(200);
    expect(res.text).toContain('<h1>Name Shield</h1>');
  });

  test.each([
    ['a student', { role: 'student', roles: ['student'] }],
    ['a parent', { role: 'parent', roles: ['parent'] }],
    ['an account with a malformed roles array', { roles: [null] }],
  ])('%s is sent to the login page and gets none of it', async (_who, user) => {
    const res = await as(user);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/login.html');
    expect(res.text).not.toContain('Name Shield');
  });

  test('a visitor who is not signed in is sent to the login page', async () => {
    const res = await supertest(makeApp()).get('/name-shield.html');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/login.html');
  });

  test('the real route puts sign-in and the role gate in front of the page', () => {
    const routes = read('config/routes.js');
    expect(routes).toMatch(/app\.get\(\['\/name-shield', '\/name-shield\.html'\], isAuthenticated, nameShield\.requireTeacherOrAdmin, nameShield\.nameShieldPage\)/);
  });
});

describe('Name Shield: nothing leaves the computer', () => {
  const directives = () => Object.fromEntries(nameShield.NAME_SHIELD_CSP.split('; ').map((d) => {
    const [name, ...rest] = d.split(' ');
    return [name, rest.join(' ')];
  }));

  test('the page is sent with its own policy, not the site-wide one', async () => {
    const res = await as({ roles: ['teacher'] });
    expect(res.headers['content-security-policy']).toBe(nameShield.NAME_SHIELD_CSP);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toMatch(/noindex/);
  });

  test('the policy refuses every outbound channel', () => {
    const d = directives();
    expect(d['default-src']).toBe("'none'");
    expect(d['connect-src']).toBe("'none'");      // fetch, XHR, WebSocket, EventSource, sendBeacon
    expect(d['form-action']).toBe("'none'");
    expect(d['img-src']).toBe('data: blob:');     // no image beacon to any host, ours included
    expect(d['frame-ancestors']).toBe("'none'");
  });

  test('only our own files can run: no inline script, no eval, no other origin', () => {
    const d = directives();
    expect(d['script-src']).toBe("'self'");
    expect(nameShield.NAME_SHIELD_CSP).not.toMatch(/unsafe-eval|nonce-|https?:/);
  });

  test('the page repeats the policy in a meta tag, in case a header is ever lost', () => {
    const page = fs.readFileSync(nameShield.PAGE, 'utf8');
    const meta = page.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
    expect(meta).not.toBeNull();
    // frame-ancestors is ignored in a meta tag, so it is the one directive left out there.
    expect(meta[1]).toBe(nameShield.NAME_SHIELD_CSP.replace("; frame-ancestors 'none'", ''));
  });

  test('the tool itself never calls out', () => {
    const js = read('public/js/name-shield.js').replace(/^\/\*[\s\S]*?\*\//, '');   // drop the header comment
    expect(js).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|navigator\.serviceWorker|\bimport\s*\(/);
    expect(js).not.toMatch(/https?:\/\//);
  });
});

describe('Name Shield: the page and its files', () => {
  const page = () => fs.readFileSync(nameShield.PAGE, 'utf8');

  test('the page is not in public/, where the fall-through HTML handler would serve it to anyone', () => {
    expect(fs.existsSync(path.join(PUBLIC_DIR, 'name-shield.html'))).toBe(false);
    expect(nameShield.PAGE.startsWith(PUBLIC_DIR + path.sep)).toBe(false);
  });

  test('it has no inline script and loads nothing from another origin', () => {
    const html = page();
    const scripts = html.match(/<script\b[^>]*>/g) || [];
    expect(scripts.length).toBeGreaterThan(0);
    for (const tag of scripts) expect(tag).toMatch(/\bsrc="\/[^/]/);
    expect(html).not.toMatch(/(src|href)="(https?:)?\/\//);
    expect(html).not.toMatch(/\son[a-z]+="/);    // no inline handlers either: script-src would block them
  });

  test('every file it loads is one the asset list names, and each exists', () => {
    const html = page();
    const loaded = [...html.matchAll(/(?:src|href)="\/([^"?]+)\?v=__ASSET_VERSION__"/g)].map((m) => m[1]).sort();
    expect(loaded).toEqual([...nameShield.ASSETS].sort());
    for (const rel of nameShield.ASSETS) expect(fs.existsSync(path.join(PUBLIC_DIR, rel))).toBe(true);
  });

  test('asset URLs carry a version, so an update is not served stale by the service worker', async () => {
    const res = await as({ roles: ['admin'] });
    expect(res.text).not.toContain('__ASSET_VERSION__');
    const versions = new Set([...res.text.matchAll(/\?v=([0-9a-f]+)"/g)].map((m) => m[1]));
    expect(versions.size).toBe(1);
    expect([...versions][0]).toMatch(/^[0-9a-f]{12}$/);
  });

  test('both dashboards link to it', () => {
    expect(read('public/teacher-dashboard.html')).toContain('href="/name-shield"');
    expect(read('public/admin-dashboard.html')).toContain('href="/name-shield"');
  });
});
