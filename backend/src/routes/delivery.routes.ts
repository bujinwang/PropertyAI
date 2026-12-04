import express from 'express';
import { visitorController } from '../controllers/visitor.controller';

const router = express.Router();

// Delivery Management — propertyapp delivery tracking
router.get('/', visitorController.listDeliveries);
router.put('/:id/pickup', visitorController.pickupDelivery);

export default router;
