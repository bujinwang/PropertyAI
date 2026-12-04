import { createHmac, timingSafeEqual } from 'node:crypto';
import { Request } from 'express';
import {
  AuditSeverity,
  ComplianceType,
  SmsCampaign,
  SmsCampaignStatus,
  SmsConsentAction,
  SmsConsentStatus,
  SmsContact,
  SmsMessage,
} from '@prisma/client';
import { prisma } from '../config/database';
import { auditService } from './audit.service';
import {
  getSmsProvider,
  SmsProviderNotConfiguredError,
} from './smsProvider';

/**
 * TCPA bulk-SMS policy engine and sending pipeline (Phase 1, roadmap T2.10).
 *
 * THE RULE THIS FILE EXISTS TO ENFORCE
 * ------------------------------------
 * A marketing/service message may only be sent when the recipient has a
 * documented OPT_IN, is inside 08:00-21:00 in their OWN time zone, has not
 * replied STOP, and has not been texted within the rate-limit window. The
 * absence of a consent record is NOT consent: SmsContact.consentStatus defaults
 * to UNKNOWN and UNKNOWN blocks. There is deliberately no admin override for
 * quiet hours (TCPA 47 CFR 64.1200(c)(1)); building one would defeat the point.
 *
 * All policy decisions are exported as pure-ish functions so they can be
 * unit-tested with an injected clock (the tests never depend on CI wall time),
 * while the HTTP layer goes through the same pipeline.
 */

/** Default minimum spacing between outbound messages to one contact. */
export const SMS_MIN_INTERVAL_SECONDS = 60;

/** TCPA quiet hours: 08:00 inclusive, 21:00 exclusive, recipient local time. */
export const QUIET_HOURS_START = 8;
export const QUIET_HOURS_END = 21;

/**
 * Hard cap on one synchronous campaign. The v1 send loop runs inside the HTTP
 * request, so this is what keeps the request bounded. Larger lists need a
 * queue/worker (BullMQ) in a follow-up phase; until then, reject rather than
 * hold a request open for thousands of provider calls.
 */
const parsedCampaignCap = Number(process.env.SMS_MAX_CAMPAIGN_RECIPIENTS ?? 200);
export const MAX_CAMPAIGN_RECIPIENTS =
  Number.isFinite(parsedCampaignCap) && parsedCampaignCap > 0 ? Math.floor(parsedCampaignCap) : 200;

export type SmsBlockReason =
  | 'NO_CONSENT'
  | 'OPTED_OUT'
  | 'QUIET_HOURS'
  | 'RATE_LIMITED'
  | 'NO_TIME_ZONE';

export interface SendPolicyContact {
  timeZone?: string | null;
  consentStatus?: SmsConsentStatus | null;
  lastOutboundAt?: Date | null;
}

export interface EvaluateSendPolicyInput {
  contact: SendPolicyContact;
  now?: Date;
  minIntervalSeconds?: number;
}

export type SendPolicyResult =
  | { allowed: true }
  | { allowed: false; reason: SmsBlockReason };

/**
 * E.164 normaliser.
 *
 *  - strips spaces, dashes, parentheses and dots;
 *  - 10 digits -> +1XXXXXXXXXX (US/Canada, the platform's primary market);
 *  - 11 digits starting with 1 -> +1XXXXXXXXXX;
 *  - an explicit leading '+' is trusted for 8-15 digits;
 *  - other bare international numbers keep their digits behind a '+'.
 *
 * Returns null when the input cannot plausibly be a phone number. Never returns
 * a number with punctuation, so SmsContact.phone's unique constraint compares
 * canonical values.
 */
export function normalizePhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/[^0-9]/g, '');
  if (!digits) return null;

  if (hasPlus) {
    return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  }

  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length >= 8 && digits.length <= 15) return `+${digits}`;

  return null;
}

