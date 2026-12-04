import { Request, Response } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import { prisma } from '../config/database';
import { SyndicationError, syndicationService } from '../services/syndication.service';

/**
 * HTTP shell for listing syndication.
 *
 * All policy (feed configuration, publishability, partner calls, partner
 * signature verification rules) lives in the service and feed modules; this
 * class only translates between HTTP and the contract's
 * {success,error:{code,message}} envelope.
 */
export class SyndicationController {
  async listChannels(_req: Request, res: Response) {
    try {
      const items = await syndicationService.listChannels();
      return res.json({ success: true, data: { items } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async createChannel(req: Request, res: Response) {
    try {
      const body = req.body ?? {};
      const channel = await syndicationService.createChannel({
        name: body.name,
        feedEndpoint: body.feedEndpoint,
        apiSecret: body.apiSecret,
      });
      return res.status(201).json({ success: true, data: { channel } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async listPublications(req: Request, res: Response) {
    try {
      const rentalId = String(req.params.rentalId ?? '');
      const items = await syndicationService.listPublications(rentalId);
      return res.json({ success: true, data: { items } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async publish(req: Request, res: Response) {
    try {
      const rentalId = String(req.params.rentalId ?? '');
      const platformId = String(req.params.platformId ?? '');
      const publication = await syndicationService.publish(
        rentalId,
        platformId,
        req.user?.id
      );
      return res.json({ success: true, data: { publication } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async withdraw(req: Request, res: Response) {
    try {
      const rentalId = String(req.params.rentalId ?? '');
      const platformId = String(req.params.platformId ?? '');
      const publication = await syndicationService.withdraw(
        rentalId,
        platformId,
        req.user?.id
      );
      return res.json({ success: true, data: { publication } });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  async getPerformance(req: Request, res: Response) {
    try {
      const rentalId = String(req.params.rentalId ?? '');
      const performance = await syndicationService.getPerformance(rentalId, req.query.days);
      return res.json({ success: true, data: performance });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  /**
   * Partner webhook. No JWT: authenticity comes from X-PF-Signature, an
   * HMAC-SHA256 over the exact raw bytes received, keyed by the channel's
   * apiSecret. A missing channel, missing secret, missing header, or bad
   * signature all produce the same 401 body, so the endpoint cannot be used to
   * probe which channel ids exist.
   */
  async webhook(req: Request, res: Response) {
    try {
      const platformId = String(req.params.platformId ?? '');
      const platform = platformId
        ? await prisma.syndicationPlatform.findUnique({
            where: { id: platformId },
            select: { id: true, apiSecret: true },
          })
        : null;

      if (!platform || !platform.apiSecret) {
        return this.invalidSignature(res);
      }

      const header = req.headers['x-pf-signature'];
      const signature = Array.isArray(header) ? header[0] : header;
      if (!signature || !verifySignature(platform.apiSecret, req.rawBody, signature)) {
        return this.invalidSignature(res);
      }

      const body: unknown = req.body;
      if (
        typeof body !== 'object' ||
        body === null ||
        Array.isArray(body) ||
        !Array.isArray((body as { events?: unknown }).events)
      ) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_PAYLOAD', message: 'Invalid payload.' },
        });
      }

      const result = await syndicationService.ingestEvents(
        platform.id,
        (body as { events: unknown[] }).events
      );
      return res.json({ success: true, data: result });
    } catch (error) {
      return this.handleError(res, error);
    }
  }

  private invalidSignature(res: Response) {
    return res.status(401).json({
      success: false,
      error: { code: 'INVALID_SIGNATURE', message: 'Invalid signature.' },
    });
  }

  private handleError(res: Response, error: unknown) {
    if (error instanceof SyndicationError) {
      return res.status(error.statusCode).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
    }

    console.error('Listing syndication request failed:', error);
    return res.status(500).json({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong while contacting the listing channel.',
      },
    });
  }
}

/**
 * Constant-time verification of `sha256=<hex>` over the exact request bytes.
 *
 * Length is compared before timingSafeEqual (which throws on a length
 * mismatch). Any malformed header is simply a failed verification.
 */
function verifySignature(secret: string, rawBody: Buffer | undefined, header: string): boolean {
  const match = /^sha256=([0-9a-f]{64})$/i.exec(header.trim());
  if (!match || !Buffer.isBuffer(rawBody) || rawBody.length === 0) {
    return false;
  }

  const provided = Buffer.from(match[1], 'hex');
  const expected = Buffer.from(
    createHmac('sha256', secret).update(rawBody).digest('hex'),
    'hex'
  );
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

export const syndicationController = new SyndicationController();
