/**
 * M∆THM∆TIΧ AI - Admin API Routes
 *
 * This file contains all API endpoints for administrative functions.
 * All routes are protected by the `isAdmin` middleware.
 *
 * @version 2.0
 * @author Senior Developer
 */
const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const User = require('../models/user');
const Conversation = require('../models/conversation');
const EnrollmentCode = require('../models/enrollmentCode');
const { applyClassDetails, classLook, reassignClassTeacher } = require('../utils/classDetails');
const { isAdmin } = require('../middleware/auth');
const { canonicalSkillId } = require('../utils/skillCanonicalizer');
const { decodeMasteryKey, getSkillMasteryEntry, setSkillMasteryEntry } = require('../utils/masteryGuard');
const { logRecordAccess } = require('../middleware/ferpaAccessLog');
const { checkConsent } = require('../utils/consentManager');
const { requireActiveConsent } = require('../middleware/consentGate');
const ScreenerSession = require('../models/screenerSession');
const Waitlist = require('../models/waitlist');
const SchoolLicense = require('../models/schoolLicense');
const { buildImpactReport } = require('../utils/impactReport');
const { buildSchoolSignals } = require('../utils/schoolSignal');
const { engagedDormantFilter, summarizeDormancy } = require('../utils/dormancy');
const { emailDomainFilter } = require('../utils/foundingSchool');
const adminImportRoutes = require('./adminImport'); // CSV import for item bank
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const multer = require('multer');
const { sendWelcomeEmail } = require('../utils/emailService');
const csv = require('csv-parser');
const { Readable } = require('stream');

const { anyRole, withRole, withoutRoles, rolesOf, userHasRole, ROLE_NAMES } = require('../utils/roleQuery');
const {
  USER_PAGE_SIZE_DEFAULT,
  USER_PAGE_SIZE_MAX,
  USER_LOOKUP_LIMIT_MAX,
  buildUserDirectoryFilter,
  resolveSort,
  resolvePaging,
  clearStaleWeeklyMinutes,
} = require('../utils/adminUserQuery');
const { getEffectiveWeeklyMinutes } = require('../utils/studentActivity');
// Configure multer for CSV uploads (in-memory)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'text/csv' || file.originalname.endsWith('.csv')) {
      cb(null, true);
    } else {
      cb(new Error('Only CSV files are allowed'), false);
    }
  }
});

// --- Constants for Database Projections ---
// Using constants improves readability and makes queries easier to manage.
const USER_LIST_FIELDS = 'firstName lastName email username role roles gradeLevel teacherId mathCourse tonePreference learningStyle interests totalActiveTutoringMinutes weeklyActiveTutoringMinutes lastLogin createdAt xp level';
const TEACHER_LIST_FIELDS = 'firstName lastName _id';
// Just enough to render a picker row. The full USER_LIST_FIELDS projection
// carries interests[], learningStyle, xp and friends that no <select> reads.
const USER_LOOKUP_FIELDS = 'firstName lastName email username role roles';

/**
 * Per-role headcount for the whole directory, plus the grand total.
 *
 * Counted with one countDocuments per role rather than an aggregation over
 * `roles[]`, because a multi-role account belongs in every bucket it holds and
 * `anyRole()` already encodes the roles-vs-role fallback. The buckets therefore
 * sum to more than `total`, which is correct: an admin who is also a parent is
 * one user and two rows of headcount.
 */
async function countUsersByRole() {
  const [total, ...perRole] = await Promise.all([
    User.countDocuments({}),
    ...ROLE_NAMES.map((role) => User.countDocuments(anyRole(role))),
  ]);
  const counts = { total };
  ROLE_NAMES.forEach((role, i) => { counts[role] = perRole[i]; });
  return counts;
}

// -----------------------------------------------------------------------------
// --- Item Bank Import Routes (CSV Upload) ---
// -----------------------------------------------------------------------------
// Mount adminImportRoutes here so they inherit the isAdmin middleware
router.use('/', adminImportRoutes);

// -----------------------------------------------------------------------------
// --- User & Teacher Data Routes ---
// -----------------------------------------------------------------------------

/**
 * @route   GET /api/admin/users
 * @desc    One page of the user directory, with search/role/sort applied in the
 *          database. Also returns whole-directory role counts so the stat cards
 *          describe the directory rather than the page you happen to be on.
 * @query   page, limit, search, role, sort
 * @access  Private (Admin)
 *
 * This used to be `User.find({})` with no bound: every user, every listed
 * field, rendered as one <tr> each, with search/sort/filter running in the
 * browser over the whole array. That is fine at a few hundred users and a
 * multi-megabyte response with a DOM to match at a few thousand. Paging,
 * searching and sorting all moved server-side; the client now holds one page.
 */
router.get('/users', isAdmin, async (req, res) => {
  try {
    const { page, limit, skip } = resolvePaging(req.query, {
      max: USER_PAGE_SIZE_MAX,
      fallback: USER_PAGE_SIZE_DEFAULT,
    });
    const sort = resolveSort(req.query.sort);
    const filter = buildUserDirectoryFilter({ search: req.query.search, role: req.query.role });

    // The page, the size of the filtered set, and the role counts for the whole
    // directory. The counts deliberately ignore `filter` — the stat cards are a
    // "what's in the system" readout, not a description of the current search.
    const [users, total, roleCounts] = await Promise.all([
      User.find(filter, USER_LIST_FIELDS + ' lastWeeklyReset')
        .sort(sort)
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
      countUsersByRole(),
    ]);

    clearStaleWeeklyMinutes(users);

    res.json({
      users,
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      counts: roleCounts,
    });
  } catch (err) {
    console.error('Error fetching users for admin:', err);
    res.status(500).json({ message: 'Server error fetching user data.' });
  }
});

/**
 * @route   GET /api/admin/users/lookup
 * @desc    Slim user records for populating pickers (link-parent, merge, class
 *          rostering). Same search/role semantics as /users, a lighter
 *          projection, and a hard cap — these feed <select>s, not tables.
 * @query   search, role, limit, id
 * @access  Private (Admin)
 *
 * Registered before the /users/:userId routes so "lookup" is never read as an id.
 */
router.get('/users/lookup', isAdmin, async (req, res) => {
  try {
    // Single-record fetch: the dashboard's ?user=<id> deep link needs the row
    // even when that user isn't on the page currently loaded.
    if (req.query.id) {
      if (!mongoose.Types.ObjectId.isValid(req.query.id)) {
        return res.status(400).json({ message: 'Invalid user id.' });
      }
      const one = await User.findById(req.query.id, USER_LIST_FIELDS + ' lastWeeklyReset').lean();
      if (!one) return res.status(404).json({ message: 'User not found.' });
      clearStaleWeeklyMinutes([one]);
      return res.json({ users: [one], total: 1, truncated: false });
    }

    const { limit } = resolvePaging(req.query, {
      max: USER_LOOKUP_LIMIT_MAX,
      fallback: USER_LOOKUP_LIMIT_MAX,
    });
    const filter = buildUserDirectoryFilter({ search: req.query.search, role: req.query.role });

    const [users, total] = await Promise.all([
      User.find(filter, USER_LOOKUP_FIELDS).sort({ lastName: 1, firstName: 1 }).limit(limit).lean(),
      User.countDocuments(filter),
    ]);

    // `truncated` lets the caller tell the admin their picker isn't showing
    // everything, instead of silently offering a partial list.
    res.json({ users, total, truncated: total > users.length });
  } catch (err) {
    console.error('Error fetching user lookup for admin:', err);
    res.status(500).json({ message: 'Server error fetching user data.' });
  }
});

/**
 * @route   GET /api/admin/students/:studentId/growth-history
 * @desc    Get a student's growth check history (admin can view any student)
 * @access  Private (Admin)
 */
router.get('/students/:studentId/growth-history', isAdmin, requireActiveConsent(), logRecordAccess('assessment_results', 'administrative_function'), async (req, res) => {
  try {
    const { studentId } = req.params;
    const student = await User.findById(studentId).lean();

    if (!student) {
      return res.status(404).json({ message: 'Student not found.' });
    }

    const growthHistory = student.learningProfile?.growthCheckHistory || [];
    const currentTheta = student.learningProfile?.currentTheta || 0;

    // Calculate growth trajectory
    let totalGrowth = 0;
    let checksCompleted = growthHistory.length;
    if (checksCompleted > 0) {
      const firstTheta = growthHistory[0].previousTheta || 0;
      const latestTheta = growthHistory[checksCompleted - 1].newTheta || currentTheta;
      totalGrowth = latestTheta - firstTheta;
    }

    res.json({
      student: {
        id: student._id,
        name: `${student.firstName} ${student.lastName}`,
        username: student.username,
        email: student.email,
        gradeLevel: student.gradeLevel,
        teacherId: student.teacherId
      },
      currentTheta,
      totalGrowth: Math.round(totalGrowth * 100) / 100,
      checksCompleted,
      history: growthHistory.map(check => ({
        sessionId: check.sessionId,
        date: check.date,
        previousTheta: check.previousTheta,
        newTheta: check.newTheta,
        thetaChange: check.thetaChange,
        growthStatus: check.growthStatus,
        accuracy: check.accuracy,
        questionsAnswered: check.questionsAnswered
      }))
    });

  } catch (err) {
    console.error('Error fetching growth history for admin:', err);
    res.status(500).json({ message: 'Server error fetching growth history.' });
  }
});

/**
 * @route   GET /api/admin/teachers
 * @desc    Get a list of all users with the 'teacher' role.
 * @access  Private (Admin)
 */
router.get('/teachers', isAdmin, async (req, res) => {
  try {
    const teachers = await User.find(anyRole('teacher'), TEACHER_LIST_FIELDS).lean();
    res.json(teachers);
  } catch (err) {
    console.error('Error fetching teachers for admin:', err);
    res.status(500).json({ message: 'Server error fetching teacher data.' });
  }
});

/**
 * @route   POST /api/admin/teachers
 * @desc    Create a new teacher account
 * @access  Private (Admin)
 */
router.post('/teachers', isAdmin, async (req, res) => {
  try {
    const { firstName, lastName, email, username, password, generatePassword } = req.body;

    // Validate required fields
    if (!firstName || !lastName || !email) {
      return res.status(400).json({ message: 'First name, last name, and email are required.' });
    }

    // Generate username if not provided
    const finalUsername = username || email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');

    // Check for existing username or email
    const existingUser = await User.findOne({
      $or: [
        { username: finalUsername.toLowerCase() },
        { email: email.toLowerCase() }
      ]
    });

    if (existingUser) {
      if (existingUser.email.toLowerCase() === email.toLowerCase()) {
        return res.status(409).json({ message: 'Email already registered.' });
      }
      if (existingUser.username === finalUsername.toLowerCase()) {
        return res.status(409).json({ message: 'Username already taken.' });
      }
    }

    // Generate or use provided password
    let finalPassword = password;
    if (generatePassword || !password) {
      // Generate a random secure password
      finalPassword = crypto.randomBytes(8).toString('hex') + 'A1!';
    }

    // Validate password strength
    const passwordRegex = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d).{8,}$/;
    if (!passwordRegex.test(finalPassword)) {
      return res.status(400).json({
        message: 'Password must be at least 8 characters with uppercase, lowercase, and a number.'
      });
    }

    // Create teacher account
    const newTeacher = new User({
      firstName,
      lastName,
      email: email.toLowerCase(),
      username: finalUsername.toLowerCase(),
      passwordHash: finalPassword, // Will be hashed by pre-save hook
      role: 'teacher',
      needsProfileCompletion: false // Teachers don't need onboarding flow
    });

    await newTeacher.save();

    console.log(`[ADMIN] Teacher account created: ${email} by admin ${req.user.email}`);

    res.status(201).json({
      success: true,
      message: 'Teacher account created successfully!',
      teacher: {
        _id: newTeacher._id,
        firstName: newTeacher.firstName,
        lastName: newTeacher.lastName,
        email: newTeacher.email,
        username: newTeacher.username
      },
      // Only return password if it was auto-generated (so admin can share it)
      ...(generatePassword || !password ? { temporaryPassword: finalPassword } : {})
    });

  } catch (err) {
    console.error('Error creating teacher account:', err);
    if (err.code === 11000) {
      return res.status(409).json({ message: 'Username or email already exists.' });
    }
    res.status(500).json({ message: 'Server error creating teacher account.' });
  }
});

/**
 * @route   POST /api/admin/create-user
 * @desc    Create a new user account with any role (student, teacher, parent, admin)
 * @access  Private (Admin)
 */
router.post('/create-user', isAdmin, async (req, res) => {
  try {
    const { firstName, lastName, email, role, roles, username, password, generatePassword, sendEmail } = req.body;

    // Accept roles array or single role (backward compatible)
    const userRoles = roles && roles.length > 0 ? roles : (role ? [role] : []);

    // Validate required fields
    if (!firstName || !lastName || !email || userRoles.length === 0) {
      return res.status(400).json({ message: 'First name, last name, email, and at least one role are required.' });
    }

    // Validate all roles
    const validRoles = ['student', 'teacher', 'parent', 'admin'];
    const invalidRoles = userRoles.filter(r => !validRoles.includes(r));
    if (invalidRoles.length > 0) {
      return res.status(400).json({ message: `Invalid role(s): ${invalidRoles.join(', ')}. Must be one of: ${validRoles.join(', ')}` });
    }

    // Primary role = first role in the array
    const primaryRole = userRoles[0];

    // Generate username if not provided
    const finalUsername = username || email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '');

    // Check for existing username or email
    const existingUser = await User.findOne({
      $or: [
        { username: finalUsername.toLowerCase() },
        { email: email.toLowerCase() }
      ]
    });

    if (existingUser) {
      if (existingUser.email.toLowerCase() === email.toLowerCase()) {
        return res.status(409).json({ message: 'Email already registered.' });
      }
      if (existingUser.username === finalUsername.toLowerCase()) {
        return res.status(409).json({ message: 'Username already taken.' });
      }
    }

    // Generate or use provided password
    let finalPassword = password;
    if (generatePassword || !password) {
      finalPassword = crypto.randomBytes(8).toString('hex') + 'A1!';
    }

    // Validate password strength
    const passwordRegex = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d).{8,}$/;
    if (!passwordRegex.test(finalPassword)) {
      return res.status(400).json({
        message: 'Password must be at least 8 characters with uppercase, lowercase, and a number.'
      });
    }

    // Create user account
    const newUser = new User({
      firstName,
      lastName,
      email: email.toLowerCase(),
      username: finalUsername.toLowerCase(),
      passwordHash: finalPassword, // Will be hashed by pre-save hook
      role: primaryRole,
      roles: userRoles,
      needsProfileCompletion: userRoles.includes('student') && userRoles.length === 1
    });

    await newUser.save();

    const roleLabel = userRoles.length > 1
      ? userRoles.map(r => r.charAt(0).toUpperCase() + r.slice(1)).join(' + ')
      : primaryRole.charAt(0).toUpperCase() + primaryRole.slice(1);

    console.log(`[ADMIN] ${roleLabel} account created: ${email} by admin ${req.user.email}`);

    const tempPw = (generatePassword || !password) ? finalPassword : null;

    // Send welcome email if requested (fire-and-forget, don't block response)
    let emailSent = false;
    if (sendEmail) {
      try {
        const emailResult = await sendWelcomeEmail({
          email: newUser.email,
          firstName: newUser.firstName,
          lastName: newUser.lastName,
          username: newUser.username,
          roles: newUser.roles,
          temporaryPassword: tempPw
        });
        emailSent = emailResult.success;
        if (!emailSent) {
          console.warn(`[ADMIN] Welcome email failed for ${email}: ${emailResult.error}`);
        }
      } catch (emailErr) {
        console.error(`[ADMIN] Welcome email error for ${email}:`, emailErr);
      }
    }

    res.status(201).json({
      success: true,
      message: `${roleLabel} account created successfully!` + (sendEmail ? (emailSent ? ' Welcome email sent.' : ' (Welcome email failed to send)') : ''),
      user: {
        _id: newUser._id,
        firstName: newUser.firstName,
        lastName: newUser.lastName,
        email: newUser.email,
        username: newUser.username,
        role: newUser.role,
        roles: newUser.roles
      },
      temporaryPassword: tempPw,
      emailSent
    });

  } catch (err) {
    console.error('Error creating user account:', err);
    if (err.code === 11000) {
      return res.status(409).json({ message: 'Username or email already exists.' });
    }
    res.status(500).json({ message: 'Server error creating user account.' });
  }
});

