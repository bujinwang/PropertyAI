import { Router } from 'express';
import MaintenanceController from '../controllers/maintenanceController';
import { maintenanceTriageController } from '../controllers/maintenanceTriage.controller';
import { authMiddleware } from '../middleware/authMiddleware';

const router = Router();

router.get('/', authMiddleware.protect, MaintenanceController.getAllMaintenanceRequests);
router.post('/', authMiddleware.protect, MaintenanceController.createMaintenanceRequest);
router.get(
  '/:id',
  authMiddleware.protect,
  MaintenanceController.getMaintenanceRequestById
);
router.put(
  '/:id',
  authMiddleware.protect,
  MaintenanceController.updateMaintenanceRequest
);
router.delete(
  '/:id',
  authMiddleware.protect,
  MaintenanceController.deleteMaintenanceRequest
);

router.post(
  '/assign-vendor',
  authMiddleware.protect,
  authMiddleware.checkRole(['ADMIN', 'PROPERTY_MANAGER']),
  MaintenanceController.assignVendorToWorkOrder
);

// Triage endpoints. Role and rental tenancy are enforced in the controller
// because ownership lives on the rental row, not in the JWT. A resident may read
// their own request through the main routes but not the operator's vendor bench.
router.get('/:id/triage', authMiddleware.protect, maintenanceTriageController.getTriage);
router.post('/:id/triage', authMiddleware.protect, maintenanceTriageController.triage);
router.post('/:id/dispatch', authMiddleware.protect, maintenanceTriageController.dispatch);

export default router;
