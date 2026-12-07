/**
 * Two things a student saw on their first signed-in turn (live, 2026-12-06):
 *
 *  1. The coin counter came to rest on 153 when the balance was 128. A solve
 *     and the quest it finished each started a count-up; the quest's added its
 *     coins to a counter that already showed the new balance, and the older
 *     count-up kept writing after the newer one had finished.
 *  2. The trial banner was position:fixed at the top of every screen, on top
 *     of the header.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = (f) => fs.readFileSync(path.join(__dirname, '../../public/js/modules', f), 'utf8');

/** coinFx.js in a sandbox with a hand-driven clock. */
function loadCoinFx(startText) {
  const el = {
    textContent: String(startText),
    closest: () => null,
    classList: { add() {}, remove() {} },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }),
    offsetWidth: 0,
  };
  let now = 0;
  const timers = [];
  const frames = [];
  const node = () => ({ style: { setProperty() {} }, addEventListener() {}, remove() {} });
  const sandbox = {
    window: { matchMedia: () => ({ matches: false }), innerWidth: 1000, innerHeight: 800, MM_SOUND_ENABLED: false },
    document: { getElementById: () => el, createElement: node, body: { appendChild() {} } },
    performance: { now: () => now },
    requestAnimationFrame: (fn) => frames.push(fn),
    setTimeout: (fn, ms) => timers.push({ at: now + (ms || 0), fn }),
    localStorage: { getItem: () => null },
  };
  vm.runInNewContext(read('coinFx.js').replace(/^export /gm, ''), sandbox);
  const advance = (ms) => {
    const end = now + ms;
    while (now < end) {
      now = Math.min(end, now + 16);
      timers.filter((t) => t.at <= now && !t.done).forEach((t) => { t.done = true; t.fn(); });
      frames.splice(0).forEach((fn) => fn(now));
    }
  };
  return { el, advance, show: sandbox.window.showCoinReward };
}

describe('coin counter', () => {
  test('a solve and its quest on one turn end on the server balance', () => {
    const { el, advance, show } = loadCoinFx(100);
    // What the page did: something refreshed the counter to the new balance,
    // then the quest's celebration (+25) and the solve's (+3) both ran.
    el.textContent = '128';
    advance(400); show(25, undefined, 128);
    advance(200); show(3, { x: 0, y: 0 }, 128);
    advance(3000);
    expect(el.textContent).toBe('128');
  });

  test('an older count-up cannot overwrite a newer one', () => {
    const { el, advance, show } = loadCoinFx(100);
    show(60);              // heading for 160
    advance(600);          // its count-up is under way
    show(5, undefined, 130);
    advance(3000);
    expect(el.textContent).toBe('130');
  });

  test('the quest celebration is given the balance, not left to add it up', () => {
    const src = read('gamification.js');
    expect(src).toMatch(/export function processGamificationEvents\(gamification, coinBalance\)/);
    expect(src).toMatch(/showCoinReward\(coinsThisTurn, undefined, total\)/);
    const script = fs.readFileSync(path.join(__dirname, '../../public/js/script.js'), 'utf8');
    expect(script).toContain('processGamificationEvents(data.gamification, data.coins)');
  });
});

describe('trial banner', () => {
  const src = read('billing.js');
  const css = src.slice(src.indexOf('ensureTrialBannerStyles'), src.indexOf('export function updateTrialBanner'));

  test('is a row of the page on a wide screen, not a layer over the header', () => {
    const base = css.slice(css.indexOf('#trial-banner {'), css.indexOf('@media (max-width: 768px)'));
    expect(base).toMatch(/position:\s*relative/);
    expect(base).not.toMatch(/position:\s*fixed/);
    // ...and it is the FIRST row, so the header starts under it.
    expect(src).toContain('document.body.insertBefore(banner, document.body.firstChild)');
  });

  test('on a phone it leaves by itself and comes back once a day', () => {
    expect(css).toMatch(/@media \(max-width: 768px\)[\s\S]*position:\s*fixed/);
    expect(src).toMatch(/banner\.classList\.add\('is-away'\)/);
    expect(src).toMatch(/days > 3 && \(trialBannerClosedToday\(\) \|\| \(phone && trialBannerSeenToday\(\)\)\)/);
  });

  test('can be closed', () => {
    expect(src).toContain('mm-trial-close');
    expect(src).toMatch(/aria-label="Hide this notice"/);
  });
});
