import { Router } from 'express';
import { leaseSigningController } from '../controllers/leaseSigning.controller';

/**
 * Public capability-token routes for lease e-signing, mounted at
 * /api/signing and allowlisted in requireAuth.
 *
 * The token in the path IS the credential: it is 256 bits of randomness that
 * the server stores only as sha256(token). Consequently an envelopeId is never
 * accepted here — there is no route to address an envelope directly, so a
 * caller cannot enumerate or act on someone else's envelope.
 */
const router = Router();

router.get('/:token', leaseSigningController.getPublicEnvelope.bind(leaseSigningController));
router.post(
  '/:token/view',
  leaseSigningController.viewPublicEnvelope.bind(leaseSigningController)
);
router.post(
  '/:token/sign',
  leaseSigningController.signPublicEnvelope.bind(leaseSigningController)
);
router.post(
  '/:token/decline',
  leaseSigningController.declinePublicEnvelope.bind(leaseSigningController)
);

export default router;
