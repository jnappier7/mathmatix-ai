// utils/nameShield/index.js
//
// Name Shield — mathmatix.ai/name-shield. Teachers and admins only.
//
// A teacher drops in scanned tests; the page blacks out each student's name, stamps a code in its
// place, and saves a key so the names can be put back later. ALL of it runs in the browser. The
// scans hold student names and handwriting, so the one rule this file exists to enforce is:
//
//     nothing a teacher drops on that page may leave their computer — not even to this server.
//
// That is not left to the page's good behaviour. The response carries its own Content-Security-Policy
// (replacing the site-wide one from config/middleware.js for this path) with `connect-src 'none'`
// and `form-action 'none'`, so fetch, XHR, WebSocket, sendBeacon and form posts are refused by the
// browser itself, and `script-src 'self'` with no nonce and no 'unsafe-inline', so nothing but our
// own four files can run there.
//
// Two things follow from that, and both are easy to undo by accident:
//
//   1. The page is sent with res.send(), NOT res.sendFile(). The sendFile wrapper in
//      config/middleware.js injects the PWA tags and service-worker registration into every .html
//      it serves; this page must load nothing it does not name.
//   2. page.html lives HERE, not in public/. The fall-through handler at the bottom of
//      config/routes.js serves any public/*.html to anyone, and the repo-wide page suites
//      (i18n, analytics, bundles) read every file in that folder.
//
// The page's script, stylesheet and libraries ARE in public/ (js/name-shield.js,
// css/name-shield.css, vendor/name-shield/). They hold no data and no secrets — only the tool.
// See README.md in this folder for how they are produced.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { rolesOf } = require('../roleQuery');

const PAGE = path.join(__dirname, 'page.html');
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');

// Every file the page loads. Their combined hash becomes the ?v= on each URL, so a deploy that
// changes any of them changes the URL — public/sw.js serves .js and .css stale-while-revalidate,
// and without this a teacher would run the previous version once after every update.
const ASSETS = [
  'css/name-shield.css',
  'js/name-shield.js',
  'vendor/name-shield/pdf.min.js',
  'vendor/name-shield/pdf.worker.min.js',
  'vendor/name-shield/pdf-lib.min.js',
];

const NAME_SHIELD_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",   // the page positions its boxes with style attributes
  "img-src data: blob:",                // page previews are in-memory images, never URLs
  "font-src 'none'",
  "connect-src 'none'",                 // the rule: no fetch / XHR / WebSocket / beacon
  "worker-src 'none'",
  "object-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

let cached = null;

function assetVersion() {
  const hash = crypto.createHash('sha256');
  for (const rel of ASSETS) hash.update(fs.readFileSync(path.join(PUBLIC_DIR, rel)));
  return hash.digest('hex').slice(0, 12);
}

function renderPage() {
  // Read once in production; re-read in development so an edit shows up on reload.
  if (cached && process.env.NODE_ENV === 'production') return cached;
  cached = fs.readFileSync(PAGE, 'utf8').replace(/__ASSET_VERSION__/g, assetVersion());
  return cached;
}

/** Teachers and admins. Reads every role the user HOLDS (utils/roleQuery), not the one in view. */
function canUseNameShield(user) {
  const roles = rolesOf(user);
  return roles.includes('teacher') || roles.includes('admin');
}

// Mount after isAuthenticated. Mirrors isTeacher / isAdmin in middleware/auth.js: a signed-in user
// without the role is sent to /login.html, which forwards them to their own dashboard.
function requireTeacherOrAdmin(req, res, next) {
  if (req.isAuthenticated && req.isAuthenticated() && canUseNameShield(req.user)) return next();
  return res.redirect('/login.html');
}

function nameShieldPage(req, res, next) {
  let html;
  try {
    html = renderPage();
  } catch (err) {
    return next(err);
  }
  res.set({
    'Content-Security-Policy': NAME_SHIELD_CSP,
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow',
    'Referrer-Policy': 'no-referrer',
  });
  res.type('html').send(html);
}

module.exports = {
  nameShieldPage,
  requireTeacherOrAdmin,
  canUseNameShield,
  NAME_SHIELD_CSP,
  ASSETS,
  PAGE,
};
