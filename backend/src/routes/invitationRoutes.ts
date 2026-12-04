import { Router } from 'express';
import * as adminUserController from '../controllers/adminUser.controller';

/**
 * Public invitation routes.
 *
 * These are mounted BEFORE the global `app.use('/api', requireAuth)` guard and
 * allow-listed in middleware/requireAuth.ts, because an invitee has no JWT yet:
 * the token in the emailed link is the credential. The token is a 256-bit
 * random value stored server-side; it can only be exchanged once, and only
 * while the invitation is PENDING and unexpired.
 */
const router = Router();

router.get('/:token', adminUserController.getInvitationByToken);
router.post('/accept', adminUserController.acceptInvitation);

export default router;
