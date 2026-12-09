/**
 * chat.html at 769–900px (iPad portrait, small laptop windows).
 *
 * The stage is one column there. Two things broke it (2026-12-07): the base
 * `.cr-tutor-hero` rule sits later in chat-redesign.css than the max-width:900
 * "compact banner" rules and won (hero 580px, conversation 70px at 900x700),
 * and a grid with no row template stretches its auto rows, leaving an empty
 * gap above the chat even with the hero capped. The band is a flex column
 * with selectors that outrank the base rules. Geometry is checked by eye in
 * headless Chromium; this pins the rules that make it hold.
 */
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '../../public/css/chat-redesign.css'), 'utf8');

function band() {
  const open = '@media (min-width: 769px) and (max-width: 900px) {';
  const blocks = css.split(open).slice(1).map((b) => b.split('\n}\n')[0]);
  return blocks.find((b) => b.includes('.cr-tutor-hero')) || '';
}
function rule(block, selector) {
  const at = block.indexOf(selector + ' {');
  return at < 0 ? '' : block.slice(at, block.indexOf('}', at));
}

describe('chat tablet band (769–900px)', () => {
  const b = band();

  test('the band has its own block, apart from phones and the desktop', () => {
    expect(b).not.toBe('');
  });

  test('the stage is a flex column, so no grid row can be stretched open', () => {
    const stage = rule(b, 'body.cr-mode:not(.cr-voice) .cr-stage');
    expect(stage).toMatch(/display:\s*flex/);
    expect(stage).toMatch(/flex-direction:\s*column/);
  });

  test('the hero is a fixed-height banner and undoes every base size rule', () => {
    const hero = rule(b, 'body.cr-mode:not(.cr-voice) .cr-tutor-hero');
    expect(hero).toMatch(/height:\s*112px/);
    expect(hero).toMatch(/min-height:\s*0/);
    expect(hero).toMatch(/max-height:\s*none/);
    expect(hero).toMatch(/margin-bottom:\s*0/);
    expect(hero).toMatch(/flex:\s*0 0 auto/);
  });

  test('the conversation takes the rest and drops the side-by-side margin and cap', () => {
    const chat = rule(b, 'body.cr-mode:not(.cr-voice) #chat-container');
    expect(chat).toMatch(/flex:\s*1 1 0/);
    expect(chat).toMatch(/max-height:\s*none/);
    expect(chat).toMatch(/margin-bottom:\s*0 !important/);
  });

  test('every rule in the band outranks the base rules and leaves voice mode alone', () => {
    const selectors = b.split('\n').filter((l) => /\{\s*$/.test(l) && !l.trim().startsWith('/*'));
    expect(selectors.length).toBeGreaterThan(4);
    selectors.forEach((s) => expect(s.trim().startsWith('body.cr-mode:not(.cr-voice) ')).toBe(true));
  });
});
