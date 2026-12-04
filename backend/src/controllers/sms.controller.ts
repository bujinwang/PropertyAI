import { NextFunction, Request, Response } from 'express';
import { SmsContact, SmsMessageStatus, User } from '@prisma/client';
import { config } from '../config/config';
import { prisma } from '../config/database';
import {
  buildTwiml,
  handleInboundSms,
  isValidIanaTimeZone,
  MAX_CAMPAIGN_RECIPIENTS,
  normalizePhone,
  recordConsentChange,
  sendCampaignMessages,
  sendToContact,
  twilioRequestUrl,
  verifyTwilioSignature,
  writeSmsAudit,
} from '../services/smsCompliance.service';

/**
 * HTTP surface for the TCPA bulk-SMS feature (Phase 1, roadmap T2.10).
 *
 * Every private handler is mounted behind the global /api auth guard and, for
 * operator-only endpoints, rbacMiddleware. Tenancy is enforced here in addition
 * to the route middleware because the authorization input is row data (the
 * contact's rentalId), not the request path.
 *
 * Deliberate access boundary (lead decision): a contact with rentalId = null is
 * an unassigned/platform-level record. Only ADMIN may list, read, mutate, or
 * message it; every other role is denied. Contacts attached to a rental require
 * the same access as the rest of the compliance surface (ADMIN, the rental's
 * manager/owner/creator).
 */

const OPERATOR_ROLES = ['ADMIN', 'PROPERTY_MANAGER', 'OWNER'];

interface RentalTenancy {
  managerId: string;
  ownerId: string;
  createdById: string;
}

function getString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function getHeaderString(req: Request, name: string): string | null {
  const value = req.headers[name];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function isAdmin(user: User): boolean {
  return user.role === 'ADMIN';
}

function userCanAccessRental(user: User, rental: RentalTenancy): boolean {
  return (
    isAdmin(user) ||
    rental.managerId === user.id ||
    rental.ownerId === user.id ||
    rental.createdById === user.id
  );
}

async function canAccessRentalId(user: User, rentalId: string): Promise<boolean> {
  if (isAdmin(user)) return true;
  const rental = await prisma.rental.findUnique({
    where: { id: rentalId },
    select: { managerId: true, ownerId: true, createdById: true },
  });
  return !!rental && userCanAccessRental(user, rental);
}

async function canAccessContact(user: User, contact: SmsContact): Promise<boolean> {
  if (isAdmin(user)) return true;
  if (!contact.rentalId) return false; // platform-level record: ADMIN only
  return canAccessRentalId(user, contact.rentalId);
}

/**
 * Batch form of canAccessContact for campaigns. Loads only the distinct rentals
 * the caller must be checked against and returns the ids the caller may use.
 */
async function accessibleRentalIds(user: User, rentalIds: string[]): Promise<Set<string>> {
  if (isAdmin(user)) return new Set(rentalIds);
  if (rentalIds.length === 0) return new Set();

  const rows = await prisma.rental.findMany({
    where: {
      id: { in: rentalIds },
      OR: [{ managerId: user.id }, { ownerId: user.id }, { createdById: user.id }],
    },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}

function fail(
  res: Response,
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>
): void {
  res.status(status).json({ success: false, error: { code, message, ...extra } });
}

function validateMessageBody(raw: unknown): { ok: true; body: string } | { ok: false; code: string; message: string } {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, code: 'INVALID_BODY', message: 'body is required' };
  }
  // 1600 chars = ten GSM-7 segments. Anything longer is a campaign, not a text.
  if (raw.length > 1600) {
    return { ok: false, code: 'BODY_TOO_LONG', message: 'body must be 1600 characters or fewer' };
  }
  return { ok: true, body: raw.trim() };
}

/**
 * Carrier-vetted copy for the three mandatory replies (10DLC HELP/STOP rules):
 * brand, message frequency, "message and data rates may apply", and a support
 * contact when one is configured. The opt-out confirmation is sent at most once
 * per revocation (47 CFR 64.1200(a)(12)); a repeated STOP changes no state, so
 * it gets no reply at all.
 */
function consentConfirmation(
  action: 'OPT_IN' | 'OPT_OUT' | 'HELP' | null,
  consentChanged: boolean
): string | undefined {
  const brand = config.sms.brandName;
  const support = config.sms.supportContact;

  switch (action) {
    case 'OPT_OUT':
      if (!consentChanged) return undefined;
      return `${brand}: You have been unsubscribed and will receive no further messages. Reply START to opt back in.`;
    case 'OPT_IN':
      if (!consentChanged) return undefined;
      return `${brand}: You are subscribed. Msg frequency varies. Msg & data rates may apply. Reply STOP to opt out.`;
    case 'HELP': {
      const base = `${brand}: We text you about rent, maintenance and your lease. Msg frequency varies. Msg & data rates may apply. Reply STOP to opt out.`;
      return support ? `${base} Support: ${support}.` : base;
    }
    default:
      return undefined;
  }
}

/**
 * The confirmation is delivered as TwiML, so the provider never produces a
 * SmsMessage row for it. Persist it anyway: an outbound text that is not in the
 * ledger is exactly the gap a "you texted me after I opted out" dispute probes.
 * lastOutboundAt is deliberately NOT touched — a confirmation is not an
 * operator send and must not start the 60-second interval.
 */
async function recordConfirmationMessage(
  contactId: string,
  body: string,
  action: 'OPT_IN' | 'OPT_OUT' | 'HELP'
): Promise<void> {
  try {
    const message = await prisma.smsMessage.create({
      data: {
        contactId,
        direction: 'OUTBOUND',
        body,
        status: 'SENT',
        provider: 'twilio_twiml',
        providerStatus: 'twiml',
        sentAt: new Date(),
      },
    });

    await writeSmsAudit({
      action: 'SMS_MESSAGE_SENT',
      entityType: 'SmsContact',
      entityId: contactId,
      correlationId: contactId,
      severity: 'INFO',
      details: {
        messageId: message.id,
        reason: 'CONSENT_CONFIRMATION',
        consentAction: action,
      },
    });
  } catch (error) {
    // The TwiML reply has already been decided and must still go out; a ledger
    // failure is logged, not converted into a webhook failure that makes Twilio
    // retry the consumer's STOP.
    console.error('Failed to persist SMS consent confirmation:', error);
  }
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

/** GET /api/sms/contacts?rentalId=... — requires requireRentalAccess in routes. */
export const listContacts = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const rentalId = getString(req.query.rentalId) ?? getString(req.params?.rentalId);
    // requireRentalAccess already answered 400/403/404; this is defensive only.
    if (!rentalId) {
      fail(res, 400, 'INVALID_REQUEST', 'rentalId is required');
      return;
    }

    const contacts = await prisma.smsContact.findMany({
      where: { rentalId },
      orderBy: { createdAt: 'desc' },
    });

    res.status(200).json({ success: true, data: contacts });
  } catch (error) {
    next(error);
  }
};

