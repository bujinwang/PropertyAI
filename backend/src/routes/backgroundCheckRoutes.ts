import express from 'express';
import { UserRole } from '@prisma/client';
import * as backgroundCheckController from '../controllers/backgroundCheckController';
import { authMiddleware } from '../middleware/authMiddleware';
import { rbacMiddleware } from '../middleware/rbacMiddleware';

const router = express.Router();

// Screening is a regulated act, not a utility call. It requires an
// authenticated operator; the FCRA permissible purpose (an authorisation from
// the applicant) is enforced in the controller before any provider is called.
// This route previously ran with no authentication at all and echoed the raw
// consumer-report payload back to the caller.
router.post(
  '/',
  authMiddleware.protect,
  rbacMiddleware([UserRole.ADMIN, UserRole.PROPERTY_MANAGER]),
  backgroundCheckController.performCheck
);

export default router;
