import { Request, Response } from 'express';
import { prisma } from '../config/database';
import {
  VisitorStatus,
  DeliveryStatus,
} from '@prisma/client';

/**
 * Visitor controller — handlers for the propertyapp Visitor Management screen.
 *
 * All routes are under /api and are protected by the global fail-closed
 * requireAuth guard (src/app.ts: app.use('/api', requireAuth)), so no
 * per-route auth middleware is needed here. req.user is the hydrated Prisma
 * User row.
 */

export class VisitorController {
  /**
   * GET /api/visitors — list visitors with optional filters:
   *   ?rentalId=, ?requestedBy=, ?status=
   */
  listVisitors = async (req: Request, res: Response) => {
    try {
      const { rentalId, requestedBy, status } = req.query;

      const where: Record<string, unknown> = {};
      if (rentalId) where.rentalId = rentalId;
      if (requestedBy) where.requestedById = requestedBy;
      if (status) where.status = status;

      const visitors = await prisma.visitor.findMany({
        where,
        orderBy: { createdAt: 'desc' },
      });

      res.status(200).json(visitors);
    } catch (error) {
      console.error('Error listing visitors:', error);
      res.status(500).json({ message: 'Error listing visitors', error });
    }
  };

  /**
   * GET /api/visitors/:id — get a single visitor by id.
   */
  getVisitorById = async (req: Request, res: Response) => {
    try {
      const { id } = req.params;

      const visitor = await prisma.visitor.findUnique({ where: { id } });

      if (!visitor) {
        return res.status(404).json({ message: 'Visitor not found' });
      }

      res.status(200).json(visitor);
    } catch (error) {
      console.error('Error getting visitor:', error);
      res.status(500).json({ message: 'Error getting visitor', error });
    }
  };

  /**
   * POST /api/visitors — create a new visitor.
   */
  createVisitor = async (req: Request, res: Response) => {
    try {
      const {
        name,
        email,
        phone,
        visitDate,
        visitTime,
        purpose,
        accessCode,
        qrCode,
        notes,
        photoUrl,
        rentalId,
      } = req.body;

      const requestedById = (req.user as { id: string }).id;

      const visitor = await prisma.visitor.create({
        data: {
          name,
          email,
          phone,
          visitDate: new Date(visitDate),
          visitTime,
          purpose,
          accessCode,
          qrCode,
          notes,
          photoUrl,
          rentalId,
          requestedById,
        },
      });

      res.status(201).json(visitor);
    } catch (error) {
      console.error('Error creating visitor:', error);
      res.status(500).json({ message: 'Error creating visitor', error });
    }
  };

  /**
   * PUT /api/visitors/:id/approve — approve a visitor.
   * Sets status APPROVED, approvedById=req.user.id, approvedAt=now.
   */
  approveVisitor = async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const approvedById = (req.user as { id: string }).id;

      const visitor = await prisma.visitor.findUnique({ where: { id } });

      if (!visitor) {
        return res.status(404).json({ message: 'Visitor not found' });
      }

      const updated = await prisma.visitor.update({
        where: { id },
        data: {
          status: VisitorStatus.APPROVED,
          approvedById,
          approvedAt: new Date(),
        },
      });

      res.status(200).json(updated);
    } catch (error) {
      console.error('Error approving visitor:', error);
      res.status(500).json({ message: 'Error approving visitor', error });
    }
  };

  /**
   * PUT /api/visitors/:id/deny — deny a visitor.
   * Sets status DENIED, deniedAt=now, deniedReason from body.
   */
  denyVisitor = async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { deniedReason } = req.body;

      const visitor = await prisma.visitor.findUnique({ where: { id } });

      if (!visitor) {
        return res.status(404).json({ message: 'Visitor not found' });
      }

      const updated = await prisma.visitor.update({
        where: { id },
        data: {
          status: VisitorStatus.DENIED,
          deniedAt: new Date(),
          deniedReason,
        },
      });

      res.status(200).json(updated);
    } catch (error) {
      console.error('Error denying visitor:', error);
      res.status(500).json({ message: 'Error denying visitor', error });
    }
  };

  /**
   * GET /api/deliveries — list deliveries.
   */
  listDeliveries = async (req: Request, res: Response) => {
    try {
      const deliveries = await prisma.delivery.findMany({
        orderBy: { createdAt: 'desc' },
      });

      res.status(200).json(deliveries);
    } catch (error) {
      console.error('Error listing deliveries:', error);
      res.status(500).json({ message: 'Error listing deliveries', error });
    }
  };

  /**
   * PUT /api/deliveries/:id/pickup — mark a delivery as picked up.
   * Sets status PICKED_UP, pickedUpAt=now, pickedUpById=req.user.id.
   */
  pickupDelivery = async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const pickedUpById = (req.user as { id: string }).id;

      const delivery = await prisma.delivery.findUnique({ where: { id } });

      if (!delivery) {
        return res.status(404).json({ message: 'Delivery not found' });
      }

      const updated = await prisma.delivery.update({
        where: { id },
        data: {
          status: DeliveryStatus.PICKED_UP,
          pickedUpAt: new Date(),
          pickedUpById,
        },
      });

      res.status(200).json(updated);
    } catch (error) {
      console.error('Error picking up delivery:', error);
      res.status(500).json({ message: 'Error picking up delivery', error });
    }
  };
}

export const visitorController = new VisitorController();