/**
 * @route   POST /api/admin/users/:userId/send-credentials
 * @desc    Reset a user's password and send them a welcome email with new credentials
 * @access  Private (Admin)
 */
router.post('/users/:userId/send-credentials', isAdmin, async (req, res) => {
  try {
    const { userId } = req.params;
    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({ message: 'User not found.' });
    }

    // Generate a new temporary password
    const tempPassword = crypto.randomBytes(8).toString('hex') + 'A1!';
    user.passwordHash = tempPassword; // Will be hashed by pre-save hook
    await user.save();

    // Send welcome email with new credentials
    const emailResult = await sendWelcomeEmail({
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      username: user.username,
      roles: user.roles && user.roles.length > 0 ? user.roles : [user.role],
      temporaryPassword: tempPassword
    });

    if (emailResult.success) {
      console.log(`[ADMIN] Credentials email sent to ${user.email} by admin ${req.user.email}`);
      res.json({
        success: true,
        message: `Credentials email sent to ${user.email}. A new temporary password has been set.`
      });
    } else {
      console.warn(`[ADMIN] Credentials email failed for ${user.email}: ${emailResult.error}`);
      res.json({
        success: true,
        message: `Password was reset but email failed to send. Temporary password: ${tempPassword}`,
        temporaryPassword: tempPassword
      });
    }
  } catch (err) {
    console.error('Error sending credentials:', err);
    res.status(500).json({ message: 'Server error sending credentials.' });
  }
});

/**
 * @route   PATCH /api/admin/users/:userId/roles
 * @desc    Update a user's roles
 * @access  Private (Admin)
 */
router.patch('/users/:userId/roles', isAdmin, async (req, res) => {
  try {
    const { userId } = req.params;
    const { roles } = req.body;

    if (!roles || !Array.isArray(roles) || roles.length === 0) {
      return res.status(400).json({ message: 'At least one role is required.' });
    }

    const validRoles = ['student', 'teacher', 'parent', 'admin'];
    const invalidRoles = roles.filter(r => !validRoles.includes(r));
    if (invalidRoles.length > 0) {
      return res.status(400).json({ message: `Invalid role(s): ${invalidRoles.join(', ')}` });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found.' });
    }

    const oldRoles = user.roles && user.roles.length > 0 ? [...user.roles] : [user.role];
    user.roles = roles;

    // If current active role is no longer in the roles list, switch to first role
    if (!roles.includes(user.role)) {
      user.role = roles[0];
    }

    await user.save();

    console.log(`[ADMIN] Roles updated for ${user.email}: [${oldRoles.join(',')}] → [${roles.join(',')}] by admin ${req.user.email}`);

    res.json({
      success: true,
      message: `Roles updated for ${user.firstName} ${user.lastName}.`,
      user: {
        _id: user._id,
        role: user.role,
        roles: user.roles
      }
    });
  } catch (err) {
    console.error('Error updating user roles:', err);
    res.status(500).json({ message: 'Server error updating roles.' });
  }
});

/**
 * @route   POST /api/admin/link-parent-student
 * @desc    Link a parent account to a student account (bidirectional)
 * @access  Private (Admin)
 */
router.post('/link-parent-student', isAdmin, async (req, res) => {
  try {
    const { parentId, studentId } = req.body;

    if (!parentId || !studentId) {
      return res.status(400).json({ message: 'Both parent ID and student ID are required.' });
    }

    const [parent, student] = await Promise.all([
      User.findOne({ _id: parentId, ...anyRole('parent') }),
      User.findOne({ _id: studentId, ...anyRole('student') })
    ]);

    if (!parent) {
      return res.status(404).json({ message: 'Parent not found.' });
    }
    if (!student) {
      return res.status(404).json({ message: 'Student not found.' });
    }

    // Check if already linked
    const alreadyLinked = parent.children?.some(id => id.toString() === studentId) ||
                          student.parentIds?.some(id => id.toString() === parentId);
    if (alreadyLinked) {
      return res.status(409).json({ message: 'This parent and student are already linked.' });
    }

    // Link bidirectionally
    await Promise.all([
      User.findByIdAndUpdate(parentId, { $addToSet: { children: studentId } }),
      User.findByIdAndUpdate(studentId, { $addToSet: { parentIds: parentId } })
    ]);

    console.log(`[ADMIN] Linked parent ${parent.email} to student ${student.email} by admin ${req.user.email}`);

    res.json({
      success: true,
      message: `${parent.firstName} ${parent.lastName} is now linked to ${student.firstName} ${student.lastName}.`
    });

  } catch (err) {
    console.error('Error linking parent to student:', err);
    res.status(500).json({ message: 'Server error linking parent to student.' });
  }
});

/**
 * @route   POST /api/admin/assign-teacher
 * @desc    Assign a teacher to a student
 * @access  Private (Admin)
 */
router.post('/assign-teacher', isAdmin, async (req, res) => {
  try {
    const { teacherId, studentId } = req.body;

    if (!teacherId || !studentId) {
      return res.status(400).json({ message: 'Both teacher ID and student ID are required.' });
    }

    const [teacher, student] = await Promise.all([
      User.findOne({ _id: teacherId, ...anyRole('teacher') }),
      User.findOne({ _id: studentId, ...anyRole('student') })
    ]);

    if (!teacher) {
      return res.status(404).json({ message: 'Teacher not found.' });
    }
    if (!student) {
      return res.status(404).json({ message: 'Student not found.' });
    }

    if (student.teacherId?.toString() === teacherId) {
      return res.status(409).json({ message: 'This student is already assigned to this teacher.' });
    }

    await User.findByIdAndUpdate(studentId, { teacherId });

    console.log(`[ADMIN] Assigned teacher ${teacher.email} to student ${student.email} by admin ${req.user.email}`);

    res.json({
      success: true,
      message: `${student.firstName} ${student.lastName} is now assigned to ${teacher.firstName} ${teacher.lastName}.`
    });

  } catch (err) {
    console.error('Error assigning teacher to student:', err);
    res.status(500).json({ message: 'Server error assigning teacher.' });
  }
});

// -----------------------------------------------------------------------------
// --- Enrollment Code Routes ---
// -----------------------------------------------------------------------------

/**
 * @route   GET /api/admin/enrollment-codes
 * @desc    Get all enrollment codes (optionally filtered by teacher)
 * @access  Private (Admin)
 */
router.get('/enrollment-codes', isAdmin, async (req, res) => {
  try {
    const { teacherId } = req.query;
    const filter = teacherId ? { teacherId } : {};

    const codes = await EnrollmentCode.find(filter)
      .populate('teacherId', 'firstName lastName email')
      .sort({ createdAt: -1 })
      .lean();

    res.json(codes.map((c) => ({ ...c, image: undefined, ...classLook(c) })));
  } catch (err) {
    console.error('Error fetching enrollment codes:', err);
    res.status(500).json({ message: 'Server error fetching enrollment codes.' });
  }
});

/**
 * @route   POST /api/admin/enrollment-codes
 * @desc    Create a new enrollment code for a teacher
 * @access  Private (Admin)
 */
router.post('/enrollment-codes', isAdmin, async (req, res) => {
  try {
    const { teacherId, className, description, gradeLevel, mathCourse, customCode, expiresAt, maxUses } = req.body;

    // Validate teacher exists
    if (!teacherId) {
      return res.status(400).json({ message: 'Teacher ID is required.' });
    }

    const teacher = await User.findOne({ _id: teacherId, ...anyRole('teacher') });
    if (!teacher) {
      return res.status(404).json({ message: 'Teacher not found.' });
    }

    // Generate or use custom code
    let code;
    if (customCode) {
      // Check if custom code already exists
      const existingCode = await EnrollmentCode.findOne({ code: customCode.toUpperCase() });
      if (existingCode) {
        return res.status(409).json({ message: 'This enrollment code already exists.' });
      }
      code = customCode.toUpperCase();
    } else {
      // Generate unique code with teacher's name prefix
      const prefix = `${teacher.lastName.substring(0, 4).toUpperCase()}`;
      code = await EnrollmentCode.generateUniqueCode(prefix);
    }

    // Create enrollment code
    const newCode = new EnrollmentCode({
      code,
      teacherId,
      className: className || 'My Class',
      description,
      gradeLevel,
      mathCourse,
      expiresAt: expiresAt ? new Date(expiresAt) : null,
      maxUses: maxUses || null,
      createdBy: req.user._id
    });

    await newCode.save();

    console.log(`[ADMIN] Enrollment code created: ${code} for teacher ${teacher.email}`);

    res.status(201).json({
      success: true,
      message: 'Enrollment code created successfully!',
      enrollmentCode: {
        _id: newCode._id,
        code: newCode.code,
        className: newCode.className,
        teacherId: newCode.teacherId,
        teacherName: `${teacher.firstName} ${teacher.lastName}`,
        gradeLevel: newCode.gradeLevel,
        mathCourse: newCode.mathCourse,
        expiresAt: newCode.expiresAt,
        maxUses: newCode.maxUses,
        useCount: newCode.useCount
      }
    });

  } catch (err) {
    console.error('Error creating enrollment code:', err);
    res.status(500).json({ message: 'Server error creating enrollment code.' });
  }
});

/**
 * @route   PATCH /api/admin/enrollment-codes/:codeId
 * @desc    Update an enrollment code (activate/deactivate, change settings)
 * @access  Private (Admin)
 */
router.patch('/enrollment-codes/:codeId', isAdmin, async (req, res) => {
  try {
    const { codeId } = req.params;
    const { isActive, archived, expiresAt, maxUses, teacherId } = req.body;

    const code = await EnrollmentCode.findById(codeId);
    if (!code) {
      return res.status(404).json({ message: 'Enrollment code not found.' });
    }

    // Update fields
    if (typeof isActive === 'boolean') code.isActive = isActive;
    // Archive / restore: the same switch a teacher has (routes/teacher.js PATCH /classes/:codeId)
    if (typeof archived === 'boolean') { code.isActive = !archived; code.archivedAt = archived ? new Date() : null; }
    // Name, period, grade level, course, description, color — one set of rules for the
    // admin and the teacher (utils/classDetails.js).
    applyClassDetails(code, req.body);

    // Reassign the class to another teacher. The enrolled students' primary teacher follows,
    // except for students still in another of the old teacher's classes.
    let movedStudents = 0;
    if (teacherId !== undefined && String(teacherId) !== String(code.teacherId)) {
      if (!mongoose.Types.ObjectId.isValid(teacherId)) {
        return res.status(400).json({ message: 'Invalid teacher id.' });
      }
      const newTeacher = await User.findOne({ _id: teacherId, ...anyRole('teacher') }, 'email').lean();
      if (!newTeacher) return res.status(404).json({ message: 'Teacher not found.' });
      const from = code.teacherId;
      ({ movedStudents } = await reassignClassTeacher(code, newTeacher._id));
      console.log(`[ADMIN] Class ${code.code} reassigned ${from} → ${newTeacher._id} (${movedStudents} students moved) by admin ${req.user.email}`);
    }
    if (expiresAt !== undefined) code.expiresAt = expiresAt ? new Date(expiresAt) : null;
    if (maxUses !== undefined) code.maxUses = maxUses;

    await code.save();

    res.json({
      success: true,
      message: 'Enrollment code updated successfully!',
      movedStudents,
      enrollmentCode: { ...code.toObject(), image: undefined, ...classLook(code) }
    });

  } catch (err) {
    console.error('Error updating enrollment code:', err);
    res.status(500).json({ message: 'Server error updating enrollment code.' });
  }
});

/**
 * @route   DELETE /api/admin/enrollment-codes/:codeId
 * @desc    Delete an enrollment code
 * @access  Private (Admin)
 */
router.delete('/enrollment-codes/:codeId', isAdmin, async (req, res) => {
  try {
    const { codeId } = req.params;

    // A class with students is archived, not deleted — unless the admin says force=1, which drops
    // the students' enrollment records in it (the accounts stay).
    const existing = await EnrollmentCode.findById(codeId, 'enrolledStudents').lean();
    if (!existing) {
      return res.status(404).json({ message: 'Enrollment code not found.' });
    }
    const n = (existing.enrolledStudents || []).length;
    if (n > 0 && String(req.query.force) !== '1') {
      return res.status(409).json({ message: `This class has ${n} student${n === 1 ? '' : 's'}. Archive it, or delete with force=1 to drop their enrollment in it.`, students: n });
    }

    const code = await EnrollmentCode.findByIdAndDelete(codeId);
    if (!code) {
      return res.status(404).json({ message: 'Enrollment code not found.' });
    }

    console.log(`[ADMIN] Enrollment code deleted: ${code.code}`);

    res.json({
      success: true,
      message: 'Enrollment code deleted successfully!'
    });

  } catch (err) {
    console.error('Error deleting enrollment code:', err);
    res.status(500).json({ message: 'Server error deleting enrollment code.' });
  }
});

/**
 * @route   POST /api/admin/enrollment-codes/:codeId/students
 * @desc    Add existing students to a class (enrollment code)
 * @body    { studentIds: [array of student IDs] }
 * @access  Private (Admin)
 */
router.post('/enrollment-codes/:codeId/students', isAdmin, async (req, res) => {
  try {
    const { codeId } = req.params;
    const { studentIds } = req.body;

    if (!studentIds || !Array.isArray(studentIds) || studentIds.length === 0) {
      return res.status(400).json({ message: 'studentIds array is required.' });
    }

    const code = await EnrollmentCode.findById(codeId);
    if (!code) {
      return res.status(404).json({ message: 'Enrollment code not found.' });
    }

    // Verify all students exist and are actually students
    const students = await User.find({
      _id: { $in: studentIds },
      ...anyRole('student')
    });

    if (students.length === 0) {
      return res.status(400).json({ message: 'No valid students found.' });
    }

    // Add students to the enrollment code
    let addedCount = 0;
    let alreadyEnrolledCount = 0;

    for (const student of students) {
      const alreadyEnrolled = code.enrolledStudents.some(
        e => e.studentId.toString() === student._id.toString()
      );

      if (!alreadyEnrolled) {
        code.enrolledStudents.push({
          studentId: student._id,
          enrolledAt: new Date(),
          enrollmentMethod: 'admin-added'
        });

        // Also assign the teacher if the student doesn't have one
        if (!student.teacherId && code.teacherId) {
          student.teacherId = code.teacherId;
          await student.save();
        }

        addedCount++;
      } else {
        alreadyEnrolledCount++;
      }
    }

    await code.save();

    console.log(`[ADMIN] Added ${addedCount} students to class ${code.code}`);

    res.json({
      success: true,
      message: `Added ${addedCount} student(s) to class. ${alreadyEnrolledCount > 0 ? `${alreadyEnrolledCount} were already enrolled.` : ''}`,
      addedCount,
      alreadyEnrolledCount,
      totalEnrolled: code.enrolledStudents.length
    });

  } catch (err) {
    console.error('Error adding students to class:', err);
    res.status(500).json({ message: 'Server error adding students to class.' });
  }
});

