const express = require('express');
const router = express.Router();
const { getAllExperiences, getMyExperiences, createExperience } = require('../controllers/experienceController');
const { protect } = require('../middleware/authMiddleware');

router.get('/', getAllExperiences);
router.get('/my', protect, getMyExperiences);
router.post('/new', protect, createExperience);

module.exports = router;