import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { auditController } from '../controllers/audit.controller';
import { authMiddleware } from '../middleware/authMiddleware';
import { rbacMiddleware } from '../middleware/rbacMiddleware';

const router = Router();

// Apply authentication to all audit routes
router.use(authMiddleware.protect);

// Correlation trail + append-only corrections. Declared before the generic
// audit routes (and well before any catch-all) so `/correlation/:id` and
// `/entries/:id/correction` can never be swallowed by them.
router.get('/correlation/:correlationId', auditController.getCorrelationTrail);
router.post(
  '/entries/:id/correction',
  rbacMiddleware([UserRole.ADMIN]),
  auditController.recordCorrection
);

// Audit log endpoints
router.post('/log', auditController.createLog);
router.get('/logs', auditController.getLogs);
router.get('/trail/:entityType/:entityId', auditController.getEntityTrail);
router.get('/stats', auditController.getStats);
router.post('/compliance', auditController.logComplianceAction);

export default router;
