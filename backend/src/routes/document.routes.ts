import { Router } from 'express';
import DocumentController from '../controllers/document.controller';

const router = Router();

// Dashboard document library. Read-only, authenticated by the global
// `app.use('/api', requireAuth)` in app.ts:139; siblings add no role guard.
router.get('/', DocumentController.listDocuments);

router.post('/generate-lease', DocumentController.generateLease);

export default router;