/** Validate an IANA time-zone name via the platform's own tz database. */
export function isValidIanaTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '') return false;
  try {
    // Constructing the formatter forces Node to resolve the zone; an unknown
    // zone throws RangeError. 'UTC' and Etc/GMT+N are accepted as IANA names.
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Recipient-local hour in [0, 23], or null when the zone is invalid.
 *
 * `hour12: false` can render midnight as '24' on some ICU versions (Node 20
 * does). Both 0 and 24 mean midnight and both are outside quiet hours, but we
 * normalise to 0 so callers/tests see a stable value.
 */
export function getLocalHour(timeZone: string, now: Date): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      hour12: false,
    }).formatToParts(now);
    const rawHour = parts.find((part) => part.type === 'hour')?.value;
    if (!rawHour) return null;
    const hour = Number.parseInt(rawHour, 10);
    if (!Number.isFinite(hour)) return null;
    return hour === 24 ? 0 : hour;
  } catch {
    return null;
  }
}

function resolveMinIntervalSeconds(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override >= 0) {
    return override;
  }
  const fromEnv = Number(process.env.SMS_MIN_INTERVAL_SECONDS);
  return Number.isFinite(fromEnv) && fromEnv >= 0 ? fromEnv : SMS_MIN_INTERVAL_SECONDS;
}

/**
 * The whole send policy, in precedence order. Pure: no DB, no provider, no
 * hidden clock. `now` is injected so quiet-hours and rate-limit behaviour is
 * testable without depending on the wall clock.
 */
export function evaluateSendPolicy(input: EvaluateSendPolicyInput): SendPolicyResult {
  const { contact } = input;
  const now = input.now ?? new Date();
  const minIntervalSeconds = resolveMinIntervalSeconds(input.minIntervalSeconds);

  // 1. An explicit STOP always wins.
  if (contact.consentStatus === 'OPTED_OUT') {
    return { allowed: false, reason: 'OPTED_OUT' };
  }

  // 2. Absence of a consent record is not consent. This is checked before the
  //    time-zone rule so an UNKNOWN-consent contact reports the thing the
  //    operator can actually fix (capture consent), not a secondary symptom.
  if (contact.consentStatus !== 'OPTED_IN') {
    return { allowed: false, reason: 'NO_CONSENT' };
  }

  // 3. No trustworthy local clock -> cannot prove we are inside 08:00-21:00.
  if (!isValidIanaTimeZone(contact.timeZone)) {
    return { allowed: false, reason: 'NO_TIME_ZONE' };
  }

  // 4. TCPA quiet hours in the recipient's local time. No admin override.
  const localHour = getLocalHour(contact.timeZone, now);
  if (localHour === null) {
    return { allowed: false, reason: 'NO_TIME_ZONE' };
  }
  if (localHour < QUIET_HOURS_START || localHour >= QUIET_HOURS_END) {
    return { allowed: false, reason: 'QUIET_HOURS' };
  }

  // 5. Per-contact rate limit.
  if (contact.lastOutboundAt) {
    const last = new Date(contact.lastOutboundAt).getTime();
    if (Number.isFinite(last) && now.getTime() - last < minIntervalSeconds * 1000) {
      return { allowed: false, reason: 'RATE_LIMITED' };
    }
  }

  return { allowed: true };
}

/**
 * Segment estimator.
 *
 * Cheap heuristic, documented rather than pretending to be a real GSM 03.38
 * encoder: printable ASCII plus tab/newline is treated as GSM-7; anything else
 * (emoji, accented/non-Latin text) is treated as UCS-2.
 *
 * Carriers bill a single segment up to 160 GSM-7 / 70 UCS-2 characters, then
 * reserve 7 / 3 characters of each concatenated segment for the UDH. So longer
 * messages use 153 / 67 characters per segment: 161 GSM chars -> 2 segments and
 * 320 -> 3, while UCS-2 uses ceil(length / 67).
 */
export function segmentsFor(body: string): number {
  const length = body.length;
  if (length === 0) return 0;
  // Printable ASCII plus tab/CR/LF is GSM-7. Written as a code-point loop so
  // the check does not have to spell control characters inside a regex.
  const isGsmLike = Array.from(body).every((char) => {
    const code = char.codePointAt(0) ?? 0;
    return code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 126);
  });
  if (isGsmLike) {
    return length <= 160 ? 1 : Math.ceil(length / 153);
  }
  return length <= 70 ? 1 : Math.ceil(length / 67);
}

/** Mask a phone number for logs/audit: last four digits only. */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return '****';
  const digits = phone.replace(/[^0-9]/g, '');
  return digits.length <= 4 ? `****${digits}` : `****${digits.slice(-4)}`;
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

