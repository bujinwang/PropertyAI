import { Router } from 'express';
import multer from 'multer';
import DocumentController, { MAX_DOCUMENT_BYTES } from '../controllers/document.controller';

const router = Router();

// Files are buffered in memory so the controller can decide the on-disk name
// (a random UUID) and clean up on a failed row write.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 },
});

// Dashboard document library. Read-only, authenticated by the global
// `app.use('/api', requireAuth)` in app.ts:139; mutations add an operator guard.
router.get('/', DocumentController.listDocuments);
router.get('/search', DocumentController.searchDocuments);

// Bulk verbs come before the /:id routes so "bulk" is never parsed as an id.
router.put('/bulk/move', DocumentController.bulkMove);
router.put('/bulk/tags', DocumentController.bulkTags);
router.delete('/bulk', DocumentController.bulkDelete);

router.post('/upload', upload.single('file'), DocumentController.uploadDocument);
router.get('/:id/download', DocumentController.downloadDocument);
router.get('/:id/versions', DocumentController.listVersions);
router.put('/:id/move', DocumentController.moveDocument);
router.put('/:id/tags', DocumentController.setTags);
router.post('/:id/share', DocumentController.shareDocument);
router.put('/:id', DocumentController.updateDocument);
router.delete('/:id', DocumentController.deleteDocument);

router.post('/generate-lease', DocumentController.generateLease);

export default router;