/** POST /api/sms/contacts */
export const createContact = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const user = req.user as User;
    const body = (req.body ?? {}) as Record<string, unknown>;

    const phone = normalizePhone(body.phone);
    if (!phone) {
      fail(res, 400, 'INVALID_PHONE', 'phone must be a valid E.164 or 10-digit US number');
      return;
    }

    const timeZone = getString(body.timeZone);
    if (!isValidIanaTimeZone(timeZone)) {
      fail(res, 400, 'INVALID_TIME_ZONE', 'timeZone must be a valid IANA time zone name');
      return;
    }

    const rentalId = getString(body.rentalId);
    if (rentalId) {
      if (!(await canAccessRentalId(user, rentalId))) {
        fail(res, 403, 'ACCESS_DENIED', 'You do not have access to this rental');
        return;
      }
    } else if (!isAdmin(user)) {
      // A contact with no rental can never be used by a non-admin under the
      // billable-entity boundary above; refusing at creation is clearer than
      // creating a record the creator cannot message.
      fail(res, 403, 'ACCESS_DENIED', 'Only an administrator can create a contact without a rental');
      return;
    }

    const consentSource = getString(body.consentSource);
    const consentText = getString(body.consentText);
    // Consent needs BOTH the source and the disclosure text. A bare boolean (or
    // a half-populated pair) is not evidence; the contact stays UNKNOWN.
    const grantsConsent = !!consentSource && !!consentText;

    const existing = await prisma.smsContact.findUnique({ where: { phone } });
    if (existing) {
      fail(res, 409, 'CONTACT_EXISTS', 'A contact with this phone number already exists');
      return;
    }

    const now = new Date();
    let contact: SmsContact;

    try {
      if (grantsConsent) {
        // Interactive transaction so the consent event can reference the id the
        // contact insert generates. Contact + ledger row commit together or not
        // at all: consent must never exist as a bare boolean.
        contact = await prisma.$transaction(async (tx) => {
          const created = await tx.smsContact.create({
            data: {
              phone,
              name: getString(body.name),
              timeZone,
              rentalId,
              consentStatus: 'OPTED_IN',
              consentSource,
              consentText,
              consentCapturedAt: now,
            },
          });

          await tx.smsConsentEvent.create({
            data: {
              contactId: created.id,
              action: 'OPT_IN',
              source: consentSource!,
              body: consentText,
              actorId: user.id,
              ipAddress: req.ip ?? null,
              userAgent: getHeaderString(req, 'user-agent'),
              occurredAt: now,
            },
          });

          return created;
        });

        await writeSmsAudit({
          action: 'SMS_CONSENT_CHANGED',
          entityType: 'SmsContact',
          entityId: contact.id,
          correlationId: contact.id,
          severity: 'INFO',
          details: { consentAction: 'OPT_IN', source: consentSource, phoneLast4: phone.slice(-4) },
          req,
          userId: user.id,
        });
      } else {
        contact = await prisma.smsContact.create({
          data: {
            phone,
            name: getString(body.name),
            timeZone,
            rentalId,
            consentStatus: 'UNKNOWN',
          },
        });
      }
    } catch (error: any) {
      if (error?.code === 'P2002') {
        fail(res, 409, 'CONTACT_EXISTS', 'A contact with this phone number already exists');
        return;
      }
      throw error;
    }

    res.status(201).json({ success: true, data: contact });
  } catch (error) {
    next(error);
  }
};