export interface SmsAuditParams {
  action:
    | 'SMS_CONSENT_CHANGED'
    | 'SMS_MESSAGE_SENT'
    | 'SMS_MESSAGE_BLOCKED'
    | 'SMS_MESSAGE_FAILED'
    | 'SMS_MESSAGE_STATUS_UPDATED'
    | 'SMS_CAMPAIGN_SENT'
    | 'SMS_INBOUND_RECEIVED';
  entityType: 'SmsContact' | 'SmsCampaign';
  entityId: string;
  correlationId?: string;
  severity?: AuditSeverity;
  details: Record<string, unknown>;
  req?: Request;
  userId?: string | null;
}

/**
 * Write one compliance audit entry without ever letting a failed audit break a
 * send. Prefers `auditService.logComplianceAction` (it stamps userId/ip/UA from
 * the request and knows the TCPA compliance type); the test double in
 * src/__tests__/setup.ts exposes only logEvent/logDataAccess/getAuditLogs, so the
 * fallback writes AuditEntry directly. Details carry reason codes, a masked
 * phone (last 4) and at most a short body excerpt — never the full body and
 * never a full phone number.
 */
export async function writeSmsAudit(params: SmsAuditParams): Promise<void> {
  const details = { ...params.details };
  const service = auditService as unknown as {
    logComplianceAction?: (
      req: Request,
      action: string,
      entityType: string,
      entityId: string,
      complianceType: ComplianceType,
      details?: Record<string, unknown>,
      options?: { severity?: AuditSeverity; correlationId?: string }
    ) => Promise<unknown>;
  };

  if (params.req && typeof service.logComplianceAction === 'function') {
    try {
      await service.logComplianceAction(
        params.req,
        params.action,
        params.entityType,
        params.entityId,
        ComplianceType.TCPA,
        details,
        { severity: params.severity, correlationId: params.correlationId }
      );
      return;
    } catch (error) {
      console.error('SMS audit write via logComplianceAction failed:', error);
      // fall through to the direct write
    }
  }

  try {
    await prisma.auditEntry.create({
      data: {
        userId: params.userId ?? params.req?.user?.id,
        action: params.action,
        entityType: params.entityType,
        entityId: params.entityId,
        correlationId: params.correlationId,
        severity: params.severity ?? 'INFO',
        complianceType: ComplianceType.TCPA,
        details: details as any,
        timestamp: new Date(),
      },
    });
  } catch (error) {
    // Audit is evidence, not a transaction participant. A send that already
    // happened must not surface as a failure because the ledger write failed.
    console.error('SMS audit write failed:', error);
  }
}

// ---------------------------------------------------------------------------
// Consent ledger
// ---------------------------------------------------------------------------

export interface RecordConsentInput {
  contactId: string;
  action: SmsConsentAction;
  source: string;
  body?: string | null;
  actorId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  now?: Date;
  /** Inbound SMS handling also refreshes lastInboundAt in the same update. */
  touchLastInbound?: boolean;
  req?: Request;
  userId?: string | null;
}

/**
 * Apply a consent decision and append the immutable SmsConsentEvent in one
 * transaction. The contact's consentStatus is only a cache of the latest event;
 * the ledger row is the record a carrier or regulator reads.
 */
export async function recordConsentChange(
  input: RecordConsentInput
): Promise<{ contact: SmsContact; eventId: string }> {
  const now = input.now ?? new Date();

  const data: Record<string, unknown> = {};
  if (input.action === 'OPT_IN') {
    data.consentStatus = 'OPTED_IN';
    data.consentCapturedAt = now;
    data.optedOutAt = null;
    data.consentSource = input.source;
  } else if (input.action === 'OPT_OUT') {
    data.consentStatus = 'OPTED_OUT';
    data.optedOutAt = now;
  }
  if (input.touchLastInbound) {
    data.lastInboundAt = now;
  }

  const [contact, event] = await prisma.$transaction([
    prisma.smsContact.update({ where: { id: input.contactId }, data }),
    prisma.smsConsentEvent.create({
      data: {
        contactId: input.contactId,
        action: input.action,
        source: input.source,
        body: input.body ?? null,
        actorId: input.actorId ?? null,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
        occurredAt: now,
      },
    }),
  ]);

  await writeSmsAudit({
    action: 'SMS_CONSENT_CHANGED',
    entityType: 'SmsContact',
    entityId: contact.id,
    correlationId: contact.id,
    severity: input.action === 'OPT_OUT' ? 'WARNING' : 'INFO',
    details: {
      consentAction: input.action,
      source: input.source,
      phoneLast4: maskPhone(contact.phone),
    },
    req: input.req,
    userId: input.userId ?? input.actorId ?? undefined,
  });

  return { contact, eventId: event.id };
}

// ---------------------------------------------------------------------------
// Outbound pipeline
// ---------------------------------------------------------------------------

export interface SendToContactInput {
  contact: SmsContact;
  body: string;
  campaignId?: string | null;
  sentById?: string | null;
  now?: Date;
  minIntervalSeconds?: number;
  req?: Request;
  userId?: string | null;
}

export type SendToContactResult =
  | { status: 'SENT'; message: SmsMessage }
  | { status: 'BLOCKED'; reason: SmsBlockReason; message: SmsMessage }
  | { status: 'FAILED'; reason: string; message: SmsMessage };

/**
 * The only outbound path. Evaluates policy, then either persists a BLOCKED row
 * (never calls the provider), or sends and persists SENT / FAILED plus the
 * contact's lastOutboundAt. Provider errors are caught here so the HTTP layer
 * can decide the status code and the raw error never reaches a client.
 */
export async function sendToContact(input: SendToContactInput): Promise<SendToContactResult> {
  const { contact, body } = input;
  const now = input.now ?? new Date();
  const campaignId = input.campaignId ?? null;
  const sentById = input.sentById ?? null;

  const decision = evaluateSendPolicy({
    contact,
    now,
    minIntervalSeconds: input.minIntervalSeconds,
  });

  if (!decision.allowed) {
    const message = await prisma.smsMessage.create({
      data: {
        contactId: contact.id,
        direction: 'OUTBOUND',
        body,
        status: 'BLOCKED',
        blockedReason: decision.reason,
        campaignId,
        sentById,
      },
    });

    await writeSmsAudit({
      action: 'SMS_MESSAGE_BLOCKED',
      entityType: 'SmsContact',
      entityId: contact.id,
      correlationId: campaignId ?? contact.id,
      severity: 'WARNING',
      details: {
        reason: decision.reason,
        messageId: message.id,
        campaignId,
        phoneLast4: maskPhone(contact.phone),
      },
      req: input.req,
      userId: input.userId,
    });

    return { status: 'BLOCKED', reason: decision.reason, message };
  }

  const segments = segmentsFor(body);

  try {
    const provider = getSmsProvider();
    const result = await provider.send({ to: contact.phone, body });

    const message = await prisma.$transaction(async (tx) => {
      const created = await tx.smsMessage.create({
        data: {
          contactId: contact.id,
          direction: 'OUTBOUND',
          body,
          status: 'SENT',
          segments,
          provider: provider.name,
          providerSid: result.sid,
          providerStatus: result.status,
          campaignId,
          sentById,
          sentAt: now,
        },
      });

      await tx.smsContact.update({
        where: { id: contact.id },
        data: { lastOutboundAt: now },
      });

      return created;
    });

    await writeSmsAudit({
      action: 'SMS_MESSAGE_SENT',
      entityType: 'SmsContact',
      entityId: contact.id,
      correlationId: campaignId ?? contact.id,
      severity: 'INFO',
      details: {
        messageId: message.id,
        provider: provider.name,
        segments,
        campaignId,
        phoneLast4: maskPhone(contact.phone),
      },
      req: input.req,
      userId: input.userId,
    });

    return { status: 'SENT', message };
  } catch (error) {
    const notConfigured = error instanceof SmsProviderNotConfiguredError;

    // Provider errors can contain request ids, vendor URLs and (for some
    // providers) the destination number. Log server-side only; the HTTP layer
    // returns a generic SMS_PROVIDER_UNAVAILABLE.
    console.error('SMS provider send failed:', error);

    const message = await prisma.smsMessage.create({
      data: {
        contactId: contact.id,
        direction: 'OUTBOUND',
        body,
        status: 'FAILED',
        segments,
        campaignId,
        sentById,
        blockedReason: notConfigured ? 'PROVIDER_NOT_CONFIGURED' : null,
        errorCode: notConfigured ? 'PROVIDER_NOT_CONFIGURED' : 'PROVIDER_ERROR',
        errorMessage: 'SMS provider send failed',
      },
    });

    await writeSmsAudit({
      action: 'SMS_MESSAGE_FAILED',
      entityType: 'SmsContact',
      entityId: contact.id,
      correlationId: campaignId ?? contact.id,
      severity: 'WARNING',
      details: {
        reason: notConfigured ? 'PROVIDER_NOT_CONFIGURED' : 'PROVIDER_UNAVAILABLE',
        messageId: message.id,
        campaignId,
        phoneLast4: maskPhone(contact.phone),
      },
      req: input.req,
      userId: input.userId,
    });

    return {
      status: 'FAILED',
      reason: notConfigured ? 'PROVIDER_NOT_CONFIGURED' : 'PROVIDER_UNAVAILABLE',
      message,
    };
  }
}

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------

