#!/usr/bin/env node
/**
 * REPAIR: fraction items in the problem bank.
 *
 * Two owner-hit defects (2026-12-01), fixed in one pass because they touch the
 * same rows and the second depends on the first:
 *
 *   1. Operands not in lowest terms — "Subtract: 2/8 - 1/5", "Multiply: 6/4 ×
 *      4/15". Rewritten to the same value in lowest terms. A like-denominator
 *      sum is left alone (3/8 − 2/8 is a like-denominator item because of the
 *      2/8). An operand that is a whole number in disguise (2/2, 6/3) retires
 *      the item, as does a rewrite that would duplicate another item.
 *   2. Give-away choices — the key the only fraction among whole numbers
 *      ("5 ; 6 ; 3 ; 4/3"). Rebuilt from real procedural errors
 *      (utils/fractionDistractors.js). Unreduced keys ("24/10") go to lowest
 *      terms on the way; the old form stays in answer.equivalents.
 *
 *   node scripts/repairFractionItems.js                  # dry run against MONGO_URI (read-only)
 *   node scripts/repairFractionItems.js --from=bank.json # dry run against an exported array
 *   node scripts/repairFractionItems.js --write          # apply; originals are copied to BACKUP first
 *   --samples=N  rows printed per skill (default 6)
 *
 * Idempotent: a second run plans nothing. Run from the Render Shell.
 */

'use strict';

const { assessOptions, correctOptionIndex } = require('../utils/distractorQuality');
const { normalizeOptions, keyLabelOf, LABELS } = require('../utils/mcOptions');
const F = require('../utils/fractionDistractors');

const STAMP = '2026-12-01';
const BACKUP = 'problems_backup_2026_12_01_fractions';
const TAG_WHOLE = `fraction-operand-whole-number-${STAMP}`;
const TAG_DUP = `duplicate-after-operand-reduction-${STAMP}`;
// Skills whose answer is signed by nature: sign errors are the distractors.
const SIGNED_SKILLS = new Set(['slope', 'slope-from-two-points', 'MS.FNC.3']);

// Answers that cannot exceed 1: a wrong answer above it is no answer at all.
const PART_OF_WHOLE = /probab|shaded|equal parts|fraction of|fractions-as-parts|fraction-concepts/i;

