import { Router } from 'express';
import { complianceController } from '../controllers/compliance.controller';
import { screeningCriteriaController } from '../controllers/screeningCriteria.controller';
import { screeningDecisionController } from '../controllers/screeningDecision.controller';
import { adverseActionController } from '../controllers/adverseAction.controller';
import { fairHousingAuditController } from '../controllers/fairHousingAudit.controller';
import { complianceScanController } from '../controllers/complianceScan.controller';
import { authMiddleware } from '../middleware/authMiddleware';

const router = Router();

router.use(authMiddleware.protect);

// GDPR data-subject requests (pre-existing surface, kept intact). They used to be
// registered without authentication, which let anyone export or erase another
// user's data by id; the router-level `protect` above now closes that hole.
router.get('/data-access/:userId', complianceController.getDataAccessRequest);
router.get('/data-portability/:userId', complianceController.getDataPortabilityRequest);
router.delete('/data-erasure/:userId', complianceController.getDataErasureRequest);

// Screening criteria (versioned, one active per rental)
router.post('/screening-criteria', screeningCriteriaController.create.bind(screeningCriteriaController));
router.get('/screening-criteria', screeningCriteriaController.list.bind(screeningCriteriaController));
router.get('/screening-criteria/active', screeningCriteriaController.getActive.bind(screeningCriteriaController));
router.post('/screening-criteria/:id/activate', screeningCriteriaController.activate.bind(screeningCriteriaController));

// Screening decisions (immutable records; REJECTED requires rationale)
router.post('/screening-decisions', screeningDecisionController.create.bind(screeningDecisionController));
router.get('/screening-decisions/:screeningReportId', screeningDecisionController.get.bind(screeningDecisionController));

// Adverse action notices (FCRA §615(a) PRE_ADVERSE -> ADVERSE -> RESCINDED)
router.post('/adverse-action/pre-adverse', adverseActionController.createPreAdverse.bind(adverseActionController));
router.post('/adverse-action/:id/advance', adverseActionController.advanceToAdverse.bind(adverseActionController));
router.post('/adverse-action/:id/rescind', adverseActionController.rescind.bind(adverseActionController));
router.get('/adverse-action/application/:applicationId', adverseActionController.listForApplication.bind(adverseActionController));

// Fair housing audit trail (append-only)
router.get('/fair-housing-audit/:rentalId', fairHousingAuditController.getTrail.bind(fairHousingAuditController));
router.get('/fair-housing-audit/application/:applicationId', fairHousingAuditController.getForApplication.bind(fairHousingAuditController));

// Listing copy scans and the flags they raise (fair housing / ADA text rules)
router.post('/scans', complianceScanController.runScan.bind(complianceScanController));
router.get('/scans/:rentalId', complianceScanController.listScans.bind(complianceScanController));
router.get('/flags/:rentalId', complianceScanController.listFlags.bind(complianceScanController));
router.post('/flags/:id/resolve', complianceScanController.resolveFlag.bind(complianceScanController));

export default router;
