const express = require('express');
const multer = require('multer');
const { uploadFiles } = require('../controllers/uploadController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB max per file
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      const err = new Error('Only JPG, PNG, WEBP images and PDF invoices are allowed');
      err.statusCode = 400;
      cb(err, false);
    }
  },
});

router.post('/', protect, upload.array('files', 5), uploadFiles);

module.exports = router;
