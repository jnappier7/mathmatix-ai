/**
 * PACK TOPIC RESOLVER — turn what a teacher TYPES ("functions", "Function
 * Parent", "linear-equations") into catalog skills that can actually fill a
 * practice pack.
 *
 * Owner-hit (2026-11-30): the Class Practice Packs box is labelled "Skill /
 * Topic" and suggests typing "fractions", but the text went to the server as
 * an exact `skillId`. Nothing in the catalog is called "functions", so the
 * skill-targeted select matched zero problems and the pack silently fell back
 * to whatever the grade band held — a "functions — On Level" sheet of
 * fraction arithmetic and a "Function Parent — Approaching" sheet of fact
 * families, each headed by the topic it did not contain.
 *
 * The rule this module exists to keep: a class pack is built ONLY from skills
 * the teacher confirmed. Text is matched here, shown back, and chosen — never
 * guessed at generation time.
 */

const { skillLookupCandidates } = require('./skillCanonicalizer');
const { atLevelIdsFor } = require('./courseCheckSources');

const MAX_QUERY_LENGTH = 80;
const STOP_WORDS = new Set(['a', 'an', 'and', 'the', 'of', 'for', 'to', 'in', 'on', 'with', 'by']);

// Field weights: a hit in the skill's NAME is what the teacher meant; a hit
// buried in the description is a long shot.
const W = { nameWord: 10, namePrefix: 6, idWord: 5, category: 4, description: 1 };

/**
 * Lower-case, fold a plural onto its singular ("functions" → "function") and
 * a gerund onto its verb ("adding" → "add", "factoring" → "factor").
 */
function stem(word) {
  let w = String(word).toLowerCase();
  if (w.endsWith('ing')) {
    const root = w.slice(0, -3);
    // "string" and "ring" are not gerunds: a root needs a vowel and 3 letters.
    if (root.length >= 3 && /[aeiouy]/.test(root)) {
      // plotting → plot, but adding → add and spelling → spell
      if (root.length >= 4 && /([b-df-hj-km-np-rtv-z])\1$/.test(root)) return root.slice(0, -1);
      return root;
    }
  }
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && /(ch|sh|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

function words(text) {
  return String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem);
}

function queryTokens(query) {
  const all = words(String(query || '').slice(0, MAX_QUERY_LENGTH));
  const meaningful = all.filter(t => !STOP_WORDS.has(t));
  return meaningful.length ? meaningful : all;
}

function tokenScore(token, f) {
  if (f.name.includes(token)) return W.nameWord;
  if (token.length >= 3 && f.name.some(w => w.startsWith(token))) return W.namePrefix;
  if (f.id.includes(token)) return W.idWord;
  if (f.category.includes(token)) return W.category;
  if (f.description.includes(token)) return W.description;
  return 0;
}

/**
 * Rank catalog skills against a typed topic. Pure — no DB.
 *
 * Every word of the topic must land somewhere on a skill for it to count
 * ("Function Parent" must not return every skill with "function" in it). Only
 * when NO skill carries every word do partial matches come back, ranked by how
 * many words they carry.
 *
 * @param {string} query
 * @param {Array<{skillId, displayName, studentLabel?, description?, category?}>} skills
 * @returns {Array<{skill, score}>} best first
 */
function rankSkills(query, skills) {
  const tokens = queryTokens(query);
  if (tokens.length === 0) return [];
  const exactId = String(query || '').trim().toLowerCase();

  const scored = [];
  for (const skill of skills || []) {
    if (!skill || !skill.skillId) continue;
    const f = {
      name: [...words(skill.displayName), ...words(skill.studentLabel)],
      id: words(skill.skillId),
      category: words(skill.category),
      description: words(skill.description),
    };
    let score = 0;
    let matched = 0;
    for (const t of tokens) {
      const s = tokenScore(t, f);
      if (s > 0) matched++;
      score += s;
    }
    if (matched === 0) continue;

    // The whole phrase, in order, in the name ("parent function" in "Parent
    // Functions") beats the same words scattered across fields.
    const nameText = ` ${words(skill.displayName).join(' ')} `;
    if (tokens.length > 1 && nameText.includes(` ${tokens.join(' ')} `)) score += 8;
    // A name that is nothing BUT the topic is the best possible answer.
    if (words(skill.displayName).join(' ') === tokens.join(' ')) score += 12;
    if (String(skill.skillId).toLowerCase() === exactId) score += 100;

    scored.push({ skill, score, matched });
  }

  const full = scored.filter(s => s.matched === tokens.length);
  const pool = full.length ? full : scored;
  return pool
    // Ties go to the plainer name: "Slope" before "Inference for regression slope".
    .sort((a, b) => (b.matched - a.matched) || (b.score - a.score)
      || (words(a.skill.displayName).length - words(b.skill.displayName).length)
      || String(a.skill.displayName).localeCompare(String(b.skill.displayName)))
    .map(({ skill, score }) => ({ skill, score }));
}

/** Every id the problem bank might file this skill's items under. */
function bankIdsFor(skillId) {
  return [...new Set([...skillLookupCandidates(skillId), ...atLevelIdsFor(skillId)])];
}

/**
 * Resolve a typed topic to the skills that can fill a pack: ranked matches
 * that have at least one active problem in the bank. A skill with no items is
 * dropped rather than offered — picking it could only produce an empty sheet.
 *
 * @returns {Promise<Array<{skillId, displayName, gradeBand, grade, problemCount}>>}
 */
async function resolveTopic(query, { Skill, Problem, limit = 12 } = {}) {
  if (queryTokens(query).length === 0) return [];

  const skills = await Skill.find({ isActive: true })
    .select('skillId displayName studentLabel description category gradeBand grade')
    .lean();

  // Count items for a generous slice of the ranking, in one query.
  const ranked = rankSkills(query, skills).slice(0, limit * 4);
  if (ranked.length === 0) return [];

  const idsBySkill = new Map(ranked.map(r => [r.skill.skillId, bankIdsFor(r.skill.skillId)]));
  const allIds = [...new Set([...idsBySkill.values()].flat())];
  const rows = await Problem.aggregate([
    { $match: { skillId: { $in: allIds }, isActive: true } },
    { $group: { _id: '$skillId', n: { $sum: 1 } } },
  ]);
  const countById = new Map(rows.map(r => [r._id, r.n]));

  const out = [];
  for (const { skill } of ranked) {
    const problemCount = idsBySkill.get(skill.skillId).reduce((n, id) => n + (countById.get(id) || 0), 0);
    if (problemCount === 0) continue;
    out.push({
      skillId: skill.skillId,
      displayName: skill.displayName,
      gradeBand: skill.gradeBand || null,
      grade: skill.grade || null,
      problemCount,
    });
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = { rankSkills, resolveTopic, queryTokens, stem, MAX_QUERY_LENGTH };
