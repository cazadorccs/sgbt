// backend/routes/payroll.routes.js
const express = require('express');
const router = express.Router();
const payrollController = require('../controllers/payroll.controller');
const { requireRole } = require('../middleware/auth.middleware');

// Ingesta por webhook institucional validado por firma HMAC SHA-256
router.post('/payroll/webhook', payrollController.handleWebhook);

// Ingesta masiva manual y bajas de personal (Exclusivo Administrador General / Director)
router.get('/payroll/enrollment-stats', requireRole('admin', 'director', 'supervisor', 'auditor'), payrollController.getEnrollmentStats);
router.post('/payroll/audit-duplicates', requireRole('admin', 'director'), payrollController.auditDuplicatesEndpoint);
router.post('/admin/workers/audit-duplicates', requireRole('admin', 'director'), payrollController.auditDuplicatesEndpoint);
router.post('/payroll/batch-import', requireRole('admin', 'director'), payrollController.handleBatchImport);
router.post('/admin/workers/batch', requireRole('admin', 'director'), payrollController.handleBatchImport);

// Automatización de archivo raíz (bd-dic.xlsx / bd.xlsx): auditoría anti-duplicidad e importación
router.post('/payroll/root-file/audit', requireRole('admin', 'director'), payrollController.auditRootFileEndpoint);
router.post('/payroll/root-file/import', requireRole('admin', 'director'), payrollController.importRootFileEndpoint);

router.post('/payroll/employees/:id/terminate', requireRole('admin', 'director'), payrollController.terminateEmployee);

module.exports = router;
