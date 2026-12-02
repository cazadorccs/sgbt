const express = require('express');
const router = express.Router();
const c = require('../controllers/fingerprint.controller');
const { requireRole } = require('../middleware/auth.middleware');

router.post('/fingerprint/enroll', requireRole('supervisor','admin','director'), c.enroll);
router.post('/fingerprint/verify', requireRole('operator','distributor','supervisor','admin','director'), c.verify);

module.exports = router;