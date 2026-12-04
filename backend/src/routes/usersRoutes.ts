import express from 'express';
import { prisma } from '../config/database';
import { authMiddleware } from '../middleware/authMiddleware';
import * as adminUserController from '../controllers/adminUser.controller';

const router = express.Router();

// Invitation routes must be registered BEFORE `/:id`, otherwise "invite" and
// "invitations" would be interpreted as user ids.
router.post('/invite', authMiddleware.protect, authMiddleware.admin, adminUserController.createInvitation);
router.get('/invitations', authMiddleware.protect, authMiddleware.admin, adminUserController.listInvitations);
router.delete('/invitations/:id', authMiddleware.protect, authMiddleware.admin, adminUserController.cancelInvitation);
router.post('/invitations/:id/resend', authMiddleware.protect, authMiddleware.admin, adminUserController.resendInvitation);

// Bulk operations are ADMIN-only like every other mutation on this surface.
router.post('/bulk', authMiddleware.protect, authMiddleware.admin, adminUserController.bulkUsers);

// Generic User CRUD routes. Responses use the dashboard user projection
// (name, roleId, roleName, status, preferences) and a {data,total} envelope;
// see services/adminUser.service.ts.
router.post('/', authMiddleware.protect, authMiddleware.admin, adminUserController.createUser);
router.get('/', authMiddleware.protect, authMiddleware.admin, adminUserController.listUsers);
router.get('/:id', authMiddleware.protect, authMiddleware.admin, adminUserController.getUser);
router.put('/:id', authMiddleware.protect, authMiddleware.admin, adminUserController.updateUser);
router.delete('/:id', authMiddleware.protect, authMiddleware.admin, adminUserController.deleteUser);

/**
 * Internal-service routes.
 *
 * The `x-internal-service-call: true` header check these handlers used is NOT a
 * security control — any client can set an arbitrary header. `/users/*` is
 * behind the global `requireAuth`, so the caller at least had to hold a valid
 * JWT; but a TENANT could still read any user's email and role, one id at a
 * time (verified: a TENANT token + the header returned an OWNER's record).
 *
 * These are now ADMIN-only. If genuine machine-to-machine callers need them,
 * they must present a shared secret compared against an env var — not a header
 * the caller simply asserts about itself.
 */
router.get('/validate/:id', authMiddleware.protect, authMiddleware.admin, async (req, res, next) => {
  try {
    const { id } = req.params;

    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        isActive: true
      }
    });

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    res.json(user);
  } catch (error) {
    next(error);
  }
});

/**
 * @route   GET /api/users/basic/:id
 * @desc    Get basic user information
 * @access  Private (ADMIN)
 */
router.get('/basic/:id', authMiddleware.protect, authMiddleware.admin, async (req, res, next) => {
  try {
    const { id } = req.params;

    const user = await prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        role: true
      }
    });

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    res.json(user);
  } catch (error) {
    next(error);
  }
});

// Export the router
export default router;