export interface CampaignResultRow {
  contactId: string;
  status: 'SENT' | 'BLOCKED' | 'FAILED';
  reason?: string;
}

export interface SendCampaignInput {
  campaign: SmsCampaign;
  contacts: SmsContact[];
  body: string;
  now?: Date;
  minIntervalSeconds?: number;
  req?: Request;
  userId?: string | null;
}

/**
 * Send one campaign synchronously through the same per-contact policy engine,
 * then persist the tallies. Status is COMPLETED unless every recipient failed
 * at the provider; a campaign where some recipients were policy-blocked is
 * still COMPLETED (the blocks are expected, recorded outcomes, not a crash).
 */
export async function sendCampaignMessages(
  input: SendCampaignInput
): Promise<{ campaign: SmsCampaign; results: CampaignResultRow[] }> {
  const now = input.now ?? new Date();
  const results: CampaignResultRow[] = [];
  let sentCount = 0;
  let blockedCount = 0;
  let failedCount = 0;

  for (const contact of input.contacts) {
    const outcome = await sendToContact({
      contact,
      body: input.body,
      campaignId: input.campaign.id,
      sentById: input.userId ?? null,
      now,
      minIntervalSeconds: input.minIntervalSeconds,
      req: input.req,
      userId: input.userId,
    });

    if (outcome.status === 'SENT') {
      sentCount += 1;
      results.push({ contactId: contact.id, status: 'SENT' });
    } else if (outcome.status === 'BLOCKED') {
      blockedCount += 1;
      results.push({ contactId: contact.id, status: 'BLOCKED', reason: outcome.reason });
    } else {
      failedCount += 1;
      results.push({ contactId: contact.id, status: 'FAILED', reason: outcome.reason });
    }
  }

  const status: SmsCampaignStatus =
    input.contacts.length > 0 && failedCount === input.contacts.length ? 'FAILED' : 'COMPLETED';

  const campaign = await prisma.smsCampaign.update({
    where: { id: input.campaign.id },
    data: {
      recipientCount: input.contacts.length,
      sentCount,
      blockedCount,
      failedCount,
      status,
      completedAt: now,
    },
  });

  await writeSmsAudit({
    action: 'SMS_CAMPAIGN_SENT',
    entityType: 'SmsCampaign',
    entityId: campaign.id,
    correlationId: campaign.id,
    severity: blockedCount + failedCount > 0 ? 'WARNING' : 'INFO',
    details: {
      recipientCount: input.contacts.length,
      sentCount,
      blockedCount,
      failedCount,
      status,
    },
    req: input.req,
    userId: input.userId,
  });

  return { campaign, results };
}

// ---------------------------------------------------------------------------
// Inbound SMS
// ---------------------------------------------------------------------------

/**
 * 47 CFR 64.1200(a)(10)(ii) names seven standardized revocation words: stop,
 * quit, end, revoke, opt out, cancel, unsubscribe. All seven are here, plus the
 * carrier-industry extras (STOPALL, UNSUB) that consumers actually send.
 */
