const getCloudinary = require('../config/cloudinary');

// @desc    Upload single or multiple claim evidence files (images or PDF)
// @route   POST /api/v1/upload
// @access  Private
const uploadFiles = async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).json({ success: false, message: 'No files provided' });
    }

    if (
      !process.env.CLOUDINARY_CLOUD_NAME?.trim() ||
      !process.env.CLOUDINARY_API_KEY?.trim() ||
      !process.env.CLOUDINARY_API_SECRET?.trim()
    ) {
      return res.status(500).json({
        success: false,
        message: 'Cloudinary upload service is not configured',
      });
    }

    const cloudinary = getCloudinary();

    const uploadToCloudinary = (file) => {
      return new Promise((resolve, reject) => {
        const isPdf = file.mimetype === 'application/pdf';
        const cleanName = (file.originalname || 'file')
          .replace(/\.[^/.]+$/, '')
          .replace(/[^a-zA-Z0-9_-]/g, '_') || 'upload';

        const stream = cloudinary.uploader.upload_stream(
          {
            folder: 'stayshield/claims',
            resource_type: isPdf ? 'raw' : 'image',
            public_id: `${Date.now()}-${cleanName}${isPdf ? '.pdf' : ''}`,
          },
          (error, result) => {
            if (error) return reject(error);
            resolve({
              url: result.secure_url,
              originalName: file.originalname,
              fileType: isPdf ? 'pdf' : 'image',
            });
          }
        );

        stream.end(file.buffer);
      });
    };

    const uploaded = await Promise.all(req.files.map(uploadToCloudinary));

    return res.status(200).json({
      success: true,
      message: 'Files uploaded successfully',
      data: uploaded,
    });
  } catch (error) {
    console.error('CLOUDINARY UPLOAD ERROR:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Cloudinary upload failed',
    });
  }
};

module.exports = { uploadFiles };
