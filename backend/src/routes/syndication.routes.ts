import { Router } from 'express';
import { UserRole } from '@prisma/client';
import { authenticateToken } from '../middleware/auth';
import { authMiddleware } from '../middleware/authMiddleware';
import { rbacMiddleware } from '../middleware/rbacMiddleware';
import { requireRentalAccess, rentalIdFromParams } from '../middleware/complianceAccess';
import { syndicationController } from '../controllers/syndication.controller';

/**
 * Listing syndication + listing-performance ledger.
 *
 * Mounted by routes/index.ts at /api/syndication, above the barrel's terminal
 * 404. Every rental-scoped route is tenancy-checked with requireRentalAccess on
 * the PATH id (never a body id), so a manager cannot publish, withdraw, or read
 * performance for someone else's rental by lying in the body.
 *
 * The partner webhook is intentionally not JWT-protected (partners cannot hold
 * a user token). It is allowlisted by path in requireAuth and authenticates
 * with X-PF-Signature over the raw body, keyed by the channel's apiSecret.
 */
const router = Router();

// Channel administration. Creation is ADMIN-only: it is the only place a feed
// endpoint and its signing secret enter the system.
router.get('/channels', authenticateToken, syndicationController.listChannels.bind(syndicationController));
router.post(
  '/channels',
  authMiddleware.protect,
  rbacMiddleware([UserRole.ADMIN]),
  syndicationController.createChannel.bind(syndicationController)
);

router.get(
  '/rentals/:rentalId/publications',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  syndicationController.listPublications.bind(syndicationController)
);

router.post(
  '/rentals/:rentalId/publications/:platformId/publish',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  syndicationController.publish.bind(syndicationController)
);

router.post(
  '/rentals/:rentalId/publications/:platformId/withdraw',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  syndicationController.withdraw.bind(syndicationController)
);

router.get(
  '/rentals/:rentalId/performance',
  authenticateToken,
  requireRentalAccess(rentalIdFromParams),
  syndicationController.getPerformance.bind(syndicationController)
);

router.post('/webhooks/:platformId', syndicationController.webhook.bind(syndicationController));

export default router;
