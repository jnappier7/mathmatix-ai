// routes/contact.js — the contact form for people WITHOUT an account.
//
// Site audit, 2026-12-06: every "Contact Us", "Request a Teacher Account" and
// "Talk to us about a school license" link on the public site led to
// /contact-support.html, whose script redirected anyone signed out to the
// login page. A teacher — who cannot self-register — was told to request an
// account on a page they needed an account to see.
//
// Public, so: its own rate limit, a honeypot, strict lengths, and nothing is
// echoed back. The request is stored and the owner is emailed.
const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const ContactRequest = require('../models/contactRequest');
const { sendComposedNotification } = require('../utils/emailService');
const { isAuthenticated, isAdmin } = require('../middleware/auth');
const logger = require('../utils/logger');

const TOPICS = {
  'teacher-account': 'Teacher account request',
  'school-license': 'School license',
  question: 'Question',
  privacy: 'Data / privacy',
  other: 'Other',
};

const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many messages from this connection. Please email support@mathmatix.ai instead.' },
});

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);

/** Validate a submission. Returns { ok, error?, value? } — pure, for tests. */
function readSubmission(body) {
  const b = body || {};
  // Honeypot: a field no person sees. Filled = a bot; accept silently, store nothing.
  if (b.website) return { ok: true, bot: true };
  const name = clean(b.name, 120);
  const email = clean(b.email, 254).toLowerCase();
  const message = clean(b.message, 5000);
  const school = clean(b.school, 200);
  const topic = Object.prototype.hasOwnProperty.call(TOPICS, b.topic) ? b.topic : 'question';
  if (!name) return { ok: false, error: 'Please tell us your name.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Please enter a valid email address so we can reply.' };
  if (message.length < 10) return { ok: false, error: 'Please tell us a little more about what you need.' };
  if ((topic === 'teacher-account' || topic === 'school-license') && !school) {
    return { ok: false, error: 'Please tell us your school so we can verify it.' };
  }
  return { ok: true, value: { name, email, topic, school: school || undefined, message } };
}

router.post('/', contactLimiter, async (req, res) => {
  try {
    const sub = readSubmission(req.body);
    if (!sub.ok) return res.status(400).json({ success: false, message: sub.error });
    if (sub.bot) return res.status(201).json({ success: true });

    const doc = await ContactRequest.create(sub.value);

    const to = process.env.SUPPORT_ESCALATION_EMAIL || process.env.ADMIN_ALERT_EMAIL || process.env.SMTP_USER;
    if (to) {
      const v = sub.value;
      const subject = `Contact form — ${TOPICS[v.topic]}: ${v.name}`.replace(/[\r\n]+/g, ' ').slice(0, 180);
      const html = `<p><strong>${esc(TOPICS[v.topic])}</strong></p>
<p>From: ${esc(v.name)} &lt;${esc(v.email)}&gt;${v.school ? `<br>School: ${esc(v.school)}` : ''}</p>
<p style="white-space:pre-wrap">${esc(v.message)}</p>
<p style="color:#666;font-size:12px">Sent from the public contact form (no account). Reply to the address above. Ref ${esc(doc._id)}</p>`;
      const text = `${TOPICS[v.topic]}\nFrom: ${v.name} <${v.email}>${v.school ? `\nSchool: ${v.school}` : ''}\n\n${v.message}\n\nRef ${doc._id}`;
      sendComposedNotification(to, subject, html, text).catch((err) => {
        logger.warn('Contact form: notification email failed (the request is stored)', { error: err.message });
      });
    } else {
      logger.warn('Contact form: no SUPPORT_ESCALATION_EMAIL / ADMIN_ALERT_EMAIL set — request stored only', { id: String(doc._id) });
    }

    res.status(201).json({ success: true });
  } catch (err) {
    logger.error('Contact form failed', { error: err.message });
    res.status(500).json({ success: false, message: 'Something went wrong. Please email support@mathmatix.ai.' });
  }
});

// Admin: the stored requests, newest first (the email can be missed; this cannot).
router.get('/admin', isAuthenticated, isAdmin, async (req, res) => {
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const requests = await ContactRequest.find({}).sort({ createdAt: -1 }).limit(limit).lean();
  res.json({ success: true, requests });
});

module.exports = router;
module.exports.readSubmission = readSubmission;
module.exports.TOPICS = TOPICS;
