// backend/routes/simulation.routes.js
// Rutas de simulación interactiva dual (Beneficiario / Mesa de Despacho)

const express = require('express');
const router = express.Router();
const controller = require('../controllers/simulation.controller');
const { requireRole } = require('../middleware/auth.middleware');

router.get('/simulation/workers', requireRole('admin', 'director', 'supervisor'), controller.getSimulationWorkers);
router.post('/simulation/dispatch-step', requireRole('admin', 'director', 'supervisor'), controller.dispatchStep);
router.post('/simulation/reset', requireRole('admin', 'director', 'supervisor'), controller.resetSimulation100);

module.exports = router;

