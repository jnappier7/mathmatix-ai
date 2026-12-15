# Name Shield

`mathmatix.ai/name-shield` — teachers and admins only.

Hides student names on scanned tests and replaces them with codes, so the scans can be shared, and
puts the names back on whatever comes back. Several scans can be loaded at once; each gets its own
coded file and key, and no code is used twice.

## The rule

Nothing a teacher drops on the page leaves their computer. The page has no upload, no API and no
analytics, and the response's Content-Security-Policy (`connect-src 'none'`, `form-action 'none'`,
`script-src 'self'`) makes the browser refuse any attempt. `tests/unit/nameShieldPage.test.js` pins
the policy, the role gate and the absence of network calls in the script.

Do not add a `fetch`, a third-party script, an analytics tag or a font to this page.

## Files

| File | What it is |
|------|------------|
| `utils/nameShield/index.js` | Role gate, response headers, asset versioning |
| `utils/nameShield/page.html` | The page. Outside `public/` on purpose (see `index.js`) |
| `public/js/name-shield.js` | The tool |
| `public/css/name-shield.css` | Its styles |
| `public/vendor/name-shield/` | pdf.js 3.11.174 (Apache-2.0) and pdf-lib 1.17.1 (MIT) |

The route is in `config/routes.js` (`/name-shield`). The links to it are on the teacher dashboard
(Resources tab) and the admin dashboard (Teacher Tools panel).

## Where the page comes from

The tool is also distributed as a single offline HTML file. `page.html`, `name-shield.js` and
`name-shield.css` are that file split into parts, with the libraries moved out to
`public/vendor/name-shield/`. When the tool changes, replace all three together.

The `?v=` on each asset URL is a hash of the asset files, computed in `index.js`. There is nothing
to bump by hand.
