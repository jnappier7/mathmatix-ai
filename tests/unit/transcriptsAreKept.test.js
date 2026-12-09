/**
 * Nothing may shorten a tutoring transcript.
 *
 * Until 2026-12-06 a daily cron (scripts/archiveOldConversations.js) replaced
 * the whole message history of any conversation idle for 24 hours with a
 * summary. The retention policy publishes 12 months for conversations, the
 * FERPA export promises the message history, and the transcript viewers, a
 * course's one long conversation and the grading stamps all read the messages.
 *
 * The job is gone. This keeps it, and anything shaped like it, from coming
 * back: a scheduled script or a route that assigns a conversation's messages
 * wholesale.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function jsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(rel));
    else if (entry.name.endsWith('.js')) out.push(rel);
  }
  return out;
}

describe('the archive job is gone', () => {
  test('no script, no npm alias, no cron entry', () => {
    expect(fs.existsSync(path.join(ROOT, 'scripts', 'archiveOldConversations.js'))).toBe(false);
    expect(Object.keys(require('../../package.json').scripts)).not.toContain('cron:archive');

    const crons = read('render.yaml').split('\n').filter(l => /^\s+(name|dockerCommand):/.test(l)).join('\n');
    expect(crons).not.toMatch(/archive/i);
  });

  test('the retention policy still says 12 months for conversations', () => {
    const { DEFAULT_RETENTION_POLICY } = require('../../utils/dataRetention');
    expect(DEFAULT_RETENTION_POLICY.inactiveConversations.days).toBe(365);
  });
});

describe('no code replaces a message history wholesale', () => {
  // `x.messages = [...]` or `$set: { messages: ... }`. Appending ($push,
  // .push) and building a NEW conversation are not matches.
  const ASSIGN = /\.messages\s*=\s*\[|\$set\s*:\s*\{[^}]*\bmessages\s*:/;

  // Not reachable from any route or job (only its own unit test calls it).
  const KNOWN = new Set([path.join('services', 'chatService.js')]);

  test('routes, services, utils and scripts', () => {
    const offenders = ['routes', 'services', 'utils', 'scripts']
      .flatMap(jsFiles)
      .filter(rel => !KNOWN.has(rel))
      .filter(rel => ASSIGN.test(read(rel)));
    expect(offenders).toEqual([]);
  });

  test('the one known helper is still called by nothing', () => {
    const callers = ['routes', 'services', 'utils', 'scripts']
      .flatMap(jsFiles)
      .filter(rel => rel !== path.join('services', 'chatService.js'))
      .filter(rel => /\bclearConversation\s*\(/.test(read(rel)));
    expect(callers).toEqual([]);
  });
});
