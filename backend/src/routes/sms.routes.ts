import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { authMiddleware } from '../middleware/authMiddleware';
import { rbacMiddleware } from '../middleware/rbacMiddleware';
import {
  rentalIdFromBodyParamsOrQuery,
  requireRentalAccess,
} from '../middleware/complianceAccess';
import * as smsController from '../controllers/sms.controller';

/**
 * TCPA bulk SMS routes, mounted by routes/index.ts at /api/sms.
 *
 * Mounting order matters only for the barrel's terminal 404: this router is
 * registered BEFORE it, so these paths resolve instead of 404ing.
 *
 * The two /webhooks/twilio/* endpoints are intentionally unauthenticated at the
 * JWT level (they are in requireAuth's PUBLIC_API_PATHS). They authenticate with
 * X-Twilio-Signature over the URL plus form params; the controller returns 503
 * when TWILIO_AUTH_TOKEN is unconfigured and 403 for a missing/bad signature.
 */
const router = Router();

router.post('/webhooks/twilio/inbound', smsController.twilioInboundWebhook);
router.post('/webhooks/twilio/status', smsController.twilioStatusWebhook);

/** Roles allowed to create/list campaigns: property operators, not tenants. */
const OPERATOR_ROLES = [UserRole.ADMIN, UserRole.PROPERTY_MANAGER, UserRole.OWNER];

router.get(
  '/contacts',
  authMiddleware.protect,
  requireRentalAccess(rentalIdFromBodyParamsOrQuery),
  smsController.listContacts
);

router.post('/contacts', authMiddleware.protect, smsController.createContact);

router.post('/contacts/:id/consent', authMiddleware.protect, smsController.recordConsent);

router.post('/messages', authMiddleware.protect, smsController.sendMessage);

router.post(
  '/campaigns',
  authMiddleware.protect,
  rbacMiddleware(OPERATOR_ROLES),
  smsController.createCampaign
);

router.get(
  '/campaigns',
  authMiddleware.protect,
  rbacMiddleware(OPERATOR_ROLES),
  smsController.listCampaigns
);

router.get('/campaigns/:id', authMiddleware.protect, smsController.getCampaign);

export default router;
