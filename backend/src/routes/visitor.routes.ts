import express from 'express';
import { visitorController } from '../controllers/visitor.controller';

const router = express.Router();

// Visitor Management — propertyapp Visitor Management screen
router.get('/', visitorController.listVisitors);
router.get('/:id', visitorController.getVisitorById);
router.post('/', visitorController.createVisitor);
router.put('/:id/approve', visitorController.approveVisitor);
router.put('/:id/deny', visitorController.denyVisitor);

export default router;