/**
 * @route   DELETE /api/admin/enrollment-codes/:codeId/students/:studentId
 * @desc    Remove a student from a class (enrollment code)
 * @access  Private (Admin)
 */
router.delete('/enrollment-codes/:codeId/students/:studentId', isAdmin, async (req, res) => {
  try {
    const { codeId, studentId } = req.params;

    const code = await EnrollmentCode.findById(codeId);
    if (!code) {
      return res.status(404).json({ message: 'Enrollment code not found.' });
    }

    const initialCount = code.enrolledStudents.length;
    code.enrolledStudents = code.enrolledStudents.filter(
      e => e.studentId.toString() !== studentId
    );

    if (code.enrolledStudents.length === initialCount) {
      return res.status(404).json({ message: 'Student not found in this class.' });
    }

    await code.save();

    console.log(`[ADMIN] Removed student ${studentId} from class ${code.code}`);

    res.json({
      success: true,
      message: 'Student removed from class.',
      totalEnrolled: code.enrolledStudents.length
    });

  } catch (err) {
    console.error('Error removing student from class:', err);
    res.status(500).json({ message: 'Server error removing student from class.' });
  }
});

/**
 * @route   GET /api/admin/enrollment-codes/:codeId/students
 * @desc    Get all students in a class (enrollment code)
 * @access  Private (Admin)
 */
router.get('/enrollment-codes/:codeId/students', isAdmin, async (req, res) => {
  try {
    const { codeId } = req.params;

    const code = await EnrollmentCode.findById(codeId)
      .populate('enrolledStudents.studentId', 'firstName lastName email username gradeLevel');

    if (!code) {
      return res.status(404).json({ message: 'Enrollment code not found.' });
    }

    const students = code.enrolledStudents.map(e => ({
      _id: e.studentId._id,
      firstName: e.studentId.firstName,
      lastName: e.studentId.lastName,
      email: e.studentId.email,
      username: e.studentId.username,
      gradeLevel: e.studentId.gradeLevel,
      enrolledAt: e.enrolledAt,
      enrollmentMethod: e.enrollmentMethod
    }));

    res.json({
      success: true,
      className: code.className,
      code: code.code,
      students,
      totalEnrolled: students.length
    });

  } catch (err) {
    console.error('Error fetching class students:', err);
    res.status(500).json({ message: 'Server error fetching class students.' });
  }
});

// -----------------------------------------------------------------------------
// --- Roster Import Routes ---
// -----------------------------------------------------------------------------

/**
 * @route   POST /api/admin/roster-import
 * @desc    Bulk import students from a CSV file
 * @body    CSV file with columns: firstName, lastName, email, username (optional), gradeLevel (optional), mathCourse (optional)
 * @query   teacherId - Teacher to assign students to
 * @query   enrollmentCodeId - Enrollment code to use (optional)
 * @query   dryRun - If true, only validate without creating accounts
 * @access  Private (Admin)
 */
router.post('/roster-import', isAdmin, upload.single('file'), async (req, res) => {
  try {
    const { teacherId, enrollmentCodeId, dryRun } = req.query;

    if (!req.file) {
      return res.status(400).json({ message: 'CSV file is required.' });
    }

    // Validate teacher if provided
    let teacher = null;
    if (teacherId) {
      teacher = await User.findOne({ _id: teacherId, ...anyRole('teacher') });
      if (!teacher) {
        return res.status(404).json({ message: 'Teacher not found.' });
      }
    }

    // Get enrollment code if provided
    let enrollmentCode = null;
    if (enrollmentCodeId) {
      enrollmentCode = await EnrollmentCode.findById(enrollmentCodeId);
      if (!enrollmentCode) {
        return res.status(404).json({ message: 'Enrollment code not found.' });
      }
      // Use teacher from enrollment code if not explicitly provided
      if (!teacher) {
        teacher = await User.findById(enrollmentCode.teacherId);
      }
    }

    // Parse CSV
    const students = [];
    const errors = [];
    let rowNumber = 1;

    const parseCSV = () => {
      return new Promise((resolve, reject) => {
        const stream = Readable.from(req.file.buffer.toString());

        stream
          .pipe(csv({
            mapHeaders: ({ header }) => header.trim().toLowerCase().replace(/\s+/g, '')
          }))
          .on('data', (row) => {
            rowNumber++;

            // Normalize column names (handle variations)
            const firstName = row.firstname || row.first_name || row['first name'] || '';
            const lastName = row.lastname || row.last_name || row['last name'] || '';
            const email = row.email || row.emailaddress || row['email address'] || '';
            const username = row.username || row.user_name || '';
            const gradeLevel = row.gradelevel || row.grade_level || row.grade || enrollmentCode?.gradeLevel || '';
            const mathCourse = row.mathcourse || row.math_course || row.course || enrollmentCode?.mathCourse || '';

            // Validate required fields
            if (!firstName.trim()) {
              errors.push({ row: rowNumber, field: 'firstName', message: 'First name is required' });
              return;
            }
            if (!lastName.trim()) {
              errors.push({ row: rowNumber, field: 'lastName', message: 'Last name is required' });
              return;
            }
            if (!email.trim()) {
              errors.push({ row: rowNumber, field: 'email', message: 'Email is required' });
              return;
            }

            // Basic email validation
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(email.trim())) {
              errors.push({ row: rowNumber, field: 'email', message: `Invalid email format: ${email}` });
              return;
            }

            students.push({
              firstName: firstName.trim(),
              lastName: lastName.trim(),
              email: email.trim().toLowerCase(),
              username: username.trim().toLowerCase() || email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, ''),
              gradeLevel: gradeLevel.trim(),
              mathCourse: mathCourse.trim(),
              rowNumber
            });
          })
          .on('end', () => resolve())
          .on('error', (err) => reject(err));
      });
    };

    await parseCSV();

    // Check for duplicates in CSV
    const emailsSeen = new Set();
    const usernamesSeen = new Set();
    const duplicateStudents = [];

    for (const student of students) {
      if (emailsSeen.has(student.email)) {
        errors.push({ row: student.rowNumber, field: 'email', message: `Duplicate email in CSV: ${student.email}` });
        duplicateStudents.push(student.email);
      }
      if (usernamesSeen.has(student.username)) {
        errors.push({ row: student.rowNumber, field: 'username', message: `Duplicate username in CSV: ${student.username}` });
      }
      emailsSeen.add(student.email);
      usernamesSeen.add(student.username);
    }

    // Filter out duplicates for further processing
    const validStudents = students.filter(s => !duplicateStudents.includes(s.email));

    // Check for existing users in database
    const existingEmails = await User.find({
      email: { $in: validStudents.map(s => s.email) }
    }).select('email').lean();

    const existingUsernames = await User.find({
      username: { $in: validStudents.map(s => s.username) }
    }).select('username').lean();

    const existingEmailSet = new Set(existingEmails.map(u => u.email));
    const existingUsernameSet = new Set(existingUsernames.map(u => u.username));

    const newStudents = [];
    const skippedStudents = [];

    for (const student of validStudents) {
      if (existingEmailSet.has(student.email)) {
        skippedStudents.push({
          ...student,
          reason: 'Email already registered'
        });
      } else if (existingUsernameSet.has(student.username)) {
        // Try to generate a unique username
        let uniqueUsername = student.username;
        let counter = 1;
        while (existingUsernameSet.has(uniqueUsername)) {
          uniqueUsername = `${student.username}${counter}`;
          counter++;
        }
        student.username = uniqueUsername;
        newStudents.push(student);
      } else {
        newStudents.push(student);
      }
    }

    // If dry run, return validation results
    if (dryRun === 'true') {
      return res.json({
        success: true,
        dryRun: true,
        summary: {
          totalRows: rowNumber - 1,
          validStudents: newStudents.length,
          skippedStudents: skippedStudents.length,
          errors: errors.length
        },
        newStudents: newStudents.map(s => ({
          firstName: s.firstName,
          lastName: s.lastName,
          email: s.email,
          username: s.username,
          gradeLevel: s.gradeLevel,
          mathCourse: s.mathCourse
        })),
        skippedStudents,
        errors
      });
    }

    // Create student accounts
    const createdStudents = [];
    const creationErrors = [];

    for (const student of newStudents) {
      try {
        // Generate a random password for each student
        const temporaryPassword = crypto.randomBytes(6).toString('hex') + 'A1!';

        const newUser = new User({
          firstName: student.firstName,
          lastName: student.lastName,
          email: student.email,
          username: student.username,
          passwordHash: temporaryPassword,
          role: 'student',
          gradeLevel: student.gradeLevel,
          mathCourse: student.mathCourse,
          teacherId: teacher?._id,
          needsProfileCompletion: true
        });

        await newUser.save();

        // If enrollment code provided, record the enrollment
        if (enrollmentCode) {
          await enrollmentCode.enrollStudent(newUser._id, 'csv-import');
        }

        createdStudents.push({
          _id: newUser._id,
          firstName: newUser.firstName,
          lastName: newUser.lastName,
          email: newUser.email,
          username: newUser.username,
          temporaryPassword
        });

      } catch (err) {
        creationErrors.push({
          student: `${student.firstName} ${student.lastName} (${student.email})`,
          error: err.message
        });
      }
    }

    console.log(`[ADMIN] Roster import: ${createdStudents.length} students created by ${req.user.email}`);

    res.json({
      success: true,
      message: `Successfully created ${createdStudents.length} student account(s).`,
      summary: {
        totalRows: rowNumber - 1,
        created: createdStudents.length,
        skipped: skippedStudents.length,
        errors: errors.length + creationErrors.length
      },
      createdStudents,
      skippedStudents,
      errors: [...errors, ...creationErrors]
    });

  } catch (err) {
    console.error('Error during roster import:', err);
    res.status(500).json({ message: 'Server error during roster import.' });
  }
});

// -----------------------------------------------------------------------------
// --- Student-Specific Routes ---
// -----------------------------------------------------------------------------

/**
 * @route   GET /api/admin/students/:studentId/profile
 * @desc    Get a specific student's full profile for the modal view.
 * @access  Private (Admin)
 */
// NOTE: This endpoint is implicitly handled by the main GET /users route,
// as the frontend filters the main list. If a direct fetch is needed in the future,
// it can be implemented here using the USER_LIST_FIELDS projection.

/**
 * @route   PATCH /api/admin/students/:studentId/profile
 * @desc    Update a student's general profile information.
 * @access  Private (Admin)
 */
router.patch('/students/:studentId/profile', isAdmin, async (req, res) => {
  try {
    const { studentId } = req.params;
    const updates = req.body;
    
    // Whitelist of fields that are safe to update via this endpoint.
    const allowedUpdates = [
      'firstName', 'lastName', 'email', 'gradeLevel', 'mathCourse',
      'tonePreference', 'learningStyle', 'interests'
    ];
    
    const validUpdates = {};
    for (const key of allowedUpdates) {
      if (updates[key] !== undefined) {
        validUpdates[key] = updates[key];
      }
    }

    if (Object.keys(validUpdates).length === 0) {
      return res.status(400).json({ message: 'No valid fields provided for update.' });
    }

    // If name fields are updated, also update the composite 'name' field for consistency.
    if (validUpdates.firstName || validUpdates.lastName) {
      const currentUser = await User.findById(studentId, 'firstName lastName').lean();
      if(currentUser) {
          const newFirstName = validUpdates.firstName || currentUser.firstName;
          const newLastName = validUpdates.lastName || currentUser.lastName;
          validUpdates.name = `${newFirstName} ${newLastName}`;
      }
    }

    const result = await User.findOneAndUpdate(
      { _id: studentId, ...anyRole('student') },
      { $set: validUpdates },
      { new: true, runValidators: true }
    );

    if (!result) {
      return res.status(404).json({ message: 'Student not found.' });
    }
    res.json({ message: 'Student profile updated successfully!' });
  } catch (err) {
    console.error('Error updating student profile for admin:', err);
    res.status(500).json({ message: 'Server error updating student profile.' });
  }
});


/**
 * @route   GET /api/admin/students/:studentId/iep
 * @desc    Get a student's IEP plan.
 * @access  Private (Admin)
 */
router.get('/students/:studentId/iep', isAdmin, requireActiveConsent(), logRecordAccess('iep_plan', 'administrative_function'), async (req, res) => {
  try {
    const student = await User.findById(req.params.studentId, 'iepPlan').lean();
    if (!student) {
      return res.status(404).json({ message: 'Student not found.' });
    }
    res.json(student.iepPlan || {}); // Return empty object if no plan exists
  } catch (err) {
    console.error('Error fetching student IEP for admin:', err);
    res.status(500).json({ message: 'Server error fetching IEP data.' });
  }
});

/**
 * @route   PUT /api/admin/students/:studentId/iep
 * @desc    Update/replace a student's entire IEP plan.
 * @access  Private (Admin)
 */
router.put('/students/:studentId/iep', isAdmin, async (req, res) => {
  try {
    // SECURITY HARDENING: Explicitly build the IEP object from the request body
    // to prevent malicious or accidental field injection.
    const { accommodations, readingLevel, preferredScaffolds, goals } = req.body;
    const sanitizedIepPlan = {
        accommodations: accommodations || {},
        readingLevel: readingLevel,
        preferredScaffolds: preferredScaffolds || [],
        goals: goals || []
    };

    const result = await User.findOneAndUpdate(
      { _id: req.params.studentId, ...anyRole('student') },
      { $set: { iepPlan: sanitizedIepPlan } },
      { new: true, runValidators: true, lean: true }
    );
    if (!result) {
      return res.status(404).json({ message: 'Student not found.' });
    }
    res.json({ message: 'IEP plan updated successfully!', iepPlan: result.iepPlan });
  } catch (err) {
    console.error('Error updating student IEP for admin:', err);
    res.status(500).json({ message: 'Server error updating IEP data.' });
  }
});

/**
 * @route   GET /api/admin/students/:studentId/conversations
 * @desc    Get a student's conversation history.
 * @access  Private (Admin)
 *
 * Verifies the target userId belongs to a student before returning transcripts.
 * Without this gate, an admin could fetch conversations for any user — including
 * other admins, teachers, and parents — which is out of scope for this endpoint.
 * Cross-school admin scoping is a separate pending policy decision.
 */
router.get(
  '/students/:studentId/conversations',
  isAdmin,
  logRecordAccess('conversation_history', 'administrative_oversight'),
  async (req, res) => {
    try {
      const { studentId } = req.params;

      const student = await User.findOne(
        { _id: studentId, ...anyRole('student') },
        '_id privacyConsent hasParentalConsent'
      ).lean();
      if (!student) {
        return res.status(404).json({ message: 'Student not found.' });
      }

      // Consent gate: block on revoked/expired. Same rule used on the teacher
      // side — admin access is covered by whichever consent pathway is active
      // (parent, school DPA, or self-13+), but revoked consent bars both.
      const consent = checkConsent(student);
      if (!consent.hasConsent && consent.status !== 'pending') {
        return res.status(403).json({
          message: 'Consent required to view transcripts.',
          consentStatus: { status: consent.status, pathway: consent.pathway }
        });
      }

      const conversations = await Conversation.find({ userId: studentId })
        .sort({ startDate: -1 })
        .select('summary activeMinutes startDate conversationName topic topicEmoji conversationType lastActivity')
        .lean();

      res.json(conversations);
    } catch (err) {
      console.error('Error fetching student conversations for admin:', err);
      res.status(500).json({ message: 'Server error fetching conversation data.' });
    }
  }
);

