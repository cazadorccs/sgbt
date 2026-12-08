const express = require('express');
const router = express.Router();
const c = require('../controllers/fingerprint.controller');
const { requireRole } = require('../middleware/auth.middleware');

// Enrolamiento y verificacion administrativa existentes
router.post('/fingerprint/enroll', requireRole('supervisor','admin','director'), c.enroll);
router.post('/fingerprint/verify', requireRole('operator','distributor','supervisor','admin','director'), c.verify);

// Nueva modalidad del puesto de despacho: identificar por huella y aprobar/descontar
router.post('/fingerprint/identify', requireRole('operator', 'distributor'), c.identify);
router.post('/fingerprint/deliver', requireRole('operator', 'distributor'), c.deliverByIdentity);

module.exports = router;