/** POST /api/sms/contacts/:id/consent */
export const recordConsent = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const user = req.user as User;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = getString(req.params?.id);

    if (!id) {
      fail(res, 400, 'INVALID_REQUEST', 'contact id is required');
      return;
    }

    const action = getString(body.action);
    if (action !== 'OPT_IN' && action !== 'OPT_OUT' && action !== 'HELP') {
      fail(res, 400, 'INVALID_ACTION', 'action must be OPT_IN, OPT_OUT or HELP');
      return;
    }

    const source = getString(body.source);
    if (!source) {
      fail(res, 400, 'INVALID_SOURCE', 'source is required');
      return;
    }

    const contact = await prisma.smsContact.findUnique({ where: { id } });
    if (!contact) {
      fail(res, 404, 'CONTACT_NOT_FOUND', 'Contact not found');
      return;
    }
    if (!(await canAccessContact(user, contact))) {
      fail(res, 403, 'ACCESS_DENIED', 'You do not have access to this contact');
      return;
    }

    const { contact: updated } = await recordConsentChange({
      contactId: contact.id,
      action,
      source,
      body: getString(body.body),
      actorId: user.id,
      ipAddress: req.ip ?? null,
      userAgent: getHeaderString(req, 'user-agent'),
      req,
      userId: user.id,
    });

    res.status(200).json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** POST /api/sms/messages */
export const sendMessage = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const user = req.user as User;
    const body = (req.body ?? {}) as Record<string, unknown>;

    const contactId = getString(body.contactId);
    if (!contactId) {
      fail(res, 400, 'INVALID_REQUEST', 'contactId is required');
      return;
    }

    const validated = validateMessageBody(body.body);
    if (!validated.ok) {
      fail(res, 400, validated.code, validated.message);
      return;
    }

    const contact = await prisma.smsContact.findUnique({ where: { id: contactId } });
    if (!contact) {
      fail(res, 404, 'CONTACT_NOT_FOUND', 'Contact not found');
      return;
    }
    if (!(await canAccessContact(user, contact))) {
      fail(res, 403, 'ACCESS_DENIED', 'You do not have access to this contact');
      return;
    }

    const outcome = await sendToContact({
      contact,
      body: validated.body,
      sentById: user.id,
      req,
      userId: user.id,
    });

    if (outcome.status === 'SENT') {
      res.status(201).json({ success: true, data: { sent: true, message: outcome.message } });
      return;
    }

    if (outcome.status === 'BLOCKED') {
      res.status(409).json({
        success: false,
        error: {
          code: 'MESSAGE_BLOCKED',
          message: 'Message blocked by SMS compliance policy',
          reason: outcome.reason,
        },
        data: { message: outcome.message },
      });
      return;
    }

    // The provider's raw error is deliberately not surfaced; it is logged by
    // sendToContact and only a stable code/message reach the client.
    res.status(502).json({
      success: false,
      error: { code: 'SMS_PROVIDER_UNAVAILABLE', message: 'SMS provider is unavailable' },
    });
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------

