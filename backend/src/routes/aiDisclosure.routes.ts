import { Router } from 'express';
import { aiDisclosureController } from '../controllers/aiDisclosure.controller';
import { authMiddleware } from '../middleware/authMiddleware';

const router = Router();

router.use(authMiddleware.protect);

router.get('/disclosures/banner', aiDisclosureController.getBanner.bind(aiDisclosureController));
router.get('/disclosures/audit-trail', aiDisclosureController.getAuditTrail.bind(aiDisclosureController));
router.get('/disclosures', aiDisclosureController.list.bind(aiDisclosureController));
router.get('/disclosures/:id', aiDisclosureController.get.bind(aiDisclosureController));
router.post('/disclosures/:id/acknowledge', aiDisclosureController.acknowledge.bind(aiDisclosureController));
router.get('/interactions', aiDisclosureController.getInteractions.bind(aiDisclosureController));

export default router;
