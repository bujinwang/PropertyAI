import { Router } from 'express';
import FolderController from '../controllers/folder.controller';

const router = Router();

// Dashboard document library folders. Authenticated by the global
// `app.use('/api', requireAuth)`; mutations do their own operator check.
router.get('/', FolderController.listFolders);
router.post('/', FolderController.createFolder);
router.put('/:id', FolderController.updateFolder);
router.delete('/:id', FolderController.deleteFolder);

export default router;
