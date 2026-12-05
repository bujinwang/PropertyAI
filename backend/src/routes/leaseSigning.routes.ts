import { Router } from 'express';
import { authMiddleware } from '../middleware/authMiddleware';
import { leaseSigningController } from '../controllers/leaseSigning.controller';

/**
 * Operator-facing lease e-signature routes, mounted at
 * /api/leases/:leaseId/signing-envelopes.
 *
 * mergeParams is required: the leaseId lives on the mount path, and every
 * handler re-derives authority from that lease's rental rather than from any
 * id in the body.
 *
 * protect lives on the router (not only on the mount) so the routes still
 * require a JWT if this router is ever re-mounted somewhere without the lease
 * router's own guard.
 */
const router = Router({ mergeParams: true });

router.use(authMiddleware.protect);

router.post('/', leaseSigningController.createEnvelope.bind(leaseSigningController));
router.get('/', leaseSigningController.listEnvelopes.bind(leaseSigningController));
router.get('/:envelopeId', leaseSigningController.getEnvelope.bind(leaseSigningController));
router.post(
  '/:envelopeId/sign',
  leaseSigningController.signEnvelope.bind(leaseSigningController)
);
router.post(
  '/:envelopeId/void',
  leaseSigningController.voidEnvelope.bind(leaseSigningController)
);
router.get(
  '/:envelopeId/certificate',
  leaseSigningController.getCertificate.bind(leaseSigningController)
);

export default router;