/**
 * @route   GET /api/admin/students/:studentId/conversations/:conversationId
 * @desc    Get the full transcript for a single conversation.
 * @access  Private (Admin)
 */
router.get(
  '/students/:studentId/conversations/:conversationId',
  isAdmin,
  logRecordAccess('conversation_transcript', 'administrative_oversight'),
  async (req, res) => {
    try {
      const { studentId, conversationId } = req.params;

      const student = await User.findOne(
        { _id: studentId, ...anyRole('student') },
        '_id firstName lastName username privacyConsent hasParentalConsent'
      ).lean();
      if (!student) {
        return res.status(404).json({ message: 'Student not found.' });
      }

      const consent = checkConsent(student);
      if (!consent.hasConsent && consent.status !== 'pending') {
        return res.status(403).json({
          message: 'Consent required to view transcripts.',
          consentStatus: { status: consent.status, pathway: consent.pathway }
        });
      }

      const conversation = await Conversation.findOne({
        _id: conversationId,
        userId: studentId,
      })
        .select(
          'messages startDate lastActivity activeMinutes conversationName customName topic topicEmoji conversationType summary liveSummary sessionMood reasoningTrace'
        )
        .lean();

      if (!conversation) {
        return res.status(404).json({ message: 'Conversation not found.' });
      }

      res.json({
        student: {
          _id: student._id,
          firstName: student.firstName,
          lastName: student.lastName,
          username: student.username,
        },
        conversation: {
          ...conversation,
          reasoningTrace: Array.isArray(conversation.reasoningTrace) ? conversation.reasoningTrace : [],
        },
      });
    } catch (err) {
      console.error('Error fetching conversation transcript for admin:', err);
      res.status(500).json({ message: 'Server error fetching conversation transcript.' });
    }
  }
);

// -----------------------------------------------------------------------------
// --- Bulk & System Routes ---
// -----------------------------------------------------------------------------

/**
 * @route   PATCH /api/admin/assign-teacher
 * @desc    Assign or unassign multiple students to a single teacher.
 * @access  Private (Admin)
 */
router.patch('/assign-teacher', isAdmin, async (req, res) => {
  try {
    const { studentIds, teacherId } = req.body;
    if (!Array.isArray(studentIds) || studentIds.length === 0) {
      return res.status(400).json({ message: 'An array of student IDs is required.' });
    }
    
    if (teacherId) {
      const teacher = await User.findOne({ _id: teacherId, ...anyRole('teacher') });
      if (!teacher) {
        return res.status(404).json({ message: 'Teacher not found.' });
      }
    }
    
    const updateResult = await User.updateMany(
      { _id: { $in: studentIds }, ...anyRole('student') },
      { $set: { teacherId: teacherId || null } }
    );

    if (updateResult.matchedCount === 0) {
      return res.status(404).json({ message: 'No matching students found to update.' });
    }

    const assignmentStatus = teacherId ? `assigned to teacher` : 'unassigned';
    res.json({ message: `${updateResult.modifiedCount} student(s) have been ${assignmentStatus}.` });
  } catch (err) {
    console.error('Error during batch teacher assignment:', err);
    res.status(500).json({ message: 'Server error during teacher assignment.' });
  }
});

/**
 * @route   GET /api/admin/health-check
 * @desc    What the dashboard's System Status panel reads. It used to return
 *          the literal string 'Operational' and nothing else, so the panel said
 *          "Database: Online / AI Service: Operational" on any 200 — including
 *          while Mongo was down (the client set 'Online' itself whenever the
 *          fetch succeeded) and while the answer verifier had silently fallen
 *          back to grading itself. A panel that cannot say anything but "fine"
 *          is worse than no panel: it is read as evidence.
 *
 *          `status` stays a human word because both existing callers write it
 *          straight into the panel; it just tells the truth now.
 * @access  Private (Admin)
 */
router.get('/health-check', isAdmin, (req, res) => {
  const healthReport = require('../utils/healthReport');
  const dbConnected = mongoose.connection.readyState === 1;
  res.status(200).json({
    // Still a human word, because both callers write it straight into the
    // panel — it just tells the truth now.
    status: healthReport.isDegraded({ dbConnected }) ? 'Degraded' : 'Operational',
    timestamp: new Date().toISOString(),
    database: { connected: dbConnected, state: mongoose.connection.readyState },
    providers: healthReport.providerKeys(),
    // Observed balance: 'no_credits' when OpenAI last answered with an empty balance.
    openai: healthReport.openaiReport(),
    // includeDetail: admin-only. Carries the provider's own error sentence and
    // the verifier's outcome rates — unverifiableRate next to the cross-provider
    // state, because the rate means two different things depending on whether
    // the verdicts behind it came from an independent model or the tutor's own.
    verifier: healthReport.verifierReport({ includeDetail: true }),
    // Teacher-upload storage as observed; includeDetail adds the provider's
    // own error sentence (e.g. "Credential access key has length 64, should be 32").
    storage: require('../utils/cloudStorage').storageReport({ includeDetail: true }),
  });
});

/**
 * @route   GET /api/admin/structured-tutor-metrics
 * @desc    Observability for the structured-tutor-response path
 *          (STRUCTURED_TUTOR_RESPONSE). Returns aggregate turn_type
 *          distribution, hard/soft audit mismatch rates, and Stage 5c.1
 *          pose-backfill outcomes — the signal for deciding whether the
 *          flag is safe to flip on. In-memory, resets on restart.
 * @access  Private (Admin)
 */
router.get('/structured-tutor-metrics', isAdmin, (req, res) => {
  const os = require('os');
  const structuredMetrics = require('../utils/structuredTutorMetrics');
  const verifyMetrics = require('../utils/verifyMetrics');
  const { isStructuredModeEnabled } = require('../utils/boardResponseSchema');
  res.json({
    flagEnabled: isStructuredModeEnabled(),
    // The counters are per-process and in-memory. The app is single-instance
    // today, so this is the whole picture — but if it's ever scaled
    // (numInstances > 1), each instance keeps its own ring and a plain HTTP
    // refresh will bounce between them. Stamping the instance + uptime makes
    // that self-evident on the page instead of looking like jittering data.
    instance: {
      hostname: os.hostname(),
      pid: process.pid,
      uptimeSeconds: Math.round(process.uptime()),
    },
    aggregate: structuredMetrics.aggregate(),
    recent: structuredMetrics.snapshot(50),
    // Answer-verifier health: the unverifiableRate is the headline — the share
    // of answer attempts the engine couldn't give a usable verdict on — plus how
    // often escalation to the stronger judge rescues those cases.
    // `unresolvedByMathType` ranks WHICH problem classes burn that budget (the
    // work-list for widening solver/CAS coverage), and `byResolver` splits how
    // much the deterministic CAS is already carrying versus the LLM judge.
    verify: {
      aggregate: verifyMetrics.aggregate(),
      recent: verifyMetrics.snapshot(50),
    },
    // Reply-judge health (pipeline Stage 5g): every persisted tutor turn is
    // scored against the eval harness's reply judges — the failure classes the
    // scenarios pin (rejected-correct-answer, false non-equivalence, imprecise
    // terms, bad order-of-operations). `violationRate` is the headline;
    // `rejectedCorrectRate` is the worst class against its own denominator
    // (turns where the student actually was correct). A model/prompt change
    // that moves these rates shows up here before anyone reads a transcript.
    replyJudges: {
      aggregate: require('../utils/judgeMetrics').aggregate(),
      recentViolations: require('../utils/judgeMetrics').snapshot(50, { violationsOnly: true }),
    },
    // Course progression health. `advanceRate` is the headline: of the turns
    // where progression was evaluated, what share actually moved the lesson.
    // `stalled: true` (evaluations piling up, nothing advancing) is the exact
    // condition that let students sit at "0/11 modules · 0%" unnoticed — treat
    // it as an outage. `byOutcome.gate_blocked` is the healthy brake (a step
    // judged done but held for more practice evidence), NOT a failure.
    courseProgress: {
      aggregate: require('../utils/courseProgressMetrics').aggregate(),
      recent: require('../utils/courseProgressMetrics').snapshot(50),
    },
    // Onboarding-intent classifier health (utils/onboardingIntent.js). There is
    // no labelled ground truth, so read these as coverage and drift, not
    // accuracy: `classification.unknownRate` is the share of signup answers the
    // regexes couldn't place at all (every one is a student we asked a question
    // and learned nothing from), `neverProduced` names enum categories the
    // classifier has never once emitted, and `agreement.topMismatches` ranks
    // what students SAID against what they later DID — `just_exploring ->
    // student_homework` at the top of that list is a specific, fixable claim
    // about the regexes.
    onboardingIntent: {
      aggregate: require('../utils/intentMetrics').aggregate(),
      recent: require('../utils/intentMetrics').snapshot(50),
      recentObservations: require('../utils/intentMetrics').snapshotObservations(50),
    },
  });
});

/**
 * @route   GET /api/admin/tutor-quality-report
 * @desc    Latest transcript-mining run (utils/transcriptMiner.js): the tutor-
 *          reply judges from the eval harness run over recent production
 *          conversations. Per-judge violation counts ranked by absolute count
 *          (the work-list order), the specific transcript moments, and
 *          scenarios.json-shaped stubs — each hit a CANDIDATE eval scenario
 *          for human review, never auto-actioned (judges are a net, not
 *          ground truth). ?runId=<id> for a specific run, ?list=1 for run
 *          history headlines.
 * @access  Private (Admin)
 */
router.get('/tutor-quality-report', isAdmin, async (req, res) => {
  try {
    const TutorQualityReport = require('../models/tutorQualityReport');

    if (req.query.list) {
      const runs = await TutorQualityReport.find({})
        .select('runAt trigger windowHours stats.conversationsScanned stats.turnsJudged stats.totalViolations durationMs error')
        .sort({ runAt: -1 })
        .limit(30)
        .lean();
      return res.json({ runs });
    }

    const report = req.query.runId
      ? await TutorQualityReport.findById(req.query.runId).lean()
      : await TutorQualityReport.findOne({}).sort({ runAt: -1 }).lean();
    if (!report) {
      return res.status(404).json({
        message: 'No transcript-mining runs yet. Trigger one with POST /api/admin/tutor-quality-report/run, or schedule `npm run cron:mine-transcripts` (Render cron).',
      });
    }

    // FERPA § 99.32: findings embed (anonymized) transcript excerpts, which
    // are still education records tied to identifiable conversationIds — log
    // the access per student surfaced in the served report. Fire-and-forget,
    // same convention as middleware/ferpaAccessLog.
    const { logAccess } = require('../middleware/ferpaAccessLog');
    const studentIds = [...new Set((report.findings || [])
      .map(f => f && f.userId && String(f.userId))
      .filter(Boolean))].slice(0, 200);
    for (const studentId of studentIds) {
      logAccess({
        studentId,
        accessedBy: req.user._id,
        accessedByRole: 'admin',
        recordType: 'conversations',
        accessType: 'api_read',
        legitimateInterest: 'administrative_function',
        metadata: { endpoint: 'GET /api/admin/tutor-quality-report', ipAddress: req.ip, userAgent: req.get('User-Agent') },
      });
    }

    res.json(report);
  } catch (err) {
    console.error('Error fetching tutor quality report:', err);
    res.status(500).json({ message: 'Server error fetching tutor quality report.' });
  }
});

// One sweep at a time — a run walks up to 500 conversations and may spend the
// LLM-judge budget; a double-click must not double either.
let tutorQualityRunInFlight = false;

/**
 * @route   POST /api/admin/tutor-quality-report/run
 * @desc    Kick off a transcript-mining sweep now (async — poll the GET for
 *          the finished report). Body: { windowHours?, maxConversations?,
 *          llmBudget?, llmEnabled? }.
 * @access  Private (Admin)
 */
router.post('/tutor-quality-report/run', isAdmin, (req, res) => {
  if (tutorQualityRunInFlight) {
    return res.status(409).json({ message: 'A transcript-mining run is already in progress.' });
  }
  tutorQualityRunInFlight = true;

  const body = req.body || {};
  const options = { trigger: 'admin' };
  if (Number(body.windowHours) > 0) options.windowHours = Number(body.windowHours);
  if (Number(body.maxConversations) > 0) options.maxConversations = Number(body.maxConversations);
  if (Number.isFinite(Number(body.llmBudget))) options.llmBudget = Number(body.llmBudget);
  if (body.llmEnabled === false) options.llmEnabled = false;

  const { runSweepAndSave } = require('../utils/transcriptMiner');
  runSweepAndSave(options)
    .then((report) => {
      console.log(`[TutorQuality] Admin-triggered mining run ${report._id} finished: ${report.stats?.totalViolations ?? 0} violations across ${report.stats?.turnsJudged ?? 0} turns.`);
    })
    .catch((err) => {
      console.error('[TutorQuality] Admin-triggered mining run failed:', err);
      // Leave a tombstone so the failure is visible on the GET, not just in logs.
      require('../models/tutorQualityReport').create({
        trigger: 'admin',
        windowHours: options.windowHours || 24,
        error: err.message,
      }).catch(() => {});
    })
    .finally(() => { tutorQualityRunInFlight = false; });

  res.status(202).json({
    message: 'Transcript-mining run started. Poll GET /api/admin/tutor-quality-report for the result.',
    options,
  });
});

/**
 * @route   GET /api/admin/visual-gate-decisions
 * @desc    Observability for the Visual Gate (VISUAL_GATE_MODE). Aggregates the
 *          VisualDecision corpus — decision/reasonCode/risk/mode/action
 *          distributions plus recent samples — so the shadow-mode behavior is
 *          visible before any enforcement is flipped on. Backed by the Mongo
 *          collection (TTL-bounded to 180 days), so it survives restarts.
 * @access  Private (Admin)
 */
