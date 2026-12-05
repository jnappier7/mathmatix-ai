// utils/summaryText.js
//
// Post-checks for LLM-written session summaries, which parents read.
//
// The summary model is handed the tutoring transcript, and transcripts are
// written by the tutor in the first person — so summaries came back as "the
// student and I worked on…" and "we focused on…", a parent reading the tutor's
// diary. They also said "the student" where the child's name belongs, and an
// unset field interpolated upstream reached a parent as "a warm-up exercise on
// undefined concepts".
//
// Two entry points:
//   repairSummary   — light, always-safe rewrites. Used at DISPLAY time on
//                     stored summaries, which will never be regenerated.
//   sanitizeSummary — repair, then REJECT anything still in the tutor's voice
//                     in favour of a deterministic fallback. Used when a new
//                     summary is generated, where a fallback is available.

// "Session completed - 0 minutes of active learning" and its siblings are what
// the generators write when the summary call failed: no content, just a
// placeholder.
const PLACEHOLDER_RE = /^\s*session completed\b/i;

// What a session with no student message is summarized as (factualSummary
// below). It carries no content either, so parent lists treat it the same way.
const NO_WORK_RE = /\bopened a session but did not send a message\b/i;

function isPlaceholderSummary(text) {
    if (typeof text !== 'string') return true;
    const t = text.trim();
    return t === '' || PLACEHOLDER_RE.test(t) || NO_WORK_RE.test(t);
}

// Activity verbs that follow "we" in a tutor's recap. Only these are repaired;
// a "we" before anything else is left for sanitizeSummary to reject.
const WE_VERBS = 'worked|focused|practiced|practised|reviewed|covered|explored|discussed|went|started|began|spent|talked|looked|solved|tackled|moved|continued|did|finished|wrapped|revisited|checked|built';

function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Light, conservative repairs. Never makes a summary worse; does not try to
 * catch every first-person phrasing.
 *
 * @param {string} text
 * @param {string} [name] the child's first name ('' → "Your child")
 */
function repairSummary(text, name) {
    if (typeof text !== 'string') return '';
    const who = (name && String(name).trim()) || 'your child';
    const Who = who.charAt(0).toUpperCase() + who.slice(1);
    let out = text;

    // Literal undefined/null from an upstream template ("on undefined concepts").
    out = out.replace(/\b(?:undefined|null|NaN)\b/g, '');

    // Placeholders the anonymizer should have restored.
    out = out.replace(/\[Student\]/gi, who);

    // Tutor first person, the shapes we can rewrite without guessing.
    const subject = `(the student|${escapeRegExp(who)})`;
    out = out.replace(new RegExp(`\\b${subject} and I\\b`, 'gi'), (_, s) => `${s} and the tutor`);
    out = out.replace(/\bwith me\b/gi, 'with the tutor');
    out = out.replace(/\b(?:our|my) (session|lesson|conversation|time together|work together|tutoring session)\b/gi, 'the $1');
    out = out.replace(new RegExp(`(^|[.!?]\\s+)We (${WE_VERBS})\\b`, 'g'), (_, lead, verb) => `${lead}${Who} ${verb}`);
    out = out.replace(new RegExp(`\\bwe (${WE_VERBS})\\b`, 'g'), (_, verb) => `${who} ${verb}`);
    // Any other mid-sentence "we" in a stored summary means the child and the
    // tutor together ("…, and we engaged in a warm-up") — "they" reads right.
    out = out.replace(/(?<![.!?]\s|^)\bwe\b/g, 'they').replace(/\bwe've\b/g, "they've");

    // "the student" → the child's name. Not "the students" (\b stops it) and
    // not when it is already the name.
    out = out.replace(/(^|[.!?]\s+)The student\b/g, (_, lead) => `${lead}${Who}`);
    out = out.replace(/\bThe student\b/g, Who);
    out = out.replace(/\bthe student\b/g, who);

    // Tidy the holes the deletions left.
    return out
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([.,;:!?])/g, '$1')
        .replace(/\(\s*\)/g, '')
        .trim();
}

