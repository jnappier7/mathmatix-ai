// models/enrollmentCode.js
// Enrollment codes for teacher-managed class rosters
// Students can use these codes to self-enroll or be bulk-imported

const mongoose = require('mongoose');
const Schema = mongoose.Schema;
const crypto = require('crypto');

const enrollmentCodeSchema = new Schema({
  // The code itself (e.g., "MATH-7A-2024" or auto-generated)
  code: {
    type: String,
    required: true,
    unique: true,
    uppercase: true,
    trim: true,
    index: true
  },

  // Teacher who owns this enrollment code
  teacherId: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true
  },

  // Optional class/section name for organization
  className: {
    type: String,
    trim: true,
    default: 'My Class'
  },

  // Optional description
  description: {
    type: String,
    trim: true
  },

  // Grade level for the class (helps with defaults)
  gradeLevel: {
    type: String,
    trim: true
  },

  // School year this class belongs to ("2026-27", utils/schoolYear.js).
  // Older classes predate the field; classSchoolYear() derives it from createdAt.
  schoolYear: {
    type: String,
    trim: true,
    match: /^\d{4}-\d{2}$/,
    index: true
  },

  // Per-class AI settings: ONLY the keys this class overrides (same shape as
  // user.classAISettings). Everything absent falls through to the teacher's
  // defaults — utils/effectiveAISettings.js is the one merge.
  aiSettings: {
    type: Schema.Types.Mixed,
    default: undefined
  },

  // Period / section label within the year ("P3", "Block A")
  period: {
    type: String,
    trim: true,
    maxlength: 20
  },

  // How the class looks on the teacher's cards, the admin list and the student's My Class
  // panel: an accent color and/or a small picture. The picture is a 512px WebP we encoded
  // ourselves (routes/classImage.js); its bytes are select:false so no list query drags them.
  color: {
    type: String,
    trim: true,
    lowercase: true,
    match: /^#[0-9a-f]{6}$/
  },
  image: {
    data: { type: Buffer, select: false },
    contentType: { type: String },
    updatedAt: { type: Date }
  },

  // Math course for the class (helps with defaults)
  mathCourse: {
    type: String,
    trim: true
  },

  // Subscription tier auto-assigned to students who enroll with this code
  // 'free' = default, 'unlimited' = full access (e.g. teacher's own class)
  defaultSubscriptionTier: {
    type: String,
    enum: ['free', 'unlimited'],
    default: 'free'
  },

  // Code status. isActive=false closes the join code AND takes the class off every live
  // surface (the teacher's Today strip and class chips, the live-drill host's class picker, the
  // student's My Class panel — all filter isActive: { $ne: false }).
  isActive: {
    type: Boolean,
    default: true
  },

  // When the teacher (or an admin) ARCHIVED the class: isActive false + a date. Archiving is the
  // only way to retire a class that has students — their enrollment here is their history, so a
  // class with students is never deleted, only archived (routes/teacher.js PATCH/DELETE /classes).
  // Null while live; cleared again on restore. An inactive code with no archivedAt is one an admin
  // paused.
  archivedAt: {
    type: Date,
    default: null
  },

  // Expiration date (optional - null means no expiration)
  expiresAt: {
    type: Date,
    default: null
  },

  // Maximum number of students who can use this code (null = unlimited)
  maxUses: {
    type: Number,
    default: null,
    min: 1
  },

  // Track how many times the code has been used
  useCount: {
    type: Number,
    default: 0,
    min: 0
  },

  // Students who have enrolled using this code
  enrolledStudents: [{
    studentId: { type: Schema.Types.ObjectId, ref: 'User' },
    enrolledAt: { type: Date, default: Date.now },
    enrollmentMethod: { type: String, enum: ['self-signup', 'csv-import', 'admin-created', 'admin-added', 'teacher-added', 'rollover'], default: 'self-signup' }
  }],

  // Audit trail
  createdBy: {
    type: Schema.Types.ObjectId,
    ref: 'User'
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
});

// Pre-save hook to update timestamps
enrollmentCodeSchema.pre('save', function(next) {
  this.updatedAt = new Date();
  next();
});

// Static method to generate a unique code
enrollmentCodeSchema.statics.generateUniqueCode = async function(prefix = '') {
  let code;
  let exists = true;
  let attempts = 0;
  const maxAttempts = 10;

  while (exists && attempts < maxAttempts) {
    // Generate a random 6-character alphanumeric code
    const randomPart = crypto.randomBytes(3).toString('hex').toUpperCase();
    code = prefix ? `${prefix.toUpperCase()}-${randomPart}` : randomPart;

    // Check if it exists
    const existing = await this.findOne({ code });
    exists = !!existing;
    attempts++;
  }

  if (exists) {
    throw new Error('Failed to generate unique enrollment code');
  }

  return code;
};

// Instance method to check if code is valid for use
enrollmentCodeSchema.methods.isValidForUse = function() {
  // Check if active
  if (!this.isActive) {
    return { valid: false, reason: 'This enrollment code is no longer active.' };
  }

  // Check expiration
  if (this.expiresAt && new Date() > this.expiresAt) {
    return { valid: false, reason: 'This enrollment code has expired.' };
  }

  // Check max uses
  if (this.maxUses !== null && this.useCount >= this.maxUses) {
    return { valid: false, reason: 'This enrollment code has reached its maximum number of uses.' };
  }

  return { valid: true };
};

// Instance method to enroll a student
enrollmentCodeSchema.methods.enrollStudent = async function(studentId, method = 'self-signup') {
  // Check if student is already enrolled
  const alreadyEnrolled = this.enrolledStudents.some(
    e => e.studentId.toString() === studentId.toString()
  );

  if (alreadyEnrolled) {
    return { success: false, reason: 'Student is already enrolled with this code.' };
  }

  // Add student to enrolled list
  this.enrolledStudents.push({
    studentId,
    enrolledAt: new Date(),
    enrollmentMethod: method
  });

  // Increment use count
  this.useCount += 1;

  await this.save();

  return { success: true };
};

const EnrollmentCode = mongoose.models.EnrollmentCode || mongoose.model('EnrollmentCode', enrollmentCodeSchema);
module.exports = EnrollmentCode;
