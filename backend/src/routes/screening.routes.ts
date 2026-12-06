import { Router } from 'express';
import { screeningCaseController } from '../controllers/screeningCase.controller';
import { authMiddleware } from '../middleware/authMiddleware';
import {
  requireRentalAccess,
  rentalIdFromApplication,
  rentalIdFromBodyParamsOrQuery,
} from '../middleware/complianceAccess';

const router = Router();

// Internal case files contain the consumer report and the decision-maker's
// rationale. Only the rental's operator side may read them; applicants receive
// their notices through /api/compliance/adverse-action/application/:id.
router.use(authMiddleware.protect);

router.get(
  '/',
  requireRentalAccess(rentalIdFromBodyParamsOrQuery),
  screeningCaseController.list.bind(screeningCaseController)
);

router.get(
  '/:applicationId',
  requireRentalAccess(rentalIdFromApplication),
  screeningCaseController.get.bind(screeningCaseController)
);

router.post(
  '/:applicationId/decision',
  requireRentalAccess(rentalIdFromApplication),
  screeningCaseController.decide.bind(screeningCaseController)
);

// A denial must be reviewed by a second operator before a notice may issue.
router.post(
  '/:applicationId/decision/review',
  requireRentalAccess(rentalIdFromApplication),
  screeningCaseController.review.bind(screeningCaseController)
);

export default router;