router.get('/visual-gate-decisions', isAdmin, async (req, res) => {
  try {
    const VisualDecision = require('../models/visualDecision');
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);

    const [total, byDecision, byReason, byRisk, byMode, byAction, recent] = await Promise.all([
      VisualDecision.countDocuments({}),
      VisualDecision.aggregate([{ $group: { _id: '$decision', count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      VisualDecision.aggregate([{ $group: { _id: '$reasonCode', count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      VisualDecision.aggregate([{ $group: { _id: '$riskLevel', count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      VisualDecision.aggregate([{ $group: { _id: '$mode', count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      VisualDecision.aggregate([{ $group: { _id: '$action', count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      VisualDecision.find({}).sort({ createdAt: -1 }).limit(limit).lean(),
    ]);

    const asMap = (rows) => rows.reduce((m, r) => { m[r._id == null ? 'null' : r._id] = r.count; return m; }, {});

    res.json({
      configuredMode: process.env.VISUAL_GATE_MODE || 'shadow',
      total,
      byDecision: asMap(byDecision),
      byReasonCode: asMap(byReason),
      byRiskLevel: asMap(byRisk),
      byMode: asMap(byMode),
      byAction: asMap(byAction),
      recent,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * @route   POST /api/admin/seed-skills
 * @desc    Seed the skills database with Ready for Algebra 1 skills.
 * @access  Private (Admin)
 */
router.post('/seed-skills', isAdmin, async (req, res) => {
  try {
    const Skill = require('../models/skill');
    const fs = require('fs');
    const path = require('path');

    // Read skills JSON
    const skillsPath = path.join(__dirname, '../seeds/skills-ready-for-algebra.json');
    const skillsData = JSON.parse(fs.readFileSync(skillsPath, 'utf8'));

    // Check for existing skills
    const existingCount = await Skill.countDocuments();

    // Clear existing skills if requested
    if (req.body.clearExisting && existingCount > 0) {
      await Skill.deleteMany({});
    }

    // Insert or update skills
    const results = {
      inserted: 0,
      updated: 0,
      unchanged: 0
    };

    for (const skillData of skillsData) {
      const existing = await Skill.findOne({ skillId: skillData.skillId });

      if (!existing) {
        await Skill.create(skillData);
        results.inserted++;
      } else if (req.body.updateExisting) {
        await Skill.findOneAndUpdate(
          { skillId: skillData.skillId },
          skillData,
          { new: true }
        );
        results.updated++;
      } else {
        results.unchanged++;
      }
    }

    // Get summary by category
    const categories = await Skill.aggregate([
      { $group: { _id: '$category', count: { $sum: 1 } } },
      { $sort: { _id: 1 } }
    ]);

    res.json({
      message: 'Skills seeding completed',
      results,
      totalSkills: await Skill.countDocuments(),
      categories: categories.map(c => ({ category: c._id, count: c.count }))
    });

  } catch (err) {
    console.error('Error seeding skills:', err);
    res.status(500).json({
      message: 'Error seeding skills database',
      error: err.message
    });
  }
});

// -----------------------------------------------------------------------------
// --- Reports ---
// -----------------------------------------------------------------------------

/**
 * @route   GET /api/admin/reports/usage
 * @desc    Get comprehensive usage report showing who's logging in and for how long
 * @query   startDate - Optional start date filter (ISO string)
 * @query   endDate - Optional end date filter (ISO string)
 * @query   role - Optional role filter (student, teacher, parent, admin)
 * @query   sortBy - Optional sort field (lastLogin, totalMinutes, weeklyMinutes, name)
 * @query   sortOrder - Optional sort direction (asc, desc)
 * @access  Private (Admin)
 */
router.get('/reports/usage', isAdmin, async (req, res) => {
  try {
    const { startDate, endDate, role, sortBy = 'lastLogin', sortOrder = 'desc' } = req.query;

    // Build query filter
    // By roles HELD — a bare { role } drops multi-role accounts that are
    // viewing another dashboard right now (CLAUDE.md §12).
    const filter = {};
    if (ROLE_NAMES.includes(role)) {
      Object.assign(filter, anyRole(role));
    }

    if (startDate || endDate) {
      filter.lastLogin = {};
      if (startDate) {
        filter.lastLogin.$gte = new Date(startDate);
      }
      if (endDate) {
        filter.lastLogin.$lte = new Date(endDate);
      }
    }

    // Determine sort field
    const sortField = {
      'lastLogin': { lastLogin: sortOrder === 'asc' ? 1 : -1 },
      'totalMinutes': { totalActiveTutoringMinutes: sortOrder === 'asc' ? 1 : -1 },
      'weeklyMinutes': { weeklyActiveTutoringMinutes: sortOrder === 'asc' ? 1 : -1 },
      'name': { firstName: sortOrder === 'asc' ? 1 : -1, lastName: sortOrder === 'asc' ? 1 : -1 }
    }[sortBy] || { lastLogin: -1 };

    // Fetch all users with activity data
    const users = await User.find(filter)
      .select('firstName lastName username email role roles lastLogin totalActiveTutoringMinutes weeklyActiveTutoringMinutes lastWeeklyReset createdAt xp level teacherId')
      .populate('teacherId', 'firstName lastName')
      .sort(sortField)
      .lean();

    // Get conversation counts for each user
    const userIds = users.map(u => u._id);
    const conversationStats = await Conversation.aggregate([
      {
        $match: {
          userId: { $in: userIds },
          ...(startDate || endDate ? {
            lastActivity: {
              ...(startDate ? { $gte: new Date(startDate) } : {}),
              ...(endDate ? { $lte: new Date(endDate) } : {})
            }
          } : {})
        }
      },
      {
        $group: {
          _id: '$userId',
          sessionCount: { $sum: 1 },
          totalMessages: { $sum: { $size: '$messages' } }
        }
      }
    ]);

    // Create lookup map for conversation stats
    const statsMap = {};
    conversationStats.forEach(stat => {
      statsMap[stat._id.toString()] = {
        sessionCount: stat.sessionCount,
        totalMessages: stat.totalMessages
      };
    });

    // Calculate summary statistics
    const now = new Date();
    const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000);
    const oneWeekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);

    // Fix stale weekly minutes: the weekly reset only triggers on user activity
    // (in track-time), so inactive users retain inflated values from their last
    // active week. Zero them out for accurate reporting.
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    for (const user of users) {
      const lastReset = user.lastWeeklyReset ? new Date(user.lastWeeklyReset) : new Date(0);
      if ((now - lastReset) >= sevenDaysMs) {
        user.weeklyActiveTutoringMinutes = 0;
      }
    }

    const activeToday = users.filter(u => u.lastLogin && new Date(u.lastLogin) > oneDayAgo).length;
    const activeThisWeek = users.filter(u => u.lastLogin && new Date(u.lastLogin) > oneWeekAgo).length;
    const totalMinutesThisWeek = users.reduce((sum, u) => sum + (u.weeklyActiveTutoringMinutes || 0), 0);
    const totalMinutesAllTime = users.reduce((sum, u) => sum + (u.totalActiveTutoringMinutes || 0), 0);

    // Enrich user data with conversation stats
    const enrichedUsers = users.map(user => {
      const stats = statsMap[user._id.toString()] || { sessionCount: 0, totalMessages: 0 };
      return {
        userId: user._id,
        name: `${user.firstName} ${user.lastName}`,
        username: user.username,
        email: user.email,
        role: user.role,
        roles: rolesOf(user),
        lastLogin: user.lastLogin,
        totalMinutes: user.totalActiveTutoringMinutes || 0,
        weeklyMinutes: user.weeklyActiveTutoringMinutes || 0,
        level: user.level || 1,
        xp: user.xp || 0,
        sessionCount: stats.sessionCount,
        totalMessages: stats.totalMessages,
        teacher: user.teacherId ? `${user.teacherId.firstName} ${user.teacherId.lastName}` : null,
        createdAt: user.createdAt,
        daysSinceLastLogin: user.lastLogin ? Math.floor((now - new Date(user.lastLogin)) / (1000 * 60 * 60 * 24)) : null
      };
    });

    res.json({
      summary: {
        totalUsers: users.length,
        activeToday: activeToday,
        activeThisWeek: activeThisWeek,
        totalMinutesThisWeek: totalMinutesThisWeek,
        totalMinutesAllTime: totalMinutesAllTime,
        averageMinutesPerUser: users.length > 0 ? Math.round(totalMinutesAllTime / users.length) : 0
      },
      filters: {
        startDate: startDate || null,
        endDate: endDate || null,
        role: role || 'all',
        sortBy: sortBy,
        sortOrder: sortOrder
      },
      users: enrichedUsers
    });

  } catch (err) {
    console.error('Error generating usage report:', err);
    res.status(500).json({ message: 'Server error generating usage report.' });
  }
});

/**
 * @route   GET /api/admin/reports/live-activity
 * @desc    Get live activity feed showing currently active students
 * @access  Private (Admin)
 */
router.get('/reports/live-activity', isAdmin, async (req, res) => {
  try {
    // Find conversations that were active in the last 10 minutes
    const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);

    const activeConversations = await Conversation.find({
      isActive: true,
      lastActivity: { $gte: tenMinutesAgo }
    })
      .populate('userId', 'firstName lastName level xp teacherId')
      .sort({ lastActivity: -1 })
      .limit(50)
      .lean();

    const liveActivity = activeConversations.map(conv => ({
      conversationId: conv._id,
      studentId: conv.userId?._id,
      studentName: conv.userId ? `${conv.userId.firstName} ${conv.userId.lastName}` : 'Unknown',
      level: conv.userId?.level || 1,
      xp: conv.userId?.xp || 0,
      currentTopic: conv.currentTopic || 'mathematics',
      problemsAttempted: conv.problemsAttempted || 0,
      problemsCorrect: conv.problemsCorrect || 0,
      strugglingWith: conv.strugglingWith || null,
      activeMinutes: conv.activeMinutes || 0,
      lastActivity: conv.lastActivity,
      alerts: conv.alerts?.filter(a => !a.acknowledged) || [],
      minutesAgo: Math.floor((Date.now() - new Date(conv.lastActivity).getTime()) / (1000 * 60))
    }));

    res.json({
      timestamp: new Date().toISOString(),
      activeSessionCount: liveActivity.length,
      sessions: liveActivity
    });

  } catch (err) {
    console.error('Error fetching live activity:', err);
    res.status(500).json({ message: 'Server error fetching live activity.' });
  }
});

/**
 * @route   GET /api/admin/reports/summaries
 * @desc    Get all users with their recent conversation summaries
 * @access  Private (Admin)
 */
router.get('/reports/summaries', isAdmin, async (req, res) => {
  try {
    // Get all users (excluding admins for cleaner view)
    const users = await User.find(withoutRoles('admin'))
      .select('firstName lastName email role roles username totalActiveTutoringMinutes weeklyActiveTutoringMinutes lastWeeklyReset level xp lastLogin createdAt teacherId')
      .populate('teacherId', 'firstName lastName')
      .sort({ lastName: 1, firstName: 1 })
      .lean();

    // Fix stale weekly minutes for inactive users
    const now = new Date();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    for (const user of users) {
      const lastReset = user.lastWeeklyReset ? new Date(user.lastWeeklyReset) : new Date(0);
      if ((now - lastReset) >= sevenDaysMs) {
        user.weeklyActiveTutoringMinutes = 0;
      }
    }

    // Get recent conversations for all users (limit to 3 most recent per user)
    const userIds = users.map(u => u._id);

    const conversations = await Conversation.aggregate([
      {
        $match: { userId: { $in: userIds } }
      },
      {
        $sort: { startDate: -1 }
      },
      {
        $group: {
          _id: '$userId',
          conversations: {
            $push: {
              summary: '$summary',
              startDate: '$startDate',
              activeMinutes: '$activeMinutes'
            }
          }
        }
      },
      {
        $project: {
          _id: 1,
          conversations: { $slice: ['$conversations', 3] }
        }
      }
    ]);

    // Create lookup map for conversations
    const conversationsMap = {};
    conversations.forEach(conv => {
      conversationsMap[conv._id.toString()] = conv.conversations;
    });

    // Enrich users with their recent conversations
    const enrichedUsers = users.map(user => ({
      userId: user._id,
      name: `${user.firstName} ${user.lastName}`,
      email: user.email,
      username: user.username,
      role: user.role,
      roles: rolesOf(user),
      level: user.level || 1,
      xp: user.xp || 0,
      totalMinutes: user.totalActiveTutoringMinutes || 0,
      weeklyMinutes: user.weeklyActiveTutoringMinutes || 0,
      lastLogin: user.lastLogin,
      createdAt: user.createdAt,
      teacher: user.teacherId ? `${user.teacherId.firstName} ${user.teacherId.lastName}` : null,
      recentConversations: conversationsMap[user._id.toString()] || []
    }));

    res.json({
      users: enrichedUsers,
      totalUsers: enrichedUsers.length,
      timestamp: new Date().toISOString()
    });

  } catch (err) {
    console.error('Error fetching user summaries:', err);
    res.status(500).json({ message: 'Server error fetching user summaries.' });
  }
});

/**
 * @route   GET /api/admin/funnel
 * @desc    Signup-cohort conversion funnel: signup → activation → paid → retained/churn
 * @access  Private (Admin)
 *
 * Cohort basis: users whose `createdAt` falls in [startDate, endDate] (default: the
 * last 90 days; pass ?all=true for all-time). Of that cohort we count how many reached
 * each later lifecycle stage. Every stage is a plain User field — no event pipeline.
 *
 * Query params:
 *   startDate, endDate  ISO dates bounding the signup window (ignored when all=true)
 *   all                 'true' | '1' → ignore the date window, count all signups ever
 *   role                'student' (default) | 'parent' | 'teacher'
 */
router.get('/funnel', isAdmin, async (req, res) => {
  try {
    const VALID_ROLES = ['student', 'parent', 'teacher'];
    const role = VALID_ROLES.includes(req.query.role) ? req.query.role : 'student';

    // --- Resolve the signup-date window (the cohort) ---
    const allTime = req.query.all === 'true' || req.query.all === '1';
    let startDate = null;
    let endDate = null;
    if (!allTime) {
      endDate = req.query.endDate ? new Date(req.query.endDate) : new Date();
      if (isNaN(endDate.getTime())) endDate = new Date();
      startDate = req.query.startDate
        ? new Date(req.query.startDate)
        : new Date(endDate.getTime() - 90 * 24 * 60 * 60 * 1000); // default: last 90 days
      if (isNaN(startDate.getTime())) {
        startDate = new Date(endDate.getTime() - 90 * 24 * 60 * 60 * 1000);
      }
    }

    // Match on the roles the account HOLDS, not the one it is currently viewing.
    // A bare `{ role }` filter drops every multi-role account that has since
    // switched dashboards — a parent-teacher who signed up as a student would
    // silently leave the cohort, deflating the denominator and inflating every
    // downstream conversion rate.
    // Demo accounts and per-session demo clones are not signups.
    const match = withRole(
      {
        ...(allTime ? {} : { createdAt: { $gte: startDate, $lte: endDate } }),
        isDemo: { $ne: true },
        isDemoClone: { $ne: true },
      },
      role
    );

    // --- One aggregation: cohort size + how many reached each stage ---
    // Activation = did real tutoring at least once (totalActiveTutoringMinutes > 0).
    // "Paid"     = ever subscribed (subscriptionStartDate set).
    // "Retained" = ever paid AND still on a paid tier now.
    // "Saw pricing" is auto-set once just after signup, so it tends toward 100% — it's
    // a diagnostic stage, not a real conversion gate. Missing/undefined fields resolve
    // to null/false in these $cond checks, so legacy docs are counted as not-reached.
    const [agg] = await User.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          signups:    { $sum: 1 },
          activated:  { $sum: { $cond: [{ $gt: ['$totalActiveTutoringMinutes', 0] }, 1, 0] } },
          sawPricing: { $sum: { $cond: ['$hasSeenPricing', 1, 0] } },
          everPaid:   { $sum: { $cond: [{ $ne: ['$subscriptionStartDate', null] }, 1, 0] } },
          retained:   {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $ne: ['$subscriptionStartDate', null] },
                    { $ne: ['$subscriptionTier', 'free'] }
                  ]
                },
                1,
                0
              ]
            }
          }
        }
      }
    ]);

    const signups    = agg?.signups    || 0;
    const activated  = agg?.activated  || 0;
    const sawPricing = agg?.sawPricing || 0;
    const everPaid   = agg?.everPaid   || 0;
    const retained   = agg?.retained   || 0;
    const churned    = Math.max(everPaid - retained, 0);

    // Percentage helper — 1 decimal, 0 (not NaN) when the denominator is 0.
    const pct = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);

    const orderedCounts = [
      { stage: 'Signed up', count: signups },
      { stage: 'Activated (did tutoring)', count: activated },
      { stage: 'Saw pricing', count: sawPricing },
      { stage: 'Paid', count: everPaid },
      { stage: 'Retained (still paying)', count: retained }
    ];
    const funnel = orderedCounts.map((s, i) => ({
      stage: s.stage,
      count: s.count,
      pctOfTotal: pct(s.count, signups),
      pctOfPrevious: i === 0 ? null : pct(s.count, orderedCounts[i - 1].count)
    }));

    res.json({
      filters: {
        basis: 'signup-cohort',
        role,
        allTime,
        startDate: startDate ? startDate.toISOString() : null,
        endDate: endDate ? endDate.toISOString() : null
      },
      summary: {
        signups,
        activated,
        sawPricing,
        everPaid,
        retained,
        churned,
        activationRate: pct(activated, signups),
        paidConversionRate: pct(everPaid, signups),
        churnRate: pct(churned, everPaid)
      },
      funnel,
      generatedAt: new Date().toISOString()
    });
  } catch (err) {
    console.error('Error generating funnel report:', err);
    res.status(500).json({ message: 'Server error generating funnel report.' });
  }
});

/**
 * @route   GET /api/admin/reports/student-conversion
 * @desc    Student usage (active, activation, minutes, plan mix) and the
 *          consumer conversion funnel, read from ConversionEvent + User.
 * @access  Private (Admin)
 *
 * Supersedes /funnel for students: that one counts a card trial as "Paid"
 * because subscriptionStartDate is stamped at checkout. Definitions, and why
 * each one is drawn where it is, live in utils/studentUsageReport.js; the
 * report's limits ride along in `caveats`.
 *
 * Query: startDate, endDate (signup window, default last 90 days), all=true.
 */
/**
 * @route   GET /api/admin/reports/drill-usage
 * @desc    Every student who used the Two-Minute Drill in the window: solo rounds (self-reported)
 *          and live Math Facts fluency (server-graded), one row per student, with class and
 *          teacher. utils/drillUsageReport.js — read its caveats before quoting a number.
 * @query   days   - window for activity, default 30, max 3650
 * @query   format - 'csv' downloads a spreadsheet; anything else is JSON
 * @access  Private (Admin). Logged per student read (progress_data — these are education records).
 */
router.get('/reports/drill-usage', isAdmin,
  logRecordAccess('progress_data', 'administrative_function', { getStudentIds: (req) => req.accessedStudentIds, accessType: 'export' }),
  async (req, res) => {
    try {
      const { buildDrillUsageReport, toCsv } = require('../utils/drillUsageReport');
      const report = await buildDrillUsageReport({ days: req.query.days });
      req.accessedStudentIds = report.students.map((s) => s.id);
      if (req.query.format === 'csv') {
        const stamp = report.generatedAt.toISOString().slice(0, 10);
        res.set('Content-Type', 'text/csv; charset=utf-8');
        res.set('Content-Disposition', `attachment; filename="drill-usage-${report.window.days || 'custom'}d-${stamp}.csv"`);
        res.set('Cache-Control', 'no-store');
        return res.send(toCsv(report.students));
      }
      res.set('Cache-Control', 'no-store');
      res.json(report);
    } catch (error) {
      console.error('Drill usage report failed:', error.message);
      res.status(500).json({ message: 'Could not build the drill usage report.' });
    }
  });

router.get('/reports/student-conversion', isAdmin, async (req, res) => {
  try {
    const now = new Date();
    const allTime = req.query.all === 'true' || req.query.all === '1';
    let endDate = req.query.endDate ? new Date(req.query.endDate) : now;
    if (isNaN(endDate.getTime())) endDate = now;
    let startDate = null;
    if (!allTime) {
      startDate = req.query.startDate ? new Date(req.query.startDate) : null;
      if (!startDate || isNaN(startDate.getTime())) {
        startDate = new Date(endDate.getTime() - 90 * 24 * 60 * 60 * 1000);
      }
    }

    const ConversionEvent = require('../models/conversionEvent');
    const { buildStudentUsageReport, REPORT_EVENTS } = require('../utils/studentUsageReport');

    const students = await User.find(anyRole('student'))
      .select('createdAt email username isDemo isDemoClone schoolLicenseId subscriptionTier '
        + 'trialEndsAt hasUsedTrial parentIds totalActiveTutoringMinutes')
      .lean();

    const parentIds = [...new Set(students.flatMap((s) => (s.parentIds || []).map(String)))];
    const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    // A cohort member's events all postdate their signup, so the window's
    // start bounds the event scan without listing the cohort's ids.
    const eventMatch = { event: { $in: REPORT_EVENTS }, userId: { $ne: null } };
    if (startDate) eventMatch.createdAt = { $gte: startDate };

    const [payingParents, activity, events, firstEvent] = await Promise.all([
      parentIds.length
        ? User.find({ _id: { $in: parentIds }, subscriptionTier: 'unlimited' }).select('_id').lean()
        : [],
      Conversation.aggregate([
        { $match: { lastActivity: { $gte: monthAgo } } },
        { $group: { _id: '$userId', last: { $max: '$lastActivity' } } },
      ]),
      ConversionEvent.find(eventMatch).select('event userId context createdAt').lean(),
      ConversionEvent.findOne({}).sort({ createdAt: 1 }).select('createdAt').lean(),
    ]);

    const report = buildStudentUsageReport({
      students,
      payingParentIds: new Set(payingParents.map((p) => String(p._id))),
      lastActivityByUser: new Map(activity.map((a) => [String(a._id), a.last])),
      events,
      earliestEventAt: firstEvent?.createdAt || null,
      startDate,
      endDate,
      now,
    });

    res.json({
      success: true,
      filters: {
        allTime,
        startDate: startDate ? startDate.toISOString() : null,
        endDate: endDate.toISOString(),
      },
      ...report,
      generatedAt: now.toISOString(),
    });
  } catch (err) {
    console.error('Error building student conversion report:', err);
    res.status(500).json({ message: 'Server error building student conversion report.' });
  }
});

/**
 * @route   POST /api/admin/students/:studentId/reset-assessment
 * @desc    Reset a student's placement assessment (admin only)
 * @access  Private (Admin)
 *
 * Allows admin to reset any student's screener so they can retake it.
 * Use cases: After summer break, significant skill regression, incorrect placement
 */
router.post('/students/:studentId/reset-assessment', isAdmin, async (req, res) => {
  try {
    const { studentId } = req.params;
    const adminId = req.user._id;
    const { reason } = req.body; // Optional reason for audit trail

    // Find the student
    const student = await User.findOne({ _id: studentId, ...anyRole('student') });
    if (!student) {
      return res.status(404).json({ message: 'Student not found.' });
    }

    // Store previous assessment data for audit trail
    const previousAssessment = {
      completedDate: student.assessmentDate,
      placement: student.initialPlacement,
      resetDate: new Date(),
      resetBy: adminId,
      resetByRole: 'admin',
      reason: reason || 'Admin requested reset'
    };

    // Add to assessment history if it doesn't exist
    if (!student.learningProfile.assessmentHistory) {
      student.learningProfile.assessmentHistory = [];
    }
    student.learningProfile.assessmentHistory.push(previousAssessment);

    // Reset assessment flags — BOTH homes of each dual field
    // (utils/gradeLevel.js): clearing only the top-level ones left
    // learningProfile.assessmentCompleted true, so growth checks and the
    // student progress card still treated the student as assessed.
    student.assessmentCompleted = false;
    student.assessmentDate = null;
    student.initialPlacement = null;
    if (student.learningProfile) {
      student.learningProfile.assessmentCompleted = false;
      student.learningProfile.assessmentDate = null;
      student.learningProfile.initialPlacement = null;
    }

    // Optional: Clear skill mastery (keeping it for now to preserve learning history)
    // student.skillMastery = new Map();

    await student.save();

    console.log(`[Admin] Assessment reset for student ${studentId} by admin ${adminId}`);

    res.json({
      success: true,
      message: `Assessment reset successfully for ${student.firstName} ${student.lastName}`,
      studentName: `${student.firstName} ${student.lastName}`,
      previousAssessment
    });

  } catch (error) {
    console.error('Error resetting student assessment:', error);
    res.status(500).json({ message: 'Error resetting assessment' });
  }
});

/**
 * @route   DELETE /api/admin/users/:userId
 * @desc    Delete a user account (admin only)
 * @access  Private (Admin)
 */
router.delete('/users/:userId', isAdmin, async (req, res) => {
  try {
    const { userId } = req.params;

    // Prevent admin from deleting themselves
    if (userId === req.user._id.toString()) {
      return res.status(400).json({
        success: false,
        message: 'You cannot delete your own account.'
      });
    }

    // Find the user
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.'
      });
    }

    // Store user info for logging
    const userInfo = `${user.firstName} ${user.lastName} (${user.email}, ${user.role})`;

    // Delete associated data.
    //
    // Both cleanups key on the roles the account HELD, not `user.role` — the
    // dashboard it happened to have open when it was deleted (CLAUDE.md §12).
    // This is the data-integrity direction of the same bug: deleting a teacher
    // who also holds parent, while they were on the parent dashboard, skipped
    // the teacher cleanup entirely and left every one of their students
    // pointing at a teacherId that no longer resolves. Nothing errors — the
    // roster just silently has a dead teacher in it.
    await Promise.all([
      // Delete all conversations
      Conversation.deleteMany({ userId: user._id }),
      // If teacher, remove from students' teacherId
      userHasRole(user, 'teacher') ? User.updateMany(
        { teacherId: user._id },
        { $unset: { teacherId: '' } }
      ) : Promise.resolve(),
      // If parent, unlink from children.
      // $pull from parentIds, not $unset parentId: models/user.js has no
      // `parentId` field (it is `parentIds: [ObjectId]`), so the old $unset
      // matched nothing and the children kept a reference to the deleted
      // parent. Found while fixing the role test on the line above.
      userHasRole(user, 'parent') && user.children?.length > 0 ? User.updateMany(
        { _id: { $in: user.children } },
        { $pull: { parentIds: user._id } }
      ) : Promise.resolve(),
      // Delete the user
      User.findByIdAndDelete(userId)
    ]);

    console.log(`[ADMIN] User deleted by ${req.user.email}: ${userInfo}`);

    res.json({
      success: true,
      message: `User "${userInfo}" has been deleted successfully.`
    });

  } catch (err) {
    console.error('Error deleting user:', err);
    res.status(500).json({
      success: false,
      message: 'Server error deleting user.'
    });
  }
});

// -----------------------------------------------------------------------------
// --- Alpha Testing: Survey Responses ---
// -----------------------------------------------------------------------------

/**
 * @route   GET /api/admin/survey-responses
 * @desc    Get all survey responses from all users for alpha testing analysis
 * @access  Private (Admin)
 */
router.get('/survey-responses', isAdmin, async (req, res) => {
  try {
    const { limit = 100, skip = 0, sortBy = 'submittedAt', order = 'desc' } = req.query;

    // Fetch all users who have submitted survey responses
    const users = await User.find(
      { 'sessionSurveys.responses.0': { $exists: true } },
      'firstName lastName email username role sessionSurveys.responses sessionSurveys.responsesCount'
    ).lean();

    // Flatten all responses with user info
    const allResponses = [];
    for (const user of users) {
      if (user.sessionSurveys && user.sessionSurveys.responses) {
        for (const response of user.sessionSurveys.responses) {
          allResponses.push({
            ...response,
            userId: user._id,
            userEmail: user.email,
            userName: `${user.firstName} ${user.lastName}`,
            userRole: user.role
          });
        }
      }
    }

    // Sort responses
    allResponses.sort((a, b) => {
      const aVal = a[sortBy] || a.submittedAt;
      const bVal = b[sortBy] || b.submittedAt;
      if (order === 'asc') {
        return aVal > bVal ? 1 : -1;
      } else {
        return aVal < bVal ? 1 : -1;
      }
    });

    // Calculate statistics
    const stats = {
      totalResponses: allResponses.length,
      totalUsers: users.length,
      averageRating: 0,
      averageHelpfulness: 0,
      averageDifficulty: 0,
      averageWillingness: 0,
      experienceBreakdown: {},
      ratingDistribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
    };

    let ratingSum = 0, helpfulnessSum = 0, difficultySum = 0, willingnessSum = 0;
    let ratingCount = 0, helpfulnessCount = 0, difficultyCount = 0, willingnessCount = 0;

    for (const response of allResponses) {
      if (response.rating) {
        ratingSum += response.rating;
        ratingCount++;
        stats.ratingDistribution[response.rating]++;
      }
      if (response.helpfulness) {
        helpfulnessSum += response.helpfulness;
        helpfulnessCount++;
      }
      if (response.difficulty) {
        difficultySum += response.difficulty;
        difficultyCount++;
      }
      if (response.willingness !== undefined && response.willingness !== null) {
        willingnessSum += response.willingness;
        willingnessCount++;
      }
      if (response.experience) {
        stats.experienceBreakdown[response.experience] =
          (stats.experienceBreakdown[response.experience] || 0) + 1;
      }
    }

    stats.averageRating = ratingCount > 0 ? (ratingSum / ratingCount).toFixed(2) : 0;
    stats.averageHelpfulness = helpfulnessCount > 0 ? (helpfulnessSum / helpfulnessCount).toFixed(2) : 0;
    stats.averageDifficulty = difficultyCount > 0 ? (difficultySum / difficultyCount).toFixed(2) : 0;
    stats.averageWillingness = willingnessCount > 0 ? (willingnessSum / willingnessCount).toFixed(2) : 0;

    // Pagination
    const paginatedResponses = allResponses.slice(parseInt(skip), parseInt(skip) + parseInt(limit));

    res.json({
      success: true,
      stats,
      responses: paginatedResponses,
      pagination: {
        total: allResponses.length,
        limit: parseInt(limit),
        skip: parseInt(skip),
        hasMore: parseInt(skip) + parseInt(limit) < allResponses.length
      }
    });

  } catch (err) {
    console.error('Error fetching survey responses for admin:', err);
    res.status(500).json({
      success: false,
      message: 'Server error fetching survey responses.'
    });
  }
});

/**
 * @route   GET /api/admin/survey-stats
 * @desc    Get aggregated statistics for survey responses
 * @access  Private (Admin)
 */
router.get('/survey-stats', isAdmin, async (req, res) => {
  try {
    const users = await User.find(
      {},
      'sessionSurveys.responses sessionSurveys.responsesCount tourCompleted tourDismissed'
    ).lean();

    const stats = {
      totalUsers: users.length,
      usersWithResponses: 0,
      totalResponses: 0,
      tourCompletedCount: 0,
      tourDismissedCount: 0,
      averageResponsesPerUser: 0,
      recentResponses: []
    };

    for (const user of users) {
      if (user.tourCompleted) stats.tourCompletedCount++;
      if (user.tourDismissed) stats.tourDismissedCount++;

      if (user.sessionSurveys && user.sessionSurveys.responses && user.sessionSurveys.responses.length > 0) {
        stats.usersWithResponses++;
        stats.totalResponses += user.sessionSurveys.responses.length;
      }
    }

    stats.averageResponsesPerUser = stats.usersWithResponses > 0
      ? (stats.totalResponses / stats.usersWithResponses).toFixed(2)
      : 0;

    res.json({
      success: true,
      stats
    });

  } catch (err) {
    console.error('Error fetching survey stats for admin:', err);
    res.status(500).json({
      success: false,
      message: 'Server error fetching survey statistics.'
    });
  }
});

// =====================================================
// LEARNING CURVE: View any student's skill progression
// =====================================================
router.get('/students/:studentId/learning-curve', isAdmin, requireActiveConsent(), logRecordAccess('progress_data', 'administrative_function'), async (req, res) => {
  try {
    const student = await User.findById(req.params.studentId).lean();
    if (!student) return res.status(404).json({ message: 'Student not found.' });

    const skillsOverview = [];
    for (const [skillId, skillData] of Object.entries(student.skillMastery || {})) {
      const practiceHistory = skillData.practiceHistory || [];
      if (practiceHistory.length === 0) continue;

      const firstTheta = practiceHistory[0]?.theta || 0;
      const currentTheta = skillData.theta || 0;

      skillsOverview.push({
        skillId,
        displayName: skillId.split('-').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' '),
        currentTheta,
        growth: currentTheta - firstTheta,
        practiceCount: practiceHistory.length,
        masteryScore: skillData.masteryScore || 0,
        pillars: skillData.pillars || null,
        status: skillData.status || 'learning',
        lastPracticed: skillData.lastPracticed,
        curveData: practiceHistory.map(e => ({
          timestamp: e.timestamp,
          theta: e.theta || 0,
          standardError: e.standardError || 1.0,
          correct: e.correct,
          problemDifficulty: e.difficulty || 0
        }))
      });
    }

    skillsOverview.sort((a, b) => {
      const dateA = a.lastPracticed ? new Date(a.lastPracticed) : new Date(0);
      const dateB = b.lastPracticed ? new Date(b.lastPracticed) : new Date(0);
      return dateB - dateA;
    });

    res.json({
      success: true,
      student: { id: student._id, name: `${student.firstName} ${student.lastName}`, gradeLevel: student.gradeLevel },
      skills: skillsOverview,
      totalSkillsPracticed: skillsOverview.length
    });
  } catch (error) {
    console.error('Error fetching student learning curve:', error);
    res.status(500).json({ message: 'Error fetching learning curve data' });
  }
});

// CELERATION: Shelved — no real data to track (uncomment to re-enable)
// router.get('/students/:studentId/celeration', ...);

// =====================================================
// PLACEMENT RESULTS: View any student's screener/placement details
// =====================================================
router.get('/students/:studentId/placement-results', isAdmin, requireActiveConsent(), logRecordAccess('assessment_results', 'administrative_function'), async (req, res) => {
  try {
    const student = await User.findById(req.params.studentId).lean();
    if (!student) return res.status(404).json({ message: 'Student not found.' });

    let theta = null, percentile = null;
    if (student.initialPlacement) {
      const match = student.initialPlacement.match(/Theta:\s*([-\d.]+)\s*\((\d+)th percentile\)/);
      if (match) { theta = parseFloat(match[1]); percentile = parseInt(match[2]); }
    }

    const screenerSessions = await ScreenerSession.find({ userId: student._id })
      .sort({ startTime: -1 }).limit(10).lean();

    const growthHistory = student.learningProfile?.growthCheckHistory || [];

    res.json({
      success: true,
      student: {
        id: student._id, name: `${student.firstName} ${student.lastName}`,
        gradeLevel: student.gradeLevel, mathCourse: student.mathCourse,
        teacherId: student.teacherId
      },
      initialPlacement: {
        completed: student.learningProfile?.assessmentCompleted || false,
        date: student.learningProfile?.assessmentDate,
        theta, percentile,
        raw: student.initialPlacement
      },
      screenerSessions: screenerSessions.map(s => ({
        id: s._id,
        type: s.mode || 'starting-point',
        startTime: s.startTime,
        endTime: s.endTime,
        duration: s.endTime && s.startTime ? s.endTime - s.startTime : null,
        questionsAnswered: s.questionCount || 0,
        finalTheta: s.theta,
        standardError: s.standardError,
        completed: !!s.endTime
      })),
      growthHistory: growthHistory.map(g => ({
        date: g.date,
        theta: g.theta,
        previousTheta: g.previousTheta,
        growth: g.thetaChange,
        status: g.growthStatus,
        questionsAnswered: g.questionsAnswered
      }))
    });
  } catch (error) {
    console.error('Error fetching student placement results:', error);
    res.status(500).json({ message: 'Error fetching placement results' });
  }
});

// -----------------------------------------------------------------------------
// --- Waitlist Management Routes ---
// -----------------------------------------------------------------------------

// GET /api/admin/waitlist — list all waitlist signups
router.get('/waitlist', async (req, res) => {
  try {
    const entries = await Waitlist.find({}).sort({ createdAt: -1 }).lean();
    // `e.role` here is Waitlist.role — a single self-declared string on a
    // pre-signup record with no roles[] and no account behind it. Not the
    // User.role/roles[] distinction in CLAUDE.md §12; nothing to sweep.
    const counts = {
      total: entries.length,
      student: entries.filter(e => e.role === 'student').length,
      parent: entries.filter(e => e.role === 'parent').length,
      teacher: entries.filter(e => e.role === 'teacher').length,
      other: entries.filter(e => e.role === 'other').length
    };
    res.json({ success: true, entries, counts });
  } catch (err) {
    console.error('ERROR: Failed to fetch waitlist:', err);
    res.status(500).json({ success: false, message: 'Failed to fetch waitlist entries.' });
  }
});

// DELETE /api/admin/waitlist/:id — remove a single waitlist entry
router.delete('/waitlist/:id', async (req, res) => {
  try {
    const result = await Waitlist.findByIdAndDelete(req.params.id);
    if (!result) {
      return res.status(404).json({ success: false, message: 'Entry not found.' });
    }
    res.json({ success: true, message: 'Waitlist entry removed.' });
  } catch (err) {
    console.error('ERROR: Failed to delete waitlist entry:', err);
    res.status(500).json({ success: false, message: 'Failed to delete entry.' });
  }
});

// -----------------------------------------------------------------------------
// --- Merge Accounts ---
// -----------------------------------------------------------------------------

/**
 * @route   POST /api/admin/merge-accounts
 * @desc    Merge two user accounts into one. The source account's data is
 *          transferred to the target account, then the source is deleted.
 * @access  Private (Admin)
 */
router.post('/merge-accounts', isAdmin, async (req, res) => {
  try {
    const { sourceUserId, targetUserId, conflictResolution = {}, auditNotes } = req.body;

    if (!sourceUserId || !targetUserId) {
      return res.status(400).json({ message: 'Both sourceUserId and targetUserId are required.' });
    }
    if (sourceUserId === targetUserId) {
      return res.status(400).json({ message: 'Cannot merge an account with itself.' });
    }

    const [source, target] = await Promise.all([
      User.findById(sourceUserId),
      User.findById(targetUserId)
    ]);

    if (!source) return res.status(404).json({ message: 'Source user not found.' });
    if (!target) return res.status(404).json({ message: 'Target user not found.' });

    const audit = {
      mergedAt: new Date(),
      mergedBy: req.user._id,
      adminEmail: req.user.email,
      sourceUser: { _id: source._id, email: source.email, name: `${source.firstName} ${source.lastName}`, roles: source.roles || [source.role] },
      targetUser: { _id: target._id, email: target.email, name: `${target.firstName} ${target.lastName}`, roles: target.roles || [target.role] },
      conflictResolution,
      auditNotes: auditNotes || '',
      changes: []
    };

    // 1. Merge roles — union of both accounts' roles
    const sourceRoles = source.roles && source.roles.length > 0 ? source.roles : [source.role];
    const targetRoles = target.roles && target.roles.length > 0 ? target.roles : [target.role];
    const mergedRoles = [...new Set([...targetRoles, ...sourceRoles])];
    if (mergedRoles.join(',') !== targetRoles.join(',')) {
      audit.changes.push(`Roles: [${targetRoles}] → [${mergedRoles}]`);
    }
    target.roles = mergedRoles;
    if (!mergedRoles.includes(target.role)) {
      target.role = mergedRoles[0];
    }

    // 2. Merge XP
    // Moving XP between accounts is not earning it: keep it off this week's
    // leaderboard (models/user.js weekly-XP capture).
    target.$locals.skipWeeklyXp = true;
    const xpStrategy = conflictResolution.xp || 'sum';
    if (xpStrategy === 'sum') {
      const addedXp = source.xp || 0;
      target.xp = (target.xp || 0) + addedXp;
      if (addedXp > 0) audit.changes.push(`XP: added ${addedXp} from source (total: ${target.xp})`);
    } else if (xpStrategy === 'source') {
      target.xp = source.xp || 0;
      audit.changes.push(`XP: replaced with source value ${target.xp}`);
    }
    // 'target' = keep as-is

    // Merge xpHistory arrays
    if (source.xpHistory && source.xpHistory.length > 0) {
      target.xpHistory = [...(target.xpHistory || []), ...source.xpHistory];
      audit.changes.push(`Merged ${source.xpHistory.length} xpHistory entries`);
    }

    // 3. Subscription tier
    const subStrategy = conflictResolution.subscriptionTier || 'highest';
    const tierRank = { free: 0, pack_60: 1, pack_120: 2, unlimited: 3 };
    if (subStrategy === 'highest') {
      const sourceRank = tierRank[source.subscriptionTier] || 0;
      const targetRank = tierRank[target.subscriptionTier] || 0;
      if (sourceRank > targetRank) {
        target.subscriptionTier = source.subscriptionTier;
        target.subscriptionStartDate = source.subscriptionStartDate;
        target.subscriptionEndDate = source.subscriptionEndDate;
        target.stripeCustomerId = source.stripeCustomerId || target.stripeCustomerId;
        target.stripeSubscriptionId = source.stripeSubscriptionId || target.stripeSubscriptionId;
        audit.changes.push(`Subscription: upgraded to ${source.subscriptionTier} from source`);
      }
    } else if (subStrategy === 'source') {
      target.subscriptionTier = source.subscriptionTier;
      audit.changes.push(`Subscription: replaced with source tier ${source.subscriptionTier}`);
    }

    // 4. Merge parent/child relationships
    if (source.children && source.children.length > 0) {
      const existingChildren = (target.children || []).map(id => id.toString());
      const newChildren = source.children.filter(id => !existingChildren.includes(id.toString()));
      if (newChildren.length > 0) {
        target.children = [...(target.children || []), ...newChildren];
        audit.changes.push(`Added ${newChildren.length} children from source`);
      }
    }
    if (source.parentIds && source.parentIds.length > 0) {
      const existingParents = (target.parentIds || []).map(id => id.toString());
      const newParents = source.parentIds.filter(id => !existingParents.includes(id.toString()));
      if (newParents.length > 0) {
        target.parentIds = [...(target.parentIds || []), ...newParents];
        audit.changes.push(`Added ${newParents.length} parent links from source`);
      }
    }

    // 5. Merge tutoring time
    target.totalActiveTutoringMinutes = (target.totalActiveTutoringMinutes || 0) + (source.totalActiveTutoringMinutes || 0);
    target.totalActiveSeconds = (target.totalActiveSeconds || 0) + (source.totalActiveSeconds || 0);

    // 6. Merge skill mastery (take highest mastery per skill)
    const smStrategy = conflictResolution.skillMastery || 'merge';
    if (smStrategy === 'merge' && source.skillMastery) {
      if (!target.skillMastery) target.skillMastery = new Map();
      for (const [storedKey, sourceSkill] of source.skillMastery) {
        // Stored keys are encoded (dots -> "_"); decode to the logical id so the
        // accessors canonicalize and dedup, then write back through the encoder.
        // legacy + unified entries for one concept collapse onto one key.
        const logicalId = decodeMasteryKey(storedKey);
        const targetSkill = getSkillMasteryEntry(target, logicalId);
        if (!targetSkill || (sourceSkill.masteryScore || 0) > (targetSkill.masteryScore || 0)) {
          setSkillMasteryEntry(target, logicalId, sourceSkill);
        }
      }
      audit.changes.push('Merged skill mastery data (kept highest scores)');
    } else if (smStrategy === 'source' && source.skillMastery) {
      target.skillMastery = source.skillMastery;
      audit.changes.push('Replaced skill mastery with source data');
    }

    // 7. Merge badges
    if (source.badges && source.badges.length > 0) {
      const existingBadges = new Set((target.badges || []).map(b => b.badgeId || b.key));
      const newBadges = source.badges.filter(b => !existingBadges.has(b.badgeId || b.key));
      if (newBadges.length > 0) {
        target.badges = [...(target.badges || []), ...newBadges];
        audit.changes.push(`Added ${newBadges.length} badges from source`);
      }
    }

    // 8. Merge streak data (take the best)
    if (source.dailyQuests) {
      if (!target.dailyQuests) target.dailyQuests = {};
      if ((source.dailyQuests.longestStreak || 0) > (target.dailyQuests.longestStreak || 0)) {
        target.dailyQuests.longestStreak = source.dailyQuests.longestStreak;
      }
      target.dailyQuests.totalQuestsCompleted = (target.dailyQuests.totalQuestsCompleted || 0) + (source.dailyQuests.totalQuestsCompleted || 0);
    }

    // 9. Copy over fields that target may be missing
    if (!target.selectedTutorId && source.selectedTutorId) {
      target.selectedTutorId = source.selectedTutorId;
      audit.changes.push('Copied selectedTutorId from source');
    }
    if (!target.selectedAvatarId && source.selectedAvatarId) {
      target.selectedAvatarId = source.selectedAvatarId;
      audit.changes.push('Copied selectedAvatarId from source');
    }
    if (!target.gradeLevel && source.gradeLevel) target.gradeLevel = source.gradeLevel;
    if (!target.mathCourse && source.mathCourse) target.mathCourse = source.mathCourse;

    // 10. Copy OAuth IDs if target doesn't have them
    if (!target.googleId && source.googleId) {
      target.googleId = source.googleId;
      audit.changes.push('Linked Google OAuth from source');
    }
    if (!target.microsoftId && source.microsoftId) {
      target.microsoftId = source.microsoftId;
      audit.changes.push('Linked Microsoft OAuth from source');
    }
    if (!target.cleverId && source.cleverId) {
      target.cleverId = source.cleverId;
      audit.changes.push('Linked Clever OAuth from source');
    }

    // 11. Update all references in other users pointing to source → target
    const [teacherUpdates, parentUpdates, childUpdates] = await Promise.all([
      User.updateMany({ teacherId: source._id }, { teacherId: target._id }),
      User.updateMany({ parentIds: source._id }, { $addToSet: { parentIds: target._id }, $pull: { parentIds: source._id } }),
      User.updateMany({ children: source._id }, { $addToSet: { children: target._id }, $pull: { children: source._id } })
    ]);
    const relUpdates = teacherUpdates.modifiedCount + parentUpdates.modifiedCount + childUpdates.modifiedCount;
    if (relUpdates > 0) audit.changes.push(`Updated ${relUpdates} relationship references`);

    // 12. Transfer conversations
    const convResult = await Conversation.updateMany({ userId: source._id }, { userId: target._id });
    if (convResult.modifiedCount > 0) {
      audit.changes.push(`Transferred ${convResult.modifiedCount} conversations`);
    }

    // 13. Transfer enrollment code usage references
    await EnrollmentCode.updateMany(
      { 'usedBy.userId': source._id },
      { $set: { 'usedBy.$.userId': target._id } }
    );

    // Save target with merged data
    await target.save();

    // Delete source account
    await User.findByIdAndDelete(source._id);
    audit.changes.push(`Deleted source account ${source.email}`);

    console.log(`[ADMIN] Account merge: ${source.email} → ${target.email} by ${req.user.email}. Changes: ${audit.changes.join('; ')}`);

    res.json({
      success: true,
      message: `Successfully merged ${source.firstName} ${source.lastName} (${source.email}) into ${target.firstName} ${target.lastName} (${target.email}).`,
      mergedUser: {
        _id: target._id,
        firstName: target.firstName,
        lastName: target.lastName,
        email: target.email,
        roles: target.roles,
        xp: target.xp
      },
      deletedUser: {
        _id: source._id,
        firstName: source.firstName,
        lastName: source.lastName,
        email: source.email
      },
      audit
    });
  } catch (err) {
    console.error('Error merging accounts:', err);
    res.status(500).json({ message: 'Server error merging accounts.' });
  }
});

// -----------------------------------------------------------------------------
// --- Teacher → Class → Student Drill-Down ---
// -----------------------------------------------------------------------------
// Lets admins drill into any teacher's classes with usage aggregates. The
// teacher-side equivalents live in routes/teacher.js (GET /api/teacher/classes
// and GET /api/teacher/classes/:codeId/students); these mirror them scoped by
// the requested teacherId so the existing client formatters still work.

// Mirror of the client getStudentStatus in public/js/teacher-dashboard.js so the
// admin and teacher dashboards label students identically. Backend returns the
// resolved status string; the frontend maps it onto the .status-pill class set.
function resolveStudentStatus(student) {
  const lastLogin = student.lastLogin ? new Date(student.lastLogin) : null;
  const daysSinceLogin = lastLogin
    ? (Date.now() - lastLogin.getTime()) / (1000 * 60 * 60 * 24)
    : Infinity;
  if (daysSinceLogin > 7) return 'inactive';
  const weeklyMinutes = getEffectiveWeeklyMinutes(student);
  if (weeklyMinutes < 10 && daysSinceLogin <= 7) return 'struggling';
  return 'active';
}

/**
 * @route   GET /api/admin/teachers/:teacherId/classes
 * @desc    Get a teacher's classes with aggregate usage in the last 7 days.
 * @access  Private (Admin)
 */
router.get('/teachers/:teacherId/classes', isAdmin, async (req, res) => {
  try {
    const { teacherId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(teacherId)) {
      return res.status(400).json({ message: 'Invalid teacherId.' });
    }

    const teacher = await User.findById(teacherId).select('firstName lastName email role roles').lean();
    if (!teacher) {
      return res.status(404).json({ message: 'Teacher not found.' });
    }
    const teacherRoles = teacher.roles && teacher.roles.length ? teacher.roles : [teacher.role];
    if (!teacherRoles.includes('teacher')) {
      return res.status(400).json({ message: 'User is not a teacher.' });
    }

    const codes = await EnrollmentCode.find({ teacherId })
      .select('code className description gradeLevel mathCourse isActive expiresAt enrolledStudents createdAt')
      .sort({ createdAt: -1 })
      .lean();

    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    // Pre-aggregate Conversation stats per student across all of this teacher's
    // enrolled students in one pass, then bucket per class. One round-trip
    // beats N (codes × Conversation.aggregate) calls for teachers with many
    // classes.
    const allStudentIds = [...new Set(
      codes.flatMap(c => c.enrolledStudents.map(e => e.studentId?.toString()).filter(Boolean))
    )];

    const studentAggMap = new Map();
    if (allStudentIds.length > 0) {
      const objectIds = allStudentIds.map(id => new mongoose.Types.ObjectId(id));
      const agg = await Conversation.aggregate([
        { $match: { userId: { $in: objectIds } } },
        { $group: {
            _id: '$userId',
            totalMinutes: { $sum: { $ifNull: ['$activeMinutes', 0] } },
            weeklyMinutes: {
              $sum: {
                $cond: [
                  { $gte: ['$lastActivity', sevenDaysAgo] },
                  { $ifNull: ['$activeMinutes', 0] },
                  0
                ]
              }
            },
            problemsSolved: { $sum: { $ifNull: ['$problemsCorrect', 0] } },
            lastActivityAt: { $max: '$lastActivity' },
            activeThisWeek: {
              $max: { $cond: [{ $gte: ['$lastActivity', sevenDaysAgo] }, 1, 0] }
            }
        }}
      ]);
      for (const row of agg) {
        studentAggMap.set(row._id.toString(), row);
      }
    }

    const classes = codes.map(c => {
      const studentIds = c.enrolledStudents.map(e => e.studentId?.toString()).filter(Boolean);
      let weeklyActiveStudents = 0;
      let weeklyMinutes = 0;
      let totalMinutes = 0;
      let problemsSolved = 0;
      let lastActivityAt = null;
      for (const sid of studentIds) {
        const a = studentAggMap.get(sid);
        if (!a) continue;
        if (a.activeThisWeek) weeklyActiveStudents++;
        weeklyMinutes += a.weeklyMinutes || 0;
        totalMinutes += a.totalMinutes || 0;
        problemsSolved += a.problemsSolved || 0;
        if (a.lastActivityAt && (!lastActivityAt || a.lastActivityAt > lastActivityAt)) {
          lastActivityAt = a.lastActivityAt;
        }
      }
      return {
        _id: c._id,
        className: c.className,
        code: c.code,
        gradeLevel: c.gradeLevel,
        mathCourse: c.mathCourse,
        isActive: c.isActive,
        createdAt: c.createdAt,
        studentCount: studentIds.length,
        usage: {
          weeklyActiveStudents,
          weeklyMinutes,
          totalMinutes,
          problemsSolved,
          lastActivityAt
        }
      };
    });

    res.json({
      success: true,
      teacher: {
        _id: teacher._id,
        firstName: teacher.firstName,
        lastName: teacher.lastName,
        email: teacher.email
      },
      classes
    });
  } catch (err) {
    console.error('Error fetching teacher classes for admin:', err);
    res.status(500).json({ message: 'Server error fetching teacher classes.' });
  }
});

/**
 * @route   GET /api/admin/classes/:classId/students
 * @desc    Get the students enrolled in a class with per-student usage.
 * @access  Private (Admin)
 */
router.get('/classes/:classId/students', isAdmin, async (req, res) => {
  try {
    const { classId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(classId)) {
      return res.status(400).json({ message: 'Invalid classId.' });
    }

    const code = await EnrollmentCode.findById(classId).lean();
    if (!code) {
      return res.status(404).json({ message: 'Class not found.' });
    }

    // Sanity check: a class without a teacher would mean orphaned data; surface
    // it loudly rather than silently returning a partial response.
    if (!code.teacherId) {
      return res.status(409).json({ message: 'Class is not attached to a teacher.' });
    }

    const teacher = await User.findById(code.teacherId).select('firstName lastName').lean();

    const studentIds = code.enrolledStudents.map(e => e.studentId).filter(Boolean);
    const students = studentIds.length > 0
      ? await User.find({ _id: { $in: studentIds } })
          .select('firstName lastName username email gradeLevel mathCourse level xp lastLogin totalActiveTutoringMinutes weeklyActiveTutoringMinutes weeklyActiveSeconds lastWeeklyReset')
          .lean()
      : [];

    const enriched = students.map(s => ({
      _id: s._id,
      firstName: s.firstName,
      lastName: s.lastName,
      username: s.username,
      email: s.email,
      gradeLevel: s.gradeLevel,
      mathCourse: s.mathCourse,
      level: s.level || 0,
      xp: s.xp || 0,
      lastLogin: s.lastLogin,
      weeklyMinutes: getEffectiveWeeklyMinutes(s),
      totalMinutes: s.totalActiveTutoringMinutes || 0,
      status: resolveStudentStatus(s)
    }));

    res.json({
      success: true,
      class: {
        _id: code._id,
        className: code.className,
        code: code.code,
        teacherId: code.teacherId,
        teacherName: teacher ? `${teacher.firstName || ''} ${teacher.lastName || ''}`.trim() : null
      },
      students: enriched
    });
  } catch (err) {
    console.error('Error fetching class students for admin:', err);
    res.status(500).json({ message: 'Server error fetching class students.' });
  }
});

// =====================================================
// IMPACT REPORT: cohort-level efficacy evidence for a school or roster
// =====================================================
/**
 * @route   GET /api/admin/impact-report
 * @desc    Aggregate growth-check history into the evidence a school buyer
 *          asks for: how much did this cohort gain, how many students is that
 *          actually measured on, and how much did they use the product.
 * @access  Private (Admin)
 *
 * Scope (first one supplied wins):
 *   ?licenseId=<id>   students under a school license  — the renewal artifact
 *   ?teacherId=<id>   one teacher's roster             — the pilot artifact
 *   ?domain=<d>       students whose email is on a domain — how the founding
 *                     school (no license record; granted by email domain via
 *                     FOUNDING_SCHOOL_DOMAINS) gets its quarterly report
 *   (none)            every student on the platform
 *
 * The computation lives in utils/impactReport.js; this route only resolves the
 * cohort. It returns students with NO growth checks in the cohort on purpose —
 * the participation rate is part of the evidence, and dropping them would turn
 * a 20%-participation pilot into a headline that reads like a whole school.
 */
router.get('/impact-report', isAdmin, async (req, res) => {
  try {
    const { licenseId, teacherId, domain } = req.query;

    let scope = 'all';
    let scopeName = null;
    let filter = {};

    if (licenseId) {
      if (!mongoose.Types.ObjectId.isValid(licenseId)) {
        return res.status(400).json({ message: 'Invalid licenseId.' });
      }
      const license = await SchoolLicense.findById(licenseId).lean();
      if (!license) return res.status(404).json({ message: 'School license not found.' });
      scope = 'license';
      scopeName = license.schoolName;
      filter.schoolLicenseId = license._id;
    } else if (teacherId) {
      if (!mongoose.Types.ObjectId.isValid(teacherId)) {
        return res.status(400).json({ message: 'Invalid teacherId.' });
      }
      const teacher = await User.findById(teacherId).select('firstName lastName').lean();
      if (!teacher) return res.status(404).json({ message: 'Teacher not found.' });
      scope = 'teacher';
      scopeName = `${teacher.firstName || ''} ${teacher.lastName || ''}`.trim() || null;
      filter.teacherId = teacher._id;
    } else if (domain) {
      const d = String(domain).trim().toLowerCase();
      if (!/^[a-z0-9.-]{3,253}$/.test(d) || !d.includes('.')) {
        return res.status(400).json({ message: 'Invalid domain.' });
      }
      scope = 'domain';
      scopeName = d;
      filter = emailDomainFilter(d);
    }

    // Students by the roles they HOLD — a bare { role: 'student' } would drop
    // any multi-role account that has since switched dashboards.
    const students = await User.find(withRole(filter, 'student'))
      .select('gradeLevel totalActiveTutoringMinutes learningProfile.growthCheckHistory')
      .lean();

    const report = buildImpactReport(students, { scope, scopeName });
    res.json({ success: true, ...report });
  } catch (err) {
    console.error('Error building impact report:', err);
    res.status(500).json({ message: 'Server error building impact report.' });
  }
});

// =====================================================
// SCHOOL SIGNALS: which schools have enough teacher density to sell into
// =====================================================
/**
 * @route   GET /api/admin/school-signals
 * @desc    Rank inferred schools by active-teacher density — the pipeline the
 *          free teacher tier is supposed to be generating.
 * @access  Private (Admin)
 *
 * Schools are clustered from teacher email domains because `schoolLicenseId`,
 * the only school affiliation an account carries, is set when a license is
 * bought — it identifies customers, never prospects. See utils/schoolSignal.js
 * for what that proxy can and cannot tell you; its limits ride along in
 * `caveats`.
 *
 * ?readyOnly=true  returns only clusters over the outreach threshold.
 */
router.get('/school-signals', isAdmin, async (req, res) => {
  try {
    const [teachers, students] = await Promise.all([
      User.find(anyRole('teacher'))
        .select('email lastLogin schoolLicenseId')
        .lean(),
      User.find(anyRole('student'))
        .select('teacherId totalActiveTutoringMinutes')
        .lean(),
    ]);

    const signals = buildSchoolSignals(teachers, students);
    const readyOnly = req.query.readyOnly === 'true' || req.query.readyOnly === '1';
    const clusters = readyOnly
      ? signals.clusters.filter((c) => c.readyForOutreach)
      : signals.clusters;

    res.json({
      success: true,
      ...signals,
      clusters,
      totals: {
        teachersConsidered: teachers.length,
        schoolsInferred: signals.clusters.length,
        readyForOutreach: signals.clusters.filter((c) => c.readyForOutreach).length,
      },
    });
  } catch (err) {
    console.error('Error building school signals:', err);
    res.status(500).json({ message: 'Server error building school signals.' });
  }
});

// =====================================================
// DORMANCY SUMMARY: the retention baseline, as a number on the dashboard
// =====================================================
/**
 * @route   GET /api/admin/dormancy-summary
 * @desc    How many engaged students have gone dormant — the count the
 *          reactivation campaign (scripts/reactivationCampaign.js) would act
 *          on, computed from the same filter (utils/dormancy.js) so the
 *          dashboard number and the campaign's reach can never disagree.
 * @access  Private (Admin)
 *
 * Aggregate-only by design: counts and buckets, never per-student rows, so the
 * endpoint carries no student PII. The actual send-list stays with the script.
 */
router.get('/dormancy-summary', isAdmin, async (req, res) => {
  try {
    const students = await User.find(engagedDormantFilter())
      .select('lastLogin parentIds lastReactivationAt')
      .lean();

    res.json({ success: true, ...summarizeDormancy(students) });
  } catch (err) {
    console.error('Error building dormancy summary:', err);
    res.status(500).json({ message: 'Server error building dormancy summary.' });
  }
});

/**
 * @route   GET /api/admin/item-disputes
 * @desc    Bank items whose stored key the tutor has disputed after solving
 *          the question itself (<KEY_DISPUTE>, recorded in routes/chat.js).
 *          Grouped by item, open first. A dispute is a candidate for human
 *          review of the key — nothing here changes an item automatically.
 * @access  Private (Admin)
 */
router.get('/item-disputes', isAdmin, async (req, res) => {
  try {
    const ItemKeyDispute = require('../models/itemKeyDispute');
    const Problem = require('../models/problem');
    const status = ['open', 'confirmed', 'dismissed'].includes(req.query.status) ? req.query.status : 'open';
    const disputes = await ItemKeyDispute.find({ status }).sort({ createdAt: -1 }).limit(500).lean();
    const byItem = new Map();
    for (const d of disputes) {
      if (!byItem.has(d.problemId)) byItem.set(d.problemId, { problemId: d.problemId, count: 0, tutorAnswers: {}, storedKey: d.storedKey, latest: d.createdAt, disputes: [] });
      const g = byItem.get(d.problemId);
      g.count += 1;
      if (d.tutorAnswer) g.tutorAnswers[d.tutorAnswer] = (g.tutorAnswers[d.tutorAnswer] || 0) + 1;
      g.disputes.push({ id: d._id, at: d.createdAt, studentAnswer: d.studentAnswer, tutorAnswer: d.tutorAnswer, position: d.position, conversationId: d.conversationId });
    }
    const ids = [...byItem.keys()];
    const problems = ids.length
      ? await Problem.find({ problemId: { $in: ids } }).select('problemId prompt correctOption skillId source isActive').lean()
      : [];
    const promptById = {};
    problems.forEach((p) => { promptById[p.problemId] = p; });
    const items = [...byItem.values()]
      .map((g) => ({ ...g, item: promptById[g.problemId] || null }))
      .sort((a, b) => b.count - a.count || new Date(b.latest) - new Date(a.latest));
    res.json({ status, items, total: disputes.length });
  } catch (err) {
    console.error('[Admin] item-disputes error:', err.message);
    res.status(500).json({ message: 'Could not load item disputes.' });
  }
});

module.exports = router;