/** POST /api/sms/campaigns */
export const createCampaign = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const user = req.user as User;
    const body = (req.body ?? {}) as Record<string, unknown>;

    if (!OPERATOR_ROLES.includes(user.role)) {
      fail(res, 403, 'ACCESS_DENIED', 'Only an operator may send a campaign');
      return;
    }

    const validated = validateMessageBody(body.body);
    if (!validated.ok) {
      fail(res, 400, validated.code, validated.message);
      return;
    }

    const rawIds = body.contactIds;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      fail(res, 400, 'INVALID_CONTACT_IDS', 'contactIds must be a non-empty array');
      return;
    }

    const contactIds: string[] = [];
    for (const value of rawIds) {
      const id = getString(value);
      if (!id) {
        fail(res, 400, 'INVALID_CONTACT_IDS', 'contactIds must contain non-empty strings');
        return;
      }
      if (!contactIds.includes(id)) contactIds.push(id);
    }

    if (contactIds.length > MAX_CAMPAIGN_RECIPIENTS) {
      fail(
        res,
        400,
        'CAMPAIGN_TOO_LARGE',
        `campaigns are capped at ${MAX_CAMPAIGN_RECIPIENTS} recipients`,
        { max: MAX_CAMPAIGN_RECIPIENTS }
      );
      return;
    }

    const rentalId = getString(body.rentalId);
    if (rentalId && !(await canAccessRentalId(user, rentalId))) {
      fail(res, 403, 'ACCESS_DENIED', 'You do not have access to this rental');
      return;
    }

    const contacts = await prisma.smsContact.findMany({ where: { id: { in: contactIds } } });
    if (contacts.length !== contactIds.length) {
      const found = new Set(contacts.map((contact) => contact.id));
      const missing = contactIds.filter((id) => !found.has(id));
      fail(res, 404, 'CONTACT_NOT_FOUND', 'One or more contacts were not found', { missing });
      return;
    }

    // Order the loaded rows to match the caller's order so results line up.
    const byId = new Map(contacts.map((contact) => [contact.id, contact]));
    const ordered = contactIds.map((id) => byId.get(id)!).filter(Boolean);

    const distinctRentalIds = [
      ...new Set(
        ordered
          .map((contact) => contact.rentalId)
          .filter((value): value is string => typeof value === 'string' && value.length > 0)
      ),
    ];
    const accessible = await accessibleRentalIds(user, distinctRentalIds);

    const inaccessible = ordered.filter((contact) => {
      if (isAdmin(user)) return false;
      if (!contact.rentalId) return true; // platform-level contact: ADMIN only
      return !accessible.has(contact.rentalId);
    });
    if (inaccessible.length > 0) {
      fail(res, 403, 'ACCESS_DENIED', 'You do not have access to one or more contacts', {
        contactIds: inaccessible.map((contact) => contact.id),
      });
      return;
    }

    const campaign = await prisma.smsCampaign.create({
      data: {
        name: getString(body.name),
        rentalId,
        body: validated.body,
        createdById: user.id,
      },
    });

    // v1 sends synchronously through the per-contact policy engine. The
    // MAX_CAMPAIGN_RECIPIENTS cap above is what keeps this request bounded; a
    // BullMQ worker/queue is the follow-up for larger lists.
    const { campaign: completed, results } = await sendCampaignMessages({
      campaign,
      contacts: ordered,
      body: validated.body,
      req,
      userId: user.id,
    });

    res.status(201).json({ success: true, data: { campaign: completed, results } });
  } catch (error) {
    next(error);
  }
};

/** GET /api/sms/campaigns — operator-scoped, newest first, capped at 50. */
export const listCampaigns = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const user = req.user as User;

    if (!OPERATOR_ROLES.includes(user.role)) {
      fail(res, 403, 'ACCESS_DENIED', 'Only an operator may list campaigns');
      return;
    }

    let where: Record<string, unknown> = {};
    if (!isAdmin(user)) {
      const rentals = await prisma.rental.findMany({
        where: {
          OR: [{ managerId: user.id }, { ownerId: user.id }, { createdById: user.id }],
        },
        select: { id: true },
      });
      where = {
        OR: [
          { rentalId: { in: rentals.map((rental) => rental.id) } },
          { rentalId: null, createdById: user.id },
        ],
      };
    }

    const campaigns = await prisma.smsCampaign.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    // Shape matches the dashboard contract: { items, total }. Returning a bare
    // array here silently broke the campaign history table because the client
    // reads data.items.
    res.status(200).json({ success: true, data: { items: campaigns, total: campaigns.length } });
  } catch (error) {
    next(error);
  }
};