// Deterministic per item, so the dry run shows exactly what --write writes.
function seededRandom(seedStr) {
  let h = 2166136261;
  for (const ch of String(seedStr)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}
function shuffle(arr, rand) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const optionTexts = p => normalizeOptions(p.options).map(o => String(o.text).trim());
const hasOptions = p => Array.isArray(p.options) && p.options.length >= 2;

/**
 * Which option holds the key. The option whose TEXT is answer.value wins over
 * `correctOption`: the bank carries stale letters ("C" pointing at "3" beside
 * the real key "4/3"), and a check that trusted the letter read those cards
 * as an integer key among integers — nothing to fix.
 */
function keyIndex(p) {
  const texts = optionTexts(p);
  const value = String(p.answer && typeof p.answer === 'object' ? p.answer.value ?? '' : '').trim();
  const byText = value ? texts.indexOf(value) : -1;
  if (byText >= 0) return byText;
  const k = correctOptionIndex(p);
  return k == null ? -1 : k;
}

/** `correctOption` names an option that is not the key. */
function staleLetter(p) {
  if (!hasOptions(p)) return false;
  const label = keyLabelOf(p);
  const k = keyIndex(p);
  return k >= 0 && !!label && LABELS.indexOf(label) !== k;
}

/**
 * No option the app can resolve holds the key: a whole-number answer whose
 * option was written "1/1" or "4/1" with no correctOption. The card cannot be
 * graded as multiple choice at all, so no game or quiz will deal it.
 */
function keyUnresolved(p) {
  if (!hasOptions(p)) return false;
  const label = keyLabelOf(p);
  const value = String(p.answer && typeof p.answer === 'object' ? p.answer.value ?? '' : '').trim();
  return !label || optionTexts(p)[LABELS.indexOf(label)] !== value;
}

/** The key is a fraction and no wrong answer is — it stands out by its form alone. */
function givesItselfAway(p) {
  if (!hasOptions(p)) return false;
  const texts = optionTexts(p);
  const k = keyIndex(p);
  if (k < 0) return false;
  const key = F.parseValue(texts[k]);
  if (!key || key.d === 1) return false;
  return texts.every((t, i) => i === k || /^-?\d+$/.test(t));
}

/**
 * The mirror image: a whole-number key (2/3 + 1/3 = 1) and every wrong answer
 * a fraction. Only judged on bare arithmetic, where we wrote the choices —
 * an authored item may mean it.
 */
function wholeKeyAlone(p) {
  if (!hasOptions(p)) return false;
  const texts = optionTexts(p);
  const k = keyIndex(p);
  const key = k < 0 ? null : F.parseValue(texts[k]);
  if (!key || key.d !== 1) return false;
  return texts.every((t, i) => { const o = F.parseValue(t); return i === k || (!!o && o.d !== 1); });
}

function buildOptions(p, keyText, distractors) {
  const order = shuffle([keyText, ...distractors], seededRandom(p._id && p._id.$oid ? p._id.$oid : p._id));
  const options = order.map((text, i) => ({ label: LABELS[i], text }));
  return { options, correctOption: LABELS[order.indexOf(keyText)] };
}

/** The item as it would be after `set`, checked the way the app reads it. */
function verify(p, set) {
  const after = { ...p, ...set, answer: { ...p.answer, value: set['answer.value'] ?? p.answer.value } };
  if (!set.options) return null;
  const a = assessOptions(after);
  if (!a.ok) return a.issues.map(i => i.code).join(',');
  const label = keyLabelOf(after);
  const texts = optionTexts(after);
  if (!label || texts[LABELS.indexOf(label)] !== String(after.answer.value)) return 'key does not resolve to its option';
  if (givesItselfAway(after) || wholeKeyAlone(after)) return 'still gives itself away';
  return null;
}

/**
 * Plan the repair for a list of ACTIVE problem docs. Pure.
 * @returns {{ updates: Array<{p, set, why}>, retire: Array<{p, tag}>, failed: Array<{p, error}> }}
 */
function planRepair(docs) {
  const active = docs.filter(p => p && p.isActive !== false && p.prompt);
  const updates = []; const retire = []; const failed = [];
  // Prompts already taken, per skill — a rewrite must not create a twin.
  const taken = new Set(active.map(p => `${p.skillId}|${String(p.prompt).trim()}`));

  for (const p of active) {
    const prompt = String(p.prompt).trim();
    const parsed = F.parseArithmetic(prompt);
    const value = p.answer && typeof p.answer === 'object' ? p.answer.value : undefined;

    // Keyed by letter ("D"): the key lives in the option, not in answer.value,
    // and rewriting one without the other is how keys came apart before
    // (scripts/regenerateStaleMcOptions.js). Reported, never rewritten.
    if (/^[A-H]$/.test(String(value == null ? '' : value).trim())) {
      if (givesItselfAway(p)) failed.push({ p, error: 'give-away choices on a letter-keyed item' });
      continue;
    }

    if (parsed) {
      // ── Tier 1: a/b ∘ c/d — we can re-solve it, so everything is checked. ──
      const key = F.evaluate(parsed);
      const stored = F.parseValue(value);
      if (!key || !stored || !F.sameValue(key, stored)) {
        failed.push({ p, error: `stored key ${JSON.stringify(value)} is not ${key ? F.fractionText(key) : 'defined'}` });
        continue;
      }
      const r = F.reduceOperands(prompt);
      if (r.action === 'retire') { retire.push({ p, tag: TAG_WHOLE }); continue; }
      const set = {}; const why = [];
      let now = parsed;
      if (r.action === 'rewrite') {
        const k = `${p.skillId}|${r.prompt}`;
        if (taken.has(k)) { retire.push({ p, tag: TAG_DUP }); continue; }
        taken.add(k);
        set.prompt = r.prompt; why.push('operands');
        now = F.parseArithmetic(r.prompt);
      }
      const keyText = F.fractionText(key);
      if (String(value).trim() !== keyText) {
        set['answer.value'] = keyText; why.push('key');
        const old = Array.isArray(p.answer.equivalents) ? p.answer.equivalents.map(String) : [];
        const extra = [String(value).trim(), keyText, F.mixedNumber(keyText)].filter(Boolean);
        set['answer.equivalents'] = [...new Set([...old, ...extra])];
      }
      const badChoices = givesItselfAway(p) || wholeKeyAlone(p) || staleLetter(p) || keyUnresolved(p) || !assessOptions(p).ok;
      if (hasOptions(p) && (why.length || badChoices)) {
        const d = F.arithmeticDistractors(now);
        if (!d) { failed.push({ p, error: 'fewer than 3 distinct distractors' }); continue; }
        Object.assign(set, buildOptions(p, keyText, d));
        if (badChoices) why.push('choices');
      }
      if (!Object.keys(set).length) continue;
      const bad = verify(p, set);
      if (bad) { failed.push({ p, error: bad }); continue; }
      updates.push({ p, set, why });
      continue;
    }

    // ── Tier 2: only the key is known. Touch nothing but give-away choices. ──
    if (!givesItselfAway(p)) continue;
    const keyText = String(value == null ? '' : value).trim();
    const k = keyIndex(p);
    if (!F.parseValue(keyText) || optionTexts(p)[k] !== keyText) {
      failed.push({ p, error: `key ${JSON.stringify(value)} is not a plain fraction matching its option` });
      continue;
    }
    const signed = SIGNED_SKILLS.has(p.skillId) || /\bslope\b/i.test(prompt);
    const key = F.parseValue(keyText);
    const proper = !signed && Math.abs(key.n) < key.d && PART_OF_WHOLE.test(`${p.skillId} ${prompt}`);
    const d = F.keyDistractors(keyText, { signed, proper });
    if (!d) { failed.push({ p, error: 'fewer than 3 distinct distractors' }); continue; }
    const set = buildOptions(p, keyText, d);
    const bad = verify(p, set);
    if (bad) { failed.push({ p, error: bad }); continue; }
    updates.push({ p, set, why: ['choices'] });
  }
  return { updates, retire, failed };
}

function report(plan, samples) {
  const count = (list, key) => list.reduce((m, x) => { const k = key(x); m[k] = (m[k] || 0) + 1; return m; }, {});
  console.log(`Update ${plan.updates.length}   retire ${plan.retire.length}   cannot repair ${plan.failed.length}`);
  console.log('  changes:', count(plan.updates.flatMap(u => u.why), w => w));
  console.log('  retired:', count(plan.retire, r => r.tag));
  console.log('  updates by skill:', count(plan.updates, u => u.p.skillId));
  console.log('  retired by skill:', count(plan.retire, r => r.p.skillId));
  const bySkill = {};
  for (const u of plan.updates) (bySkill[u.p.skillId] = bySkill[u.p.skillId] || []).push(u);
  for (const s of Object.keys(bySkill).sort()) {
    if (samples <= 0) break;
    console.log(`\n=== ${s} ===`);
    for (const u of bySkill[s].slice(0, samples)) {
      const mark = (u.set.options || []).map(o => `${o.label === u.set.correctOption ? '*' : ''}${o.text}`).join(' ; ');
      console.log(`  ${String(u.p.prompt).slice(0, 70)}${u.set.prompt ? `   →   ${u.set.prompt}` : ''}`);
      console.log(`     key ${u.p.answer.value}${u.set['answer.value'] ? ` → ${u.set['answer.value']}` : ''}   was: ${optionTexts(u.p).join(' ; ')}${mark ? `   now: ${mark}` : ''}   [${u.why.join(', ')}]`);
    }
  }
  if (plan.failed.length) {
    console.log('\nCannot repair (left untouched):');
    for (const f of plan.failed.slice(0, 40)) console.log(`  ${f.p.skillId} | ${String(f.p.prompt).slice(0, 70)} | ${f.error}`);
    if (plan.failed.length > 40) console.log(`  … and ${plan.failed.length - 40} more`);
  }
}

async function main() {
  const arg = name => (process.argv.find(a => a.startsWith(`--${name}=`)) || '').split('=')[1];
  const WRITE = process.argv.includes('--write');
  const samples = arg('samples') === undefined ? 6 : Number(arg('samples'));

  if (arg('from')) {
    if (WRITE) throw new Error('--from is a dry run only');
    report(planRepair(require(require('path').resolve(arg('from')))), samples);
    return;
  }

  require('dotenv').config();
  const mongoose = require('mongoose');
  await mongoose.connect(process.env.MONGO_URI);
  try {
    const coll = mongoose.connection.db.collection('problems');
    const docs = await coll.find({ isActive: true }).toArray();
    const plan = planRepair(docs);
    console.log(`${WRITE ? 'WRITE' : 'DRY RUN'}: ${docs.length} active items\n`);
    report(plan, samples);
    if (!WRITE) { console.log('\nDry run — nothing written. Re-run with --write to apply.'); return; }

    const touched = [...plan.updates.map(u => u.p), ...plan.retire.map(r => r.p)];
    if (!touched.length) { console.log('\nNothing to do.'); return; }
    // Originals first. An _id already in the backup is an earlier run's
    // original — the true "before" — so it is kept, not overwritten.
    const backup = mongoose.connection.db.collection(BACKUP);
    const have = new Set((await backup.find({ _id: { $in: touched.map(p => p._id) } }, { projection: { _id: 1 } }).toArray()).map(d => String(d._id)));
    const fresh = touched.filter(p => !have.has(String(p._id)));
    if (fresh.length) await backup.insertMany(fresh);
    console.log(`\nBacked up ${fresh.length} originals to ${BACKUP} (${have.size} already there)`);

    const now = new Date();
    const res = await coll.bulkWrite([
      ...plan.updates.map(u => ({ updateOne: { filter: { _id: u.p._id, isActive: true }, update: { $set: { ...u.set, updatedAt: now } } } })),
      ...plan.retire.map(r => ({ updateOne: { filter: { _id: r.p._id, isActive: true }, update: { $set: { isActive: false, needsRegeneration: r.tag, updatedAt: now } } } })),
    ]);
    console.log(`Wrote: matched ${res.matchedCount}, modified ${res.modifiedCount}`);

    const again = planRepair(await coll.find({ isActive: true }).toArray());
    console.log(`Re-check: ${again.updates.length} updates and ${again.retire.length} retirements still planned (expect 0)`);
    if (again.updates.length || again.retire.length) process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

module.exports = { planRepair, givesItselfAway, wholeKeyAlone, staleLetter, BACKUP, TAG_WHOLE, TAG_DUP };

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
