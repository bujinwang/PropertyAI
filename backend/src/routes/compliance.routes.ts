import { Router } from 'express';
import { complianceController } from '../controllers/compliance.controller';
import { screeningCriteriaController } from '../controllers/screeningCriteria.controller';
import { screeningDecisionController } from '../controllers/screeningDecision.controller';
import { adverseActionController } from '../controllers/adverseAction.controller';
import { fairHousingAuditController } from '../controllers/fairHousingAudit.controller';
import { complianceScanController } from '../controllers/complianceScan.controller';
import { screeningCaseController } from '../controllers/screeningCase.controller';
import { authMiddleware } from '../middleware/authMiddleware';
import {
  requireRentalAccess,
  requireNoticeAccess,
  rentalIdFromBodyParamsOrQuery,
  rentalIdFromScreeningCriteria,
  rentalIdFromScreeningReport,
  rentalIdFromApplication,
  rentalIdFromAdverseActionNotice,
  rentalIdFromFairHousingFlag,
} from '../middleware/complianceAccess';

const router = Router();

router.use(authMiddleware.protect);

// GDPR data-subject requests (pre-existing surface, kept intact). They used to be
// registered without authentication, which let anyone export or erase another
// user's data by id; the router-level `protect` above now closes that hole.
// Ownership (self-or-admin) is enforced in the controller.
router.get('/data-access/:userId', complianceController.getDataAccessRequest);
router.get('/data-portability/:userId', complianceController.getDataPortabilityRequest);
router.delete('/data-erasure/:userId', complianceController.getDataErasureRequest);

// Every route below this line is rental-scoped compliance records: the failure
// mode this file closes is an authenticated user publishing criteria, scanning
// listings, resolving flags, or reading audit/FCRA records for a rental they do
// not operate. `requireRentalAccess` derives the rental from the referenced
// record (never merely from a client-supplied rentalId where a record id is
// available) and allows only ADMIN / manager / owner / creator.

// Screening criteria (versioned, one active per rental)
router.post(
  '/screening-criteria',
  requireRentalAccess(rentalIdFromBodyParamsOrQuery),
  screeningCriteriaController.create.bind(screeningCriteriaController)
);
router.get(
  '/screening-criteria',
  requireRentalAccess(rentalIdFromBodyParamsOrQuery),
  screeningCriteriaController.list.bind(screeningCriteriaController)
);
router.get(
  '/screening-criteria/active',
  requireRentalAccess(rentalIdFromBodyParamsOrQuery),
  screeningCriteriaController.getActive.bind(screeningCriteriaController)
);
// Approval is attributed to the session and must come from someone other than
// the author; activation then requires that approval to be on the row.
router.post(
  '/screening-criteria/:id/approve',
  requireRentalAccess(rentalIdFromScreeningCriteria),
  screeningCriteriaController.approve.bind(screeningCriteriaController)
);
// The criteria row is the authority for the rental, not the body: activating
// criteria id X for a different rentalId must fail the controller's own match.
router.post(
  '/screening-criteria/:id/activate',
  requireRentalAccess(rentalIdFromScreeningCriteria),
  screeningCriteriaController.activate.bind(screeningCriteriaController)
);

// Screening decisions (immutable records; REJECTED requires rationale).
// The decision record contains the internal rationale, so an applicant may NOT
// read it: this surface is restricted to the rental's operator side (ADMIN /
// manager / owner / creator) via the report -> application -> rental chain.
router.post(
  '/screening-decisions',
  requireRentalAccess(rentalIdFromScreeningReport),
  screeningDecisionController.create.bind(screeningDecisionController)
);
router.get(
  '/screening-decisions/:screeningReportId',
  requireRentalAccess(rentalIdFromScreeningReport),
  screeningDecisionController.get.bind(screeningDecisionController)
);

// Adverse action notices (FCRA §615(a) PRE_ADVERSE -> ADVERSE -> RESCINDED)
router.post(
  '/adverse-action/pre-adverse',
  requireRentalAccess(rentalIdFromApplication),
  adverseActionController.createPreAdverse.bind(adverseActionController)
);
router.post(
  '/adverse-action/:id/advance',
  requireRentalAccess(rentalIdFromAdverseActionNotice),
  adverseActionController.advanceToAdverse.bind(adverseActionController)
);
router.post(
  '/adverse-action/:id/rescind',
  requireRentalAccess(rentalIdFromAdverseActionNotice),
  adverseActionController.rescind.bind(adverseActionController)
);
// The applicant may read the notices filed against their OWN application; any
// other tenant gets 403 (see requireNoticeAccess).
router.get(
  '/adverse-action/application/:applicationId',
  requireNoticeAccess,
  adverseActionController.listForApplication.bind(adverseActionController)
);

// Rule-application report over recorded screening decisions. This is an
// aggregate of what decision-makers did, not a protected-class impact analysis.
router.get(
  '/fair-housing-report',
  requireRentalAccess(rentalIdFromBodyParamsOrQuery),
  screeningCaseController.fairHousingReport.bind(screeningCaseController)
);

// Fair housing audit trail (append-only). The application-scoped route is
// registered BEFORE the rental-scoped one so the static segment is never
// interpreted as a rental id.
router.get(
  '/fair-housing-audit/application/:applicationId',
  requireRentalAccess(rentalIdFromApplication),
  fairHousingAuditController.getForApplication.bind(fairHousingAuditController)
);
router.get(
  '/fair-housing-audit/:rentalId',
  requireRentalAccess(rentalIdFromBodyParamsOrQuery),
  fairHousingAuditController.getTrail.bind(fairHousingAuditController)
);

// Listing copy scans and the flags they raise (fair housing / ADA text rules)
router.post(
  '/scans',
  requireRentalAccess(rentalIdFromBodyParamsOrQuery),
  complianceScanController.runScan.bind(complianceScanController)
);
router.get(
  '/scans/:rentalId',
  requireRentalAccess(rentalIdFromBodyParamsOrQuery),
  complianceScanController.listScans.bind(complianceScanController)
);
router.get(
  '/flags/:rentalId',
  requireRentalAccess(rentalIdFromBodyParamsOrQuery),
  complianceScanController.listFlags.bind(complianceScanController)
);
router.post(
  '/flags/:id/resolve',
  requireRentalAccess(rentalIdFromFairHousingFlag),
  complianceScanController.resolveFlag.bind(complianceScanController)
);

export default router;