/** GET /api/sms/campaigns/:id — campaign plus its SmsMessage ledger rows. */
export const getCampaign = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const user = req.user as User;
    const id = getString(req.params?.id);

    if (!id) {
      fail(res, 400, 'INVALID_REQUEST', 'campaign id is required');
      return;
    }

    const campaign = await prisma.smsCampaign.findUnique({
      where: { id },
      include: { Messages: { orderBy: { createdAt: 'asc' } } },
    });

    if (!campaign) {
      fail(res, 404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found');
      return;
    }

    const allowed = campaign.rentalId
      ? await canAccessRentalId(user, campaign.rentalId)
      : isAdmin(user) || campaign.createdById === user.id;

    if (!allowed) {
      fail(res, 403, 'ACCESS_DENIED', 'You do not have access to this campaign');
      return;
    }

    // Lower-case keys: the Prisma relation is Messages, but the wire contract is
    // { campaign, messages } so clients never depend on an ORM relation name.
    res.status(200).json({
      success: true,
      data: { campaign: { ...campaign, Messages: undefined }, messages: campaign.Messages },
    });
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Twilio webhooks (public, signature-authenticated)
// ---------------------------------------------------------------------------

interface WebhookGateResult {
  ok: boolean;
}

/**
 * Shared signature gate. Returns 503 when the auth token is unconfigured (fail
 * closed: without it no signature can be verified) and 403 when the signature is
 * missing or wrong. The caller must stop when ok is false.
 */
function verifyTwilioRequest(req: Request, res: Response): WebhookGateResult {
  const authToken = config.twilio.authToken;
  if (!authToken) {
    res.status(503).json({
      success: false,
      error: { code: 'SMS_PROVIDER_UNAVAILABLE', message: 'Twilio is not configured' },
    });
    return { ok: false };
  }

  const signature = getHeaderString(req, 'x-twilio-signature') ?? undefined;
  const params = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const url = twilioRequestUrl(req);

  if (!verifyTwilioSignature(authToken, url, params, signature)) {
    res.status(403).json({
      success: false,
      error: { code: 'INVALID_SIGNATURE', message: 'Invalid Twilio signature' },
    });
    return { ok: false };
  }

  return { ok: true };
}

/** POST /api/sms/webhooks/twilio/inbound — PUBLIC, signature-verified. */
export const twilioInboundWebhook = async (req: Request, res: Response): Promise<void> => {
  if (!verifyTwilioRequest(req, res).ok) return;

  const params = (req.body ?? {}) as Record<string, unknown>;
  const from = getString(params.From) ?? '';
  const body = typeof params.Body === 'string' ? params.Body : '';

  let keyword: 'OPT_IN' | 'OPT_OUT' | 'HELP' | null = null;
  let confirmation: string | undefined;

  try {
    const result = await handleInboundSms({ from, body });
    keyword = result.keyword;
    confirmation = consentConfirmation(result.keyword, result.consentChanged);
    if (confirmation && result.contactId && keyword) {
      await recordConfirmationMessage(result.contactId, confirmation, keyword);
    }
  } catch (error) {
    // Twilio retries on non-2xx, which can duplicate consent events. Record the
    // failure server-side and still acknowledge; the message is lost either way.
    console.error('Inbound SMS handling failed:', error);
  }

  res
    .status(200)
    .type('text/xml')
    .send(buildTwiml(confirmation));
};

/** POST /api/sms/webhooks/twilio/status — PUBLIC, signature-verified. */
export const twilioStatusWebhook = async (req: Request, res: Response): Promise<void> => {
  if (!verifyTwilioRequest(req, res).ok) return;

  const params = (req.body ?? {}) as Record<string, unknown>;
  const sid = getString(params.MessageSid);
  const providerStatus = getString(params.MessageStatus)?.toLowerCase() ?? null;

  // A status callback is advisory: always acknowledge so Twilio stops retrying,
  // even when the SID is unknown to us (delivery of an old/deleted message).
  try {
    if (sid && providerStatus) {
      const message = await prisma.smsMessage.findFirst({ where: { providerSid: sid } });
      if (message) {
        let status: SmsMessageStatus | undefined;
        if (providerStatus === 'delivered') status = 'DELIVERED';
        else if (providerStatus === 'failed' || providerStatus === 'undelivered') status = 'FAILED';

        await prisma.smsMessage.update({
          where: { id: message.id },
          data: {
            providerStatus,
            ...(status ? { status } : {}),
          },
        });

        await writeSmsAudit({
          action: 'SMS_MESSAGE_STATUS_UPDATED',
          entityType: 'SmsContact',
          entityId: message.contactId,
          correlationId: message.campaignId ?? message.contactId,
          severity: status === 'FAILED' ? 'WARNING' : 'INFO',
          details: {
            messageId: message.id,
            providerStatus,
            status: status ?? message.status,
          },
        });
      }
    }
  } catch (error) {
    console.error('SMS status webhook handling failed:', error);
  }

  res.status(200).json({ success: true });
};
