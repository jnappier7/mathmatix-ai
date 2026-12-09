// utils/classDetails.js
// The editable details of a class (an EnrollmentCode), shared by the two routes that can
// change one — the teacher's own PATCH /api/teacher/classes/:codeId and the admin's
// PATCH /api/admin/enrollment-codes/:codeId — so the two cannot drift on caps or rules.

const User = require('../models/user');
const EnrollmentCode = require('../models/enrollmentCode');

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const optionalText = (v, max) => String(v).trim().slice(0, max) || undefined;

/**
 * Apply the plain detail fields from a request body onto a class document.
 * Absent keys are left alone; an empty string CLEARS an optional field; junk
 * (wrong type, malformed color) is ignored rather than saved. A blank name is
 * never saved — a class always has one.
 */
function applyClassDetails(cls, body = {}) {
  const { className, period, gradeLevel, mathCourse, description, color } = body;
  if (typeof className === 'string' && className.trim()) cls.className = className.trim().slice(0, 100);
  if (typeof period === 'string') cls.period = optionalText(period, 20);
  // gradeLevel / mathCourse are only defaults stamped on students as they join —
  // editing them does not touch anyone already enrolled.
  if (typeof gradeLevel === 'string') cls.gradeLevel = optionalText(gradeLevel, 40);
  if (typeof mathCourse === 'string') cls.mathCourse = optionalText(mathCourse, 60);
  if (typeof description === 'string') cls.description = optionalText(description, 200);
  if (color === '' || color === null) cls.color = undefined;
  else if (typeof color === 'string' && HEX_COLOR.test(color.trim())) cls.color = color.trim().toLowerCase();
}

/**
 * How a class looks: its accent color and, if one was uploaded, the URL of its
 * image. The image bytes live on the document (select:false) and are served by
 * routes/classImage.js; `v` busts the browser cache when the image is replaced.
 */
function classLook(c) {
  const at = c && c.image && c.image.updatedAt;
  return {
    color: (c && c.color) || null,
    imageUrl: at ? `/api/class-image/${c._id}?v=${new Date(at).getTime()}` : null,
  };
}

/**
 * Hand a class to another teacher. The class moves, and so does each enrolled
 * student's primary teacher (user.teacherId) — but only for students who were
 * pointing at the OLD teacher and are in none of that teacher's other classes.
 * A student who still sits in another of the old teacher's classes stays theirs.
 * Mutates `cls` (caller saves). Returns { movedStudents }.
 */
async function reassignClassTeacher(cls, newTeacherId) {
  const oldTeacherId = cls.teacherId;
  cls.teacherId = newTeacherId;
  const studentIds = (cls.enrolledStudents || []).map((e) => e.studentId).filter(Boolean);
  if (!studentIds.length || String(oldTeacherId) === String(newTeacherId)) return { movedStudents: 0 };

  const stillWithOld = await EnrollmentCode.find(
    { teacherId: oldTeacherId, _id: { $ne: cls._id }, 'enrolledStudents.studentId': { $in: studentIds } },
    'enrolledStudents.studentId'
  ).lean();
  const keep = new Set(stillWithOld.flatMap((c) => c.enrolledStudents.map((e) => String(e.studentId))));
  const move = studentIds.filter((id) => !keep.has(String(id)));
  if (!move.length) return { movedStudents: 0 };

  const r = await User.updateMany(
    { _id: { $in: move }, $or: [{ teacherId: oldTeacherId }, { teacherId: null }, { teacherId: { $exists: false } }] },
    { $set: { teacherId: newTeacherId } }
  );
  return { movedStudents: r.modifiedCount || 0 };
}

module.exports = { applyClassDetails, classLook, reassignClassTeacher, HEX_COLOR };
