import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware';
import * as adminUserController from '../controllers/adminUser.controller';

const router = Router();

/**
 * Role and permission administration.
 *
 * MOUNT: app.ts mounts this router at `/api/roles`, so the dashboard's
 * `/roles`, `/roles/:id` and `/roles/permissions` calls resolve here. The
 * previous file declared `/roles` and `/permissions` internally, which made the
 * real paths `/api/roles/roles` and `/api/roles/permissions` — the first was
 * unreachable from the UI and the second only worked after a hard-coded path.
 *
 * KNOWN RESIDUAL (accepted): the two GETs below are reachable by ANY
 * authenticated user — the global fail-closed guard `app.use('/api', requireAuth)`
 * ensures a valid JWT is required, but there is no role gate here. This is
 * deliberate: role/permission *enumeration* (labels + IDs, no end-user data) is
 * low-sensitivity, and the dashboard's administration UI reads them. Only the
 * MUTATIONS are ADMIN-gated. If role enumeration is ever deemed sensitive, add
 * `authMiddleware.protect, authMiddleware.admin` to the GETs too.
 */
router.get('/', adminUserController.listRoles);
router.get('/permissions', adminUserController.listPermissions);

// Bulk operations must be registered before `/:id`.
router.post('/bulk', authMiddleware.protect, authMiddleware.admin, adminUserController.bulkRoles);

router.get('/:id', adminUserController.getRole);
router.post('/', authMiddleware.protect, authMiddleware.admin, adminUserController.createRole);
router.put('/:id', authMiddleware.protect, authMiddleware.admin, adminUserController.updateRole);
router.delete('/:id', authMiddleware.protect, authMiddleware.admin, adminUserController.deleteRole);

export default router;
