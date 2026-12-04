import { prisma } from '../config/database';
import {
  normalizePhone,
  sendToContact,
  SmsBlockReason,
} from './smsCompliance.service';
import { SmsProviderError } from './smsProvider';

/**
 * Legacy one-to-one SMS entry point, now a thin wrapper around the single
 * compliant pipeline. Kept as the same exported name/signature family so
 * notificationService (and anything else compiled against it) keeps working.
 *
 * Behaviour change, by design: a policy block is RETURNED, not thrown. It is a
 * normal compliance outcome (e.g. the number never opted in), and callers such
 * as notificationService must be able to skip it without treating it as an
 * outage. Provider failures still throw, wrapped in SmsProviderError, preserving
 * the old "await sendSms throws -> notification failed" contract.
 *
 * timeZone defaults to the empty string, the schema's unknown-zone sentinel.
 * That fails closed with NO_TIME_ZONE rather than guessing a recipient's local
 * clock. Callers that genuinely know the zone must pass options.timeZone.
 */
export type SmsSendOutcome =
  | { status: 'SENT'; messageId: string }
  | { status: 'BLOCKED'; reason: SmsBlockReason; messageId: string }
  | { status: 'FAILED'; reason: string };

export interface SendSmsOptions {
  timeZone?: string;
  userId?: string;
  rentalId?: string;
}

export const sendSms = async (
  to: string,
  body: string,
  options?: SendSmsOptions
): Promise<SmsSendOutcome> => {
  const phone = normalizePhone(to);
  if (!phone) {
    return { status: 'FAILED', reason: 'INVALID_PHONE' };
  }

  let contact = await prisma.smsContact.findUnique({ where: { phone } });

  if (!contact) {
    try {
      contact = await prisma.smsContact.create({
        data: {
          phone,
          // Empty string = unknown zone (required column, non-null). The policy
          // engine treats it as NO_TIME_ZONE, so no guessed local time is used.
          timeZone: options?.timeZone ?? '',
          consentStatus: 'UNKNOWN',
          userId: options?.userId ?? null,
          rentalId: options?.rentalId ?? null,
        },
      });
    } catch (error: any) {
      if (error?.code === 'P2002') {
        // Concurrent create for the same number: reuse the winner.
        contact = await prisma.smsContact.findUnique({ where: { phone } });
      } else {
        throw error;
      }
    }
  }

  if (!contact) {
    return { status: 'FAILED', reason: 'CONTACT_UNAVAILABLE' };
  }

  const outcome = await sendToContact({
    contact,
    body,
    sentById: options?.userId ?? null,
    userId: options?.userId ?? null,
  });

  if (outcome.status === 'BLOCKED') {
    return { status: 'BLOCKED', reason: outcome.reason, messageId: outcome.message.id };
  }

  if (outcome.status === 'FAILED') {
    // Preserve the historical contract: a provider failure propagates. The
    // message row is already persisted by sendToContact.
    throw new SmsProviderError('SMS provider send failed');
  }

  return { status: 'SENT', messageId: outcome.message.id };
};

export default sendSms;