const OPT_OUT_KEYWORDS = new Set([
  'STOP',
  'STOPALL',
  'STOP ALL',
  'UNSUB',
  'UNSUBSCRIBE',
  'CANCEL',
  'END',
  'QUIT',
  'REVOKE',
  'OPT OUT',
]);
const OPT_IN_KEYWORDS = new Set(['START', 'YES', 'UNSTOP']);
const HELP_KEYWORDS = new Set(['HELP', 'INFO']);

/**
 * Plain-language revocation, per 47 CFR 64.1200(a)(11): unless the sender has
 * disclosed an exclusive means of revocation, a request "made by any reasonable
 * means" must be honoured, and using an unlisted means creates a rebuttable
 * presumption that consent was revoked. "please stop texting me" therefore
 * cannot be filed as ordinary inbound mail.
 *
 * The patterns require both a revocation verb and a messaging object (or an
 * unambiguous phrase such as "take me off this list"), so ordinary property
 * messages — "can you stop by tomorrow", "cancel the maintenance request" — do
 * not silently opt a tenant out. Ambiguous short replies are still only
 * recorded; see docs/BULK_SMS.md for the review-queue gap.
 */
const REVOCATION_PATTERNS: RegExp[] = [
  /\bopt\s*-?\s*out\b/,
  /\b(stop|quit|end|cancel|unsubscribe|revoke)\b[^.!?]{0,40}\b(text|texts|texting|message|messages|messaging|contact|contacting|bother|bothering|notify|notifications)\b/,
  /\b(do not|don't|dont|never)\s+(text|message|contact|send)\b/,
  /\b(take|remove)\s+me\s+(off|from)\b/,
  /\b(stop|quit)\s+(it|this)\b/,
];

function looksLikeRevocation(lowercased: string): boolean {
  // A revocation request is a short reply, not an essay. The length bound also
  // keeps a long maintenance complaint that happens to contain "stop" from
  // being read as consent withdrawal.
  if (lowercased.length === 0 || lowercased.length > 320) return false;
  return REVOCATION_PATTERNS.some((pattern) => pattern.test(lowercased));
}

/**
 * Carrier-standard keywords, case-insensitive and whitespace-collapsed. A bare
 * keyword is always a command; a longer body is checked against the
 * plain-language revocation patterns above.
 */
export function classifyInboundKeyword(body: string): SmsConsentAction | null {
  const normalized = (body ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (OPT_OUT_KEYWORDS.has(normalized)) return 'OPT_OUT';
  if (OPT_IN_KEYWORDS.has(normalized)) return 'OPT_IN';
  if (HELP_KEYWORDS.has(normalized)) return 'HELP';
  if (looksLikeRevocation(normalized.toLowerCase())) return 'OPT_OUT';
  return null;
}

export interface HandleInboundInput {
  from: string;
  body: string;
  now?: Date;
}

export interface InboundHandlingResult {
  contactId: string | null;
  keyword: SmsConsentAction | null;
  contactCreated: boolean;
  /** True when this inbound message actually changed consentStatus. */
  consentChanged: boolean;
  skippedReason?: string;
}

/**
 * Process one inbound Twilio message.
 *
 * Unknown numbers: the platform cannot know the sender's time zone, and the
 * schema comment warns that guessing is how a 3am text happens. We do NOT
 * invent a zone and do NOT use a platform default. Instead the contact is
 * created with the documented empty-string unknown-zone sentinel (the same
 * sentinel the legacy one-to-one path uses), which makes every outbound attempt
 * fail closed with NO_TIME_ZONE. This is strictly safer than dropping the
 * message: a STOP from an unknown number is still recorded against the phone
 * number, and a future consent grant cannot silently resurrect a STOP.
 */
export async function handleInboundSms(
  input: HandleInboundInput
): Promise<InboundHandlingResult> {
  const now = input.now ?? new Date();
  const phone = normalizePhone(input.from);

  if (!phone) {
    await writeSmsAudit({
      action: 'SMS_INBOUND_RECEIVED',
      entityType: 'SmsContact',
      entityId: 'UNKNOWN',
      severity: 'WARNING',
      details: { reason: 'INVALID_FROM', phoneLast4: maskPhone(input.from) },
    });
    return {
      contactId: null,
      keyword: null,
      contactCreated: false,
      consentChanged: false,
      skippedReason: 'INVALID_FROM',
    };
  }

  let contact = await prisma.smsContact.findUnique({ where: { phone } });
  let contactCreated = false;

  if (!contact) {
    try {
      contact = await prisma.smsContact.create({
        data: {
          phone,
          // Empty string = "unknown time zone" sentinel. Not a guess; the
          // policy engine treats it as NO_TIME_ZONE.
          timeZone: '',
          consentStatus: 'UNKNOWN',
          lastInboundAt: now,
        },
      });
      contactCreated = true;
    } catch (error: any) {
      // Unique-phone race with a concurrent inbound/legacy create.
      if (error?.code === 'P2002') {
        contact = await prisma.smsContact.findUnique({ where: { phone } });
      } else {
        throw error;
      }
    }
  }

  if (!contact) {
    return {
      contactId: null,
      keyword: null,
      contactCreated: false,
      consentChanged: false,
      skippedReason: 'CONTACT_UNAVAILABLE',
    };
  }

  const keyword = classifyInboundKeyword(input.body);
  const previousConsentStatus = contact.consentStatus;
  let consentChanged = false;

  if (keyword) {
    const recorded = await recordConsentChange({
      contactId: contact.id,
      action: keyword,
      source: 'INBOUND_SMS',
      body: input.body,
      now,
      touchLastInbound: true,
    });
    // Used by the webhook to send at most ONE confirmation per revocation
    // (47 CFR 64.1200(a)(12) permits a single confirmation message) and none
    // when a repeated STOP changes nothing.
    consentChanged = recorded.contact.consentStatus !== previousConsentStatus;
  } else {
    const message = await prisma.smsMessage.create({
      data: {
        contactId: contact.id,
        direction: 'INBOUND',
        body: input.body,
        status: 'RECEIVED',
      },
    });

    await prisma.smsContact.update({
      where: { id: contact.id },
      data: { lastInboundAt: now },
    });

    await writeSmsAudit({
      action: 'SMS_INBOUND_RECEIVED',
      entityType: 'SmsContact',
      entityId: contact.id,
      correlationId: contact.id,
      severity: 'INFO',
      details: {
        messageId: message.id,
        phoneLast4: maskPhone(contact.phone),
        bodyLength: input.body.length,
      },
    });
  }

  if (keyword) {
    await writeSmsAudit({
      action: 'SMS_INBOUND_RECEIVED',
      entityType: 'SmsContact',
      entityId: contact.id,
      correlationId: contact.id,
      severity: 'INFO',
      details: {
        keyword,
        phoneLast4: maskPhone(contact.phone),
      },
    });
  }

  return { contactId: contact.id, keyword, contactCreated, consentChanged };
}

// ---------------------------------------------------------------------------
// Twilio webhook signatures
// ---------------------------------------------------------------------------

/**
 * Twilio signs the full request URL plus every POST parameter as
 * `key + value`, keys sorted alphabetically, concatenated with no separator,
 * HMAC-SHA1 keyed by the auth token, base64. Implemented with node:crypto so we
 * do not add the Twilio SDK to the request path.
 */
export function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, unknown>
): string {
  const payload =
    url +
    Object.keys(params)
      .filter((key) => typeof params[key] === 'string')
      .sort()
      .map((key) => `${key}${params[key] as string}`)
      .join('');

  return createHmac('sha1', authToken).update(payload, 'utf8').digest('base64');
}

export function verifyTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, unknown>,
  signature: string | undefined
): boolean {
  if (!signature) return false;

  const expected = computeTwilioSignature(authToken, url, params);
  const expectedBuffer = Buffer.from(expected, 'utf8');
  const providedBuffer = Buffer.from(signature, 'utf8');

  if (expectedBuffer.length !== providedBuffer.length) return false;
  return timingSafeEqual(expectedBuffer, providedBuffer);
}

/** The exact URL Twilio called, reconstructed from the incoming request. */
export function twilioRequestUrl(req: Request): string {
  const host = req.get('host') ?? 'localhost';
  return `${req.protocol}://${host}${req.originalUrl}`;
}

/** Escape the small set of characters TwiML requires in text nodes. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildTwiml(message?: string): string {
  const body = message ? `<Message>${escapeXml(message)}</Message>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
}
