import { Router } from 'express';
import { rentController } from '../controllers/rent.controller';

const router = Router();

// The CSV route is declared before /ledger even though Express matches exact
// paths; keeping the standalone export first makes its query contract obvious.
router.get('/ledger.csv', rentController.exportCsv);
router.get('/ledger', rentController.getLedger);
router.get('/my', rentController.getMy);
router.post('/charges/generate', rentController.generate);
router.post('/charges/:id/payments', rentController.recordPayment);
router.post('/charges/:id/checkout', rentController.createCheckout);
router.post('/charges/:id/waive', rentController.waive);

export default router;