// Still in the tutor's voice after repair? "I" alone is ambiguous with Roman
// numerals ("Algebra I"), so those are exempted.
const FIRST_PERSON_RE = /\b(?:I'm|I've|I'd|I'll|me|my|mine|we|we're|we've|we'll|us|our|ours)\b/i;
const BARE_I_RE = /(?<!\b(?:Algebra|Geometry|Calculus|Math|Part|Unit|Level|Phase|Module|Chapter|Grade|Type|Stage|Book|Course)\s)\bI\b(?![IV])/;

function hasFirstPerson(text) {
    return FIRST_PERSON_RE.test(text) || BARE_I_RE.test(text);
}

/**
 * Repair, then reject what repair could not fix.
 *
 * @param {string} text the model's summary
 * @param {object} opts
 * @param {string} [opts.name] the child's first name
 * @param {string} opts.fallback deterministic summary to use on rejection
 * @returns {string}
 */
function sanitizeSummary(text, { name, fallback } = {}) {
    const repaired = repairSummary(text, name);
    if (!repaired || repaired.length < 12 || hasFirstPerson(repaired)) {
        return fallback || repaired;
    }
    return repaired;
}

/**
 * "answered 1 of 1 correctly (too few to judge accuracy)" vs "8 of 10 correct
 * (80%)". A percentage over a handful of problems is noise a parent reads as a
 * verdict — "scoring 100%" for one problem.
 */
const MIN_PROBLEMS_FOR_ACCURACY = 5;
function describeAccuracy(correct, attempted) {
    const c = Number(correct) || 0;
    const a = Number(attempted) || 0;
    if (a <= 0) return '';
    if (a < MIN_PROBLEMS_FOR_ACCURACY) {
        return `answered ${c} of ${a} correctly (too few to judge accuracy)`;
    }
    return `answered ${c} of ${a} correctly (${Math.round((c / a) * 100)}%)`;
}

// ---------------------------------------------------------------------------
// GROUNDING: a summary may say only what the session's record supports.
//
// Owner's admin screen, 2026-12-02: an account one minute old, 0 tutoring
// minutes, 0 XP, and a stored summary saying the student "engaged in a variety
// of mathematical concepts" and "demonstrated a solid grasp of some concepts".
// The prompt asked for 2-3 sentences on what was "mastered or struggled with"
// whatever the transcript held, so an empty session got an invented one — and
// parents and teachers read these as a report on the child.
//
// The model is now asked for less, but a prompt is a request, not a guarantee.
// These checks are the guarantee: each looks for a KIND of claim and for the
// record that would back it, and a summary with an unbacked claim is replaced
// by factualSummary(), which is built from counts alone. They are one-sided on
// purpose — a true sentence is sometimes rejected (the fallback is duller, not
// wrong); an unbacked verdict, count or number is never let through.
//
// What they cannot do: tell "worked on fractions" from "worked on ratios". A
// topic stated in words is not checkable here; the prompt and the transcript
// are what keep that right.
// ---------------------------------------------------------------------------

// "Did well": needs at least one answer the pipeline graded correct.
const PRAISE_RE = new RegExp([
    '(?:solid|strong|good|firm|clear|excellent|great|deep|thorough|sound|impressive)\\s+(?:grasp|understanding|command|foundation|performance|progress|skills?)',
    '(?:demonstrat|show|display|exhibit)\\w*\\s+(?:an?\\s+|the\\s+)?(?:\\w+\\s+)?(?:understanding|grasp|ability|command|proficiency|mastery)',
    'grasp(?:ed|s|ing)?\\s+(?:of\\s+)?(?:the\\s+|some\\s+|these\\s+|key\\s+)*(?:concepts?|material|ideas?)',
    'master(?:ed|y|ing|s)',
    'excel(?:led|s|ling)?',
    'proficien\\w+',
    '(?:did|does|doing|performed|performing)\\s+(?:very\\s+|quite\\s+|really\\s+)?well',
    'confiden(?:t|ce|tly)',
].map(p => `\\b${p}\\b`).join('|'), 'i');

// "Had trouble": needs a graded wrong answer or a detected struggle.
const TROUBLE_RE = new RegExp([
    'struggl\\w+',
    'difficult\\w*',
    '(?:had|having|has)\\s+trouble',
    '(?:need|require)(?:s|ed|ing)?\\s+(?:more|further|additional|extra|some)\\b',
    'further\\s+(?:clarification|practice|review|support|work)',
    'room\\s+for\\s+improvement',
    'confus\\w+',
    'mistakes?',
    'errors?',
    'incorrect\\w*',
    'wrong',
].map(p => `\\b${p}\\b`).join('|'), 'i');

// Filler that names nothing: "a variety of mathematical concepts",
// "foundational principles", "problem-solving strategies".
const VAGUE_RE = new RegExp([
    '(?:a\\s+variety\\s+of|a\\s+range\\s+of|a\\s+number\\s+of|various|several|different|multiple|many|some)\\s+(?:(?:math|mathematical|mathematics|foundational|fundamental|key|basic|core|important)\\s+)*(?:concepts?|topics?|principles?|ideas?|areas?|skills?|strategies)',
    '(?:foundational|fundamental|core|key|basic)\\s+(?:math(?:ematical)?\\s+)?(?:principles?|concepts?|ideas?)',
    '(?:mathematical|math)\\s+concepts',
    'problem[- ]solving\\s+strategies',
].map(p => `\\b${p}\\b`).join('|'), 'i');

function digitRuns(text) {
    return String(text == null ? '' : text).match(/\d+/g) || [];
}

/**
 * The claims in a summary that the session's record does not back.
 *
 * @param {string} text the summary
 * @param {object} evidence
 * @param {string} evidence.transcript what the summarizer was shown
 * @param {number} [evidence.attempted] problems the pipeline graded
 * @param {number} [evidence.correct]   …of which correct
 * @param {number} [evidence.minutes]   active minutes
 * @param {boolean} [evidence.struggled] a struggle was detected in the session
 * @param {string} [evidence.topic]     the session's topic, when one is known
 * @returns {string[]} reasons; empty when every checked claim is backed
 */
function unsupportedClaims(text, evidence = {}) {
    const t = String(text == null ? '' : text);
    const attempted = Number(evidence.attempted) || 0;
    const correct = Number(evidence.correct) || 0;
    const minutes = Number(evidence.minutes) || 0;
    const reasons = [];

    if (correct === 0 && PRAISE_RE.test(t)) reasons.push('praise_without_a_correct_answer');
    if (!evidence.struggled && attempted - correct <= 0 && TROUBLE_RE.test(t)) reasons.push('trouble_without_a_wrong_answer');

    // Every number written must be one the summarizer was shown: in the
    // transcript, the topic, or the session's own counts.
    const known = new Set([
        ...digitRuns(evidence.transcript),
        ...digitRuns(evidence.topic),
        String(minutes),
    ]);
    if (attempted > 0) {
        known.add(String(attempted));
        known.add(String(correct));
        known.add(String(attempted - correct));
        known.add(String(Math.round((correct / attempted) * 100)));
    }
    if (digitRuns(t).some(n => !known.has(n))) reasons.push('number_not_in_the_session');

    // Filler is rejected only when the summary names nothing else: a real
    // one may say "several topics" on its way to naming them.
    const topic = String(evidence.topic || '').toLowerCase();
    const anchored = /\d/.test(t) || (topic && topic !== 'mathematics' && t.toLowerCase().includes(topic));
    if (!anchored && VAGUE_RE.test(t)) reasons.push('names_nothing_specific');

    return reasons;
}

/**
 * The summary that needs no model: counts and the topic, nothing judged.
 *
 * @param {object} facts
 * @param {string} [facts.name] first name ('' → "The student")
 * @param {string} [facts.topic] 'mathematics' means none was detected
 * @param {number} [facts.minutes]
 * @param {number} [facts.attempted]
 * @param {number} [facts.correct]
 * @param {number} [facts.studentTurns] messages the student sent
 */
function factualSummary({ name, topic, minutes, attempted, correct, studentTurns } = {}) {
    const who = (name && String(name).trim()) || 'The student';
    const turns = Number(studentTurns) || 0;
    const tried = Number(attempted) || 0;
    const mins = Number(minutes) > 0 ? Math.round(Number(minutes)) : 0;
    if (turns === 0 && tried === 0) return `${who} opened a session but did not send a message.`;

    const named = topic && topic !== 'mathematics';
    const what = named ? `worked on ${topic}`
        : tried > 0 ? 'worked on math problems'
            : `sent the tutor ${turns} message${turns === 1 ? '' : 's'}`;
    const first = `${who} ${what}${mins > 0 ? ` for ${mins} minute${mins === 1 ? '' : 's'}` : ''}.`;
    return tried > 0 ? `${first} They ${describeAccuracy(correct, tried)}.` : first;
}

module.exports = {
    unsupportedClaims,
    factualSummary,
    isPlaceholderSummary,
    repairSummary,
    sanitizeSummary,
    hasFirstPerson,
    describeAccuracy,
    MIN_PROBLEMS_FOR_ACCURACY,
};
