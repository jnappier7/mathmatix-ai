const mongoose = require('mongoose');

/**
 * A message from someone who has no account yet — a teacher asking for one, a
 * school asking about a licence, a parent with a question before signing up.
 * Support tickets (models/supportTicket.js) need a userId; these people have none.
 */
const contactRequestSchema = new mongoose.Schema({
  name:    { type: String, required: true, trim: true, maxlength: 120 },
  email:   { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
  topic:   { type: String, enum: ['teacher-account', 'school-license', 'question', 'privacy', 'other'], default: 'question' },
  school:  { type: String, trim: true, maxlength: 200 },
  message: { type: String, required: true, trim: true, maxlength: 5000 },
  status:  { type: String, enum: ['new', 'answered', 'closed'], default: 'new' },
  createdAt: { type: Date, default: Date.now, index: true },
});

module.exports = mongoose.model('ContactRequest', contactRequestSchema);
