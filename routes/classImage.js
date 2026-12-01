// routes/classImage.js
// A class's picture. Mounted at /api/class-image (authenticated).
//
// The image is normalized on the way in — decoded by sharp, auto-rotated, cropped to a
// 512px square and re-encoded as WebP — so what is stored is always a small image we
// produced ourselves, never the uploaded bytes (no EXIF, no oversized files, and a
// non-image fails to decode and is refused). The result is ~10–40 KB and lives on the
// class document itself (select:false), which keeps it out of the upload-retention sweep
// and independent of whether object storage is configured.

const express = require('express');
const multer = require('multer');
const sharp = require('sharp');
const mongoose = require('mongoose');
const router = express.Router();
const EnrollmentCode = require('../models/enrollmentCode');
const { userHasRole } = require('../utils/roleQuery');
const { classLook } = require('../utils/classDetails');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });

const isOwnerOrAdmin = (user, cls) =>
  userHasRole(user, 'admin') || (userHasRole(user, 'teacher') && String(cls.teacherId) === String(user._id));

const validId = (req, res, next) =>
  (mongoose.Types.ObjectId.isValid(req.params.classId) ? next() : res.status(404).json({ message: 'Class not found.' }));

// GET — the teacher who owns the class, an admin, or a student enrolled in it.
router.get('/:classId', validId, async (req, res) => {
  try {
    const cls = await EnrollmentCode.findById(req.params.classId, 'teacherId enrolledStudents.studentId +image.data image.contentType').lean();
    if (!cls || !cls.image || !cls.image.data) return res.status(404).json({ message: 'No image.' });
    const enrolled = (cls.enrolledStudents || []).some((e) => String(e.studentId) === String(req.user._id));
    if (!enrolled && !isOwnerOrAdmin(req.user, cls)) return res.status(404).json({ message: 'No image.' });
    const data = Buffer.isBuffer(cls.image.data) ? cls.image.data : Buffer.from(cls.image.data.buffer || cls.image.data);
    res.set('Content-Type', cls.image.contentType || 'image/webp');
    res.set('Cache-Control', 'private, max-age=86400'); // the URL carries ?v=<updatedAt>
    res.set('X-Content-Type-Options', 'nosniff');
    res.send(data);
  } catch (err) {
    console.error('Error serving class image:', err);
    res.status(500).json({ message: 'Server error loading class image.' });
  }
});

// POST — set or replace the image (multipart field "image").
router.post('/:classId', validId, (req, res, next) => {
  upload.single('image')(req, res, (err) => {
    if (!err) return next();
    const tooBig = err.code === 'LIMIT_FILE_SIZE';
    res.status(tooBig ? 413 : 400).json({ message: tooBig ? 'That image is too large (8 MB max).' : 'Could not read the upload.' });
  });
}, async (req, res) => {
  try {
    const cls = await EnrollmentCode.findById(req.params.classId);
    if (!cls || !isOwnerOrAdmin(req.user, cls)) return res.status(404).json({ message: 'Class not found.' });
    if (!req.file) return res.status(400).json({ message: 'No image uploaded.' });

    let webp;
    try {
      webp = await sharp(req.file.buffer, { limitInputPixels: 50e6 })
        .rotate()
        .resize(512, 512, { fit: 'cover' })
        .webp({ quality: 82 })
        .toBuffer();
    } catch (_) {
      return res.status(400).json({ message: 'That file is not an image we can read. Try a JPG or PNG.' });
    }

    cls.image = { data: webp, contentType: 'image/webp', updatedAt: new Date() };
    await cls.save();
    res.json({ success: true, ...classLook(cls) });
  } catch (err) {
    console.error('Error saving class image:', err);
    res.status(500).json({ message: 'Server error saving class image.' });
  }
});

// DELETE — remove the image (the class falls back to its color).
router.delete('/:classId', validId, async (req, res) => {
  try {
    const cls = await EnrollmentCode.findById(req.params.classId, 'teacherId');
    if (!cls || !isOwnerOrAdmin(req.user, cls)) return res.status(404).json({ message: 'Class not found.' });
    await EnrollmentCode.updateOne({ _id: cls._id }, { $unset: { image: 1 } });
    res.json({ success: true, imageUrl: null });
  } catch (err) {
    console.error('Error removing class image:', err);
    res.status(500).json({ message: 'Server error removing class image.' });
  }
});

module.exports = router;
