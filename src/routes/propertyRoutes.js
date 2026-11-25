const express = require('express');
const {
  createProperty,
  getProperties,
  getPropertyById,
  updateProperty,
  addCalendarFeed,
  syncPropertyNow,
  removeCalendarFeed,
} = require('../controllers/propertyController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

router.use(protect);

router.route('/').post(createProperty).get(getProperties);
router.route('/:id').get(getPropertyById).patch(updateProperty);
router.post('/:id/feeds', addCalendarFeed);
router.delete('/:id/feeds/:feedId', removeCalendarFeed);
router.post('/:id/sync-now', syncPropertyNow);

module.exports = router;