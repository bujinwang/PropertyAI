import api from './api';

/**
 * Dashboard client for the Phase 1 TCPA-compliant bulk SMS endpoints
 * (/api/sms). Every method resolves with a discriminated result instead of
 * throwing: a 409 MESSAGE_BLOCKED and a 409 CONTACT_EXISTS are designed
 * answers the UI has to render, not transport failures.
 *
 * The wire shapes below mirror the agreed contract exactly. Request bodies are
 * built field-by-field so an accidental extra key on a caller's object can
 * never reach the backend.
 */

export type SmsConsentStatus = 'UNKNOWN' | 'OPTED_IN' | 'OPTED_OUT';

export type SmsConsentAction = 'OPT_IN' | 'OPT_OUT' | 'HELP';

/** GET /api/sms/contacts row. */
export interface SmsContact {
  id: string;
  phone: string;
  name: string | null;
  timeZone: string;
  consentStatus: SmsConsentStatus;
  consentSource: string | null;
  consentCapturedAt: string | null;
  optedOutAt: string | null;
  lastInboundAt: string | null;
  lastOutboundAt: string | null;
  rentalId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** POST /api/sms/contacts body. Only these fields may be sent. */
export interface CreateSmsContactPayload {
  phone: string;
  name?: string;
  timeZone: string;
  rentalId?: string;
  consentSource?: string;
  consentText?: string;
}

/** POST /api/sms/contacts/:id/consent body. */
export interface RecordSmsConsentPayload {
  action: SmsConsentAction;
  source: string;
  body?: string;
}

/** POST /api/sms/messages body. */
export interface SendSmsMessagePayload {
  contactId: string;
  body: string;
}

/**
 * 201 body of POST /api/sms/messages. The contract only pins the sent flag;
 * the message payload itself is not used by the dashboard, so it stays
 * unknown rather than inventing fields.
 */
export interface SendSmsMessageData {
  sent: true;
  message: unknown;
}

/** Campaign fields returned by the campaign endpoints. */
export interface SmsCampaign {
  id: string;
  name: string | null;
  body: string;
  status: string;
  recipientCount: number;
  sentCount: number;
  blockedCount: number;
  failedCount: number;
  createdAt: string;
  completedAt: string | null;
}

/**
 * GET /api/sms/campaigns -> { success, data: { items, total? } }, newest
 * first and scoped to the operator's own campaigns.
 */
export interface SmsCampaignPage {
  items: SmsCampaign[];
  total?: number;
}

/** One row of POST /api/sms/campaigns -> data.results. */
export interface SmsCampaignRecipientResult {
  contactId: string;
  status: string;
  reason?: string | null;
}

/** POST /api/sms/campaigns body. Only these fields may be sent. */
export interface CreateSmsCampaignPayload {
  name?: string;
  rentalId?: string;
  contactIds: string[];
  body: string;
}

export interface SendSmsCampaignData {
  campaign: SmsCampaign;
  results: SmsCampaignRecipientResult[];
}

/**
 * GET /api/sms/campaigns/:id returns the campaign together with its messages.
 * Message rows are not used by this dashboard yet, so they are kept as opaque
 * records instead of guessed at.
 */
export interface SmsCampaignDetail {
  campaign: SmsCampaign;
  messages: Record<string, unknown>[];
}

/**
 * Every outcome the SMS UI needs to distinguish. The blocked branch carries
 * the exact backend reason code (NO_CONSENT, OPTED_OUT, QUIET_HOURS,
 * RATE_LIMITED, NO_TIME_ZONE, PROVIDER_NOT_CONFIGURED).
 */
export type SmsResult<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'blocked'; reason: string }
  | { kind: 'conflict' }
  | { kind: 'invalid'; message: string }
  | { kind: 'forbidden' }
  | { kind: 'notFound' }
  | { kind: 'unavailable' }
  | { kind: 'error'; message: string };

/** The non-ok half of SmsResult, convenient for shared failure rendering. */
export type SmsFailure = Exclude<SmsResult<unknown>, { kind: 'ok' }>;

interface FailureBody {
  success?: boolean;
  message?: string;
  code?: string;
  reason?: string;
  error?: {
    code?: string;
    message?: string;
    reason?: string;
  };
}

const INVALID_CODE_MESSAGES: Record<string, string> = {
  INVALID_PHONE: 'Enter a valid phone number in E.164 format (for example +15551234567).',
  INVALID_TIME_ZONE: 'Select a valid IANA time zone for the contact.',
};

const BLOCK_REASON_COPY: Record<string, string> = {
  NO_CONSENT: 'This contact has no documented opt-in.',
  OPTED_OUT: 'This contact replied STOP and has opted out.',
  QUIET_HOURS: "It is outside 08:00-21:00 in the recipient's local time zone.",
  RATE_LIMITED: 'The per-recipient sending rate limit was reached. Try again later.',
  NO_TIME_ZONE: 'This contact has no time zone on file, so quiet hours cannot be enforced.',
  PROVIDER_NOT_CONFIGURED: 'The SMS provider is not configured for this environment.',
};

/** Human copy for a block reason, always keeping the exact code visible. */
export function describeBlockReason(reason: string): string {
  const copy = BLOCK_REASON_COPY[reason] || 'The message was blocked for an unspecified reason.';
  return copy + ' (' + reason + ')';
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

const readNestedString = (
  payload: FailureBody | undefined,
  key: 'code' | 'message' | 'reason'
): string | null => {
  if (!payload) return null;
  const error = payload.error;
  if (isRecord(error)) {
    const nested = readOptionalString(error[key]);
    if (nested) return nested;
  }
  return readOptionalString(payload[key]);
};

const readFailureBody = (error: unknown): FailureBody | undefined => {
  const candidate = error as
    | { response?: { data?: unknown } }
    | null
    | undefined;
  const data = candidate?.response?.data;
  return isRecord(data) ? (data as FailureBody) : undefined;
};

const readStatus = (error: unknown): number | null => {
  const candidate = error as { response?: { status?: unknown } } | null | undefined;
  const status = candidate?.response?.status;
  return typeof status === 'number' ? status : null;
};

/**
 * Map any axios failure to a result. Only run for non-2xx responses or a
 * transport failure, so this function never throws.
 */
const failure = <T>(error: unknown, fallback: string): SmsResult<T> => {
  const status = readStatus(error);
  const payload = readFailureBody(error);
  const code = readNestedString(payload, 'code');
  const providedMessage = readNestedString(payload, 'message');

  if (status === null) {
    console.error('[smsService] request failed without an HTTP response', error);
    return { kind: 'error', message: fallback };
  }

  if (status === 409) {
    if (code === 'MESSAGE_BLOCKED') {
      return {
        kind: 'blocked',
        reason: readNestedString(payload, 'reason') || 'NO_CONSENT',
      };
    }
    return { kind: 'conflict' };
  }

  if (status === 400) {
    const codeMessage = code ? INVALID_CODE_MESSAGES[code] : undefined;
    return {
      kind: 'invalid',
      message: providedMessage || codeMessage || fallback,
    };
  }

  if (status === 403) return { kind: 'forbidden' };
  if (status === 404) return { kind: 'notFound' };
  if (status === 502) return { kind: 'unavailable' };

  return {
    kind: 'error',
    message: providedMessage || fallback + ' (HTTP ' + status + ')',
  };
};

/** Unwrap { success, data } without trusting a malformed success envelope. */
const unwrap = <T>(
  response: { data?: unknown } | null | undefined,
  fallback: string
): SmsResult<T> => {
  const body = response?.data;
  if (!isRecord(body) || body.success !== true || body.data === undefined) {
    const message = isRecord(body) ? readOptionalString(body.message) : null;
    return { kind: 'error', message: message || fallback };
  }
  return { kind: 'ok', data: body.data as T };
};

/** Keep only explicitly supplied fields so omitted optionals stay absent. */
const compactBody = (entries: Record<string, unknown>): Record<string, unknown> => {
  const body: Record<string, unknown> = {};
  Object.keys(entries).forEach((key) => {
    if (entries[key] !== undefined) body[key] = entries[key];
  });
  return body;
};

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

/** GET /api/sms/contacts?rentalId= */
async function listContacts(rentalId: string): Promise<SmsResult<SmsContact[]>> {
  try {
    const response = await api.get('/sms/contacts', { params: { rentalId } });
    return unwrap<SmsContact[]>(response, 'Failed to load SMS contacts.');
  } catch (error) {
    return failure<SmsContact[]>(error, 'Failed to load SMS contacts.');
  }
}

/** POST /api/sms/contacts (201; 409 CONTACT_EXISTS; 400 INVALID_PHONE / INVALID_TIME_ZONE). */
async function createContact(
  payload: CreateSmsContactPayload
): Promise<SmsResult<SmsContact>> {
  const body = compactBody({
    phone: payload.phone,
    name: payload.name,
    timeZone: payload.timeZone,
    rentalId: payload.rentalId,
    consentSource: payload.consentSource,
    consentText: payload.consentText,
  });

  try {
    const response = await api.post('/sms/contacts', body);
    return unwrap<SmsContact>(response, 'Failed to add the SMS contact.');
  } catch (error) {
    return failure<SmsContact>(error, 'Failed to add the SMS contact.');
  }
}

/** POST /api/sms/contacts/:id/consent */
async function recordConsent(
  contactId: string,
  payload: RecordSmsConsentPayload
): Promise<SmsResult<SmsContact>> {
  const body = compactBody({
    action: payload.action,
    source: payload.source,
    body: payload.body,
  });

  try {
    const response = await api.post(
      '/sms/contacts/' + encodeURIComponent(contactId) + '/consent',
      body
    );
    return unwrap<SmsContact>(response, 'Failed to record the consent change.');
  } catch (error) {
    return failure<SmsContact>(error, 'Failed to record the consent change.');
  }
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** POST /api/sms/messages (201; 409 MESSAGE_BLOCKED; 502 SMS_PROVIDER_UNAVAILABLE). */
async function sendMessage(
  payload: SendSmsMessagePayload
): Promise<SmsResult<SendSmsMessageData>> {
  const body = { contactId: payload.contactId, body: payload.body };

  try {
    const response = await api.post('/sms/messages', body);
    const result = unwrap<SendSmsMessageData>(
      response,
      'The SMS provider returned an unexpected response.'
    );
    if (result.kind !== 'ok') return result;
    if (result.data?.sent !== true) {
      return {
        kind: 'error',
        message: 'The SMS provider did not confirm that the message was sent.',
      };
    }
    return result;
  } catch (error) {
    return failure<SendSmsMessageData>(error, 'Failed to send the SMS message.');
  }
}

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------

/** GET /api/sms/campaigns (newest first, operator-scoped). */
async function listCampaigns(): Promise<SmsResult<SmsCampaignPage>> {
  try {
    const response = await api.get('/sms/campaigns');
    return unwrap<SmsCampaignPage>(response, 'Failed to load SMS campaigns.');
  } catch (error) {
    return failure<SmsCampaignPage>(error, 'Failed to load SMS campaigns.');
  }
}

/** POST /api/sms/campaigns (201). */
async function createCampaign(
  payload: CreateSmsCampaignPayload
): Promise<SmsResult<SendSmsCampaignData>> {
  const body = compactBody({
    name: payload.name,
    rentalId: payload.rentalId,
    contactIds: payload.contactIds,
    body: payload.body,
  });

  try {
    const response = await api.post('/sms/campaigns', body);
    return unwrap<SendSmsCampaignData>(response, 'Failed to create the SMS campaign.');
  } catch (error) {
    return failure<SendSmsCampaignData>(error, 'Failed to create the SMS campaign.');
  }
}

const toCampaignDetail = (data: unknown): SmsCampaignDetail | null => {
  if (!isRecord(data)) return null;

  const flatCampaign: Record<string, unknown> = {};
  Object.keys(data).forEach((key) => {
    if (key !== 'messages') flatCampaign[key] = data[key];
  });

  const campaignCandidate = isRecord(data.campaign) ? data.campaign : flatCampaign;
  if (!isRecord(campaignCandidate) || typeof campaignCandidate.id !== 'string') {
    return null;
  }

  const messages = Array.isArray(data.messages)
    ? data.messages.filter(isRecord)
    : [];

  return {
    campaign: campaignCandidate as unknown as SmsCampaign,
    messages,
  };
};

/** GET /api/sms/campaigns/:id -> campaign + messages. */
async function getCampaign(id: string): Promise<SmsResult<SmsCampaignDetail>> {
  try {
    const response = await api.get('/sms/campaigns/' + encodeURIComponent(id));
    const result = unwrap<unknown>(response, 'Failed to load the SMS campaign.');
    if (result.kind !== 'ok') return result;

    const detail = toCampaignDetail(result.data);
    if (!detail) {
      return { kind: 'error', message: 'The SMS campaign response was malformed.' };
    }
    return { kind: 'ok', data: detail };
  } catch (error) {
    return failure<SmsCampaignDetail>(error, 'Failed to load the SMS campaign.');
  }
}

export const smsService = {
  listContacts,
  createContact,
  recordConsent,
  sendMessage,
  listCampaigns,
  createCampaign,
  getCampaign,
};

export default smsService;
