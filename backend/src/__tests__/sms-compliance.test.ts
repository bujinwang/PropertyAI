import http from 'http';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { SmsConsentStatus, UserRole } from '@prisma/client';
import { app } from '../app';
import { prisma } from '../config/database';
import { config } from '../config/config';
import { resetDatabase } from './testDb';
import {
  classifyInboundKeyword,
  computeTwilioSignature,
  evaluateSendPolicy,
  getLocalHour,
  segmentsFor,
  SMS_MIN_INTERVAL_SECONDS,
} from '../services/smsCompliance.service';
import { setSmsProviderForTests } from '../services/smsProvider';

/**
 * TCPA bulk-SMS suite: policy engine + HTTP surface + Twilio webhooks.
 *
 * No network: the provider is replaced with a jest.fn(). No wall-clock
 * dependence for quiet hours: the policy engine is unit-tested with fixed
 * instants, and HTTP tests only need a zone whose CURRENT local hour is inside
 * the allowed window (selected at runtime).
 */

let server: http.Server;
const fakeSend = jest.fn();

const signToken = (id: string, role: UserRole): string =>
  jwt.sign({ id, role }, process.env.JWT_SECRET as string, { expiresIn: '1h' });

const ZONE_CANDIDATES = [
  'UTC',
  'America/Edmonton',
  'America/New_York',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Europe/London',
  'Europe/Berlin',
  'Africa/Johannesburg',
  'Asia/Dubai',
  'Asia/Kolkata',
  'Asia/Tokyo',
  'Asia/Shanghai',
  'Australia/Sydney',
  'Pacific/Auckland',
];

function zoneWhere(predicate: (hour: number) => boolean, now = new Date()): string {
  for (const zone of ZONE_CANDIDATES) {
    const hour = getLocalHour(zone, now);
    if (hour !== null && predicate(hour)) return zone;
  }
  throw new Error('No candidate time zone matched the requested local hour');
}

function allowedZone(): string {
  return zoneWhere((hour) => hour >= 8 && hour < 21);
}

let phoneCounter = 0;
function nextPhone(): string {
  phoneCounter += 1;
  return `+1416555${String(1000 + phoneCounter).padStart(4, '0')}`;
}

function serverBaseUrl(): string {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server is not listening on a port');
  return `http://127.0.0.1:${address.port}`;
}

describe('TCPA bulk SMS', () => {
  let manager: { id: string; token: string };
  let tenant: { id: string; token: string };
  let rentalId: string;
  let twilioToken: string;
  let originalTwilioToken: string | undefined;

  const makeUser = async (email: string, role: UserRole) => {
    const user = await prisma.user.create({
      data: {
        email,
        password: 'not-a-real-hash',
        firstName: role,
        lastName: 'SmsFixture',
        role,
      },
    });
    return { id: user.id, token: signToken(user.id, role) };
  };

  const makeContact = async (overrides: {
    phone?: string;
    timeZone?: string;
    consentStatus?: SmsConsentStatus;
    rentalId?: string | null;
    lastOutboundAt?: Date | null;
  } = {}) =>
    prisma.smsContact.create({
      data: {
        phone: overrides.phone ?? nextPhone(),
        timeZone: overrides.timeZone ?? allowedZone(),
        consentStatus: overrides.consentStatus ?? SmsConsentStatus.UNKNOWN,
        rentalId: overrides.rentalId === undefined ? rentalId : overrides.rentalId,
        lastOutboundAt: overrides.lastOutboundAt ?? null,
      },
    });

  beforeAll(async () => {
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    await resetDatabase(prisma);

    manager = await makeUser('sms-manager@example.com', UserRole.PROPERTY_MANAGER);
    tenant = await makeUser('sms-tenant@example.com', UserRole.TENANT);

    // The rental API is the trusted way to create an owned rental.
    const rentalResponse = await request(server)
      .post('/api/rentals')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({
        title: 'SMS Compliance Rental',
        address: '10 Consent Way',
        city: 'Edmonton',
        state: 'AB',
        zipCode: 'T5K0A1',
        propertyType: 'HOUSE',
        rent: 2000,
      });
    expect(rentalResponse.status).toBe(201);
    rentalId = rentalResponse.body.data.id;

    twilioToken = 'test-twilio-auth-token';
    originalTwilioToken = config.twilio.authToken;
    config.twilio.authToken = twilioToken;

    setSmsProviderForTests({
      name: 'fake',
      // The cast keeps the fake's jest.Mock surface available for assertions.
      send: fakeSend as unknown as (input: { to: string; body: string }) => Promise<{ sid: string; status: string }>,
    });
  });

  beforeEach(() => {
    fakeSend.mockReset();
    fakeSend.mockResolvedValue({ sid: `SM_${Date.now()}_${Math.random().toString(36).slice(2)}`, status: 'queued' });
  });

  afterAll(async () => {
    config.twilio.authToken = originalTwilioToken;
    setSmsProviderForTests(null);
    await prisma.$disconnect();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // -------------------------------------------------------------------------
  // Policy engine (deterministic; no HTTP, no wall clock)
  // -------------------------------------------------------------------------

  describe('evaluateSendPolicy', () => {
    const optedIn = {
      timeZone: 'America/Edmonton',
      consentStatus: SmsConsentStatus.OPTED_IN,
      lastOutboundAt: null,
    };

    it('allows an OPTED_IN contact at 11:00 local time', () => {
      // 18:00Z = 11:00 MST (Edmonton, December).
      const result = evaluateSendPolicy({
        contact: optedIn,
        now: new Date('2026-12-04T18:00:00Z'),
      });
      expect(result).toEqual({ allowed: true });
    });

    it('blocks QUIET_HOURS at 03:00 recipient-local time', () => {
      // 10:00Z = 03:00 MST.
      const result = evaluateSendPolicy({
        contact: optedIn,
        now: new Date('2026-12-04T10:00:00Z'),
      });
      expect(result).toEqual({ allowed: false, reason: 'QUIET_HOURS' });
    });

    it('blocks NO_TIME_ZONE when the zone is empty or not a real IANA name', () => {
      expect(
        evaluateSendPolicy({
          contact: { ...optedIn, timeZone: '' },
          now: new Date('2026-12-04T18:00:00Z'),
        })
      ).toEqual({ allowed: false, reason: 'NO_TIME_ZONE' });

      expect(
        evaluateSendPolicy({
          contact: { ...optedIn, timeZone: 'Not/AZone' },
          now: new Date('2026-12-04T18:00:00Z'),
        })
      ).toEqual({ allowed: false, reason: 'NO_TIME_ZONE' });
    });

    it('reports the fixable problem first: OPTED_OUT, then NO_CONSENT, then NO_TIME_ZONE', () => {
      const now = new Date('2026-12-04T18:00:00Z');

      expect(
        evaluateSendPolicy({
          contact: { ...optedIn, timeZone: '', consentStatus: SmsConsentStatus.OPTED_OUT },
          now,
        })
      ).toEqual({ allowed: false, reason: 'OPTED_OUT' });

      expect(
        evaluateSendPolicy({
          contact: { ...optedIn, timeZone: '', consentStatus: SmsConsentStatus.UNKNOWN },
          now,
        })
      ).toEqual({ allowed: false, reason: 'NO_CONSENT' });

      expect(
        evaluateSendPolicy({
          contact: { ...optedIn, timeZone: '', consentStatus: SmsConsentStatus.OPTED_IN },
          now,
        })
      ).toEqual({ allowed: false, reason: 'NO_TIME_ZONE' });
    });

    it('blocks RATE_LIMITED inside the interval and allows after it', () => {
      const now = new Date('2026-12-04T18:00:00Z');

      expect(
        evaluateSendPolicy({
          contact: { ...optedIn, lastOutboundAt: new Date('2026-12-04T17:59:30Z') },
          now,
          minIntervalSeconds: SMS_MIN_INTERVAL_SECONDS,
        })
      ).toEqual({ allowed: false, reason: 'RATE_LIMITED' });

      expect(
        evaluateSendPolicy({
          contact: { ...optedIn, lastOutboundAt: new Date('2026-12-04T17:58:00Z') },
          now,
          minIntervalSeconds: SMS_MIN_INTERVAL_SECONDS,
        })
      ).toEqual({ allowed: true });
    });
  });

  describe('segmentsFor', () => {
    it('uses 160/153 GSM-7 segment boundaries', () => {
      expect(segmentsFor('a'.repeat(160))).toBe(1);
      expect(segmentsFor('a'.repeat(161))).toBe(2);
      // 320 / 153 = 2.09 -> 3, not ceil(320 / 160) = 2.
      expect(segmentsFor('a'.repeat(320))).toBe(3);
    });

    it('uses 70/67 UCS-2 segment boundaries', () => {
      // \u00e9 is outside printable ASCII, so the heuristic treats it as UCS-2.
      expect(segmentsFor('\u00e9'.repeat(70))).toBe(1);
      expect(segmentsFor('\u00e9'.repeat(71))).toBe(2);
      expect(segmentsFor('\u00e9'.repeat(320))).toBe(5);
    });
  });

  // -------------------------------------------------------------------------
  // Outbound messages
  // -------------------------------------------------------------------------

  it('blocks an UNKNOWN consent with 409 NO_CONSENT and never calls the provider', async () => {
    const contact = await makeContact({ consentStatus: SmsConsentStatus.UNKNOWN });

    const response = await request(server)
      .post('/api/sms/messages')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ contactId: contact.id, body: 'Hello there' });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('MESSAGE_BLOCKED');
    expect(response.body.error.reason).toBe('NO_CONSENT');
    expect(fakeSend).not.toHaveBeenCalled();

    const message = await prisma.smsMessage.findFirst({ where: { contactId: contact.id } });
    expect(message).not.toBeNull();
    expect(message!.status).toBe('BLOCKED');
    expect(message!.blockedReason).toBe('NO_CONSENT');
  });

  it('blocks an OPTED_OUT contact with reason OPTED_OUT', async () => {
    const contact = await makeContact({ consentStatus: SmsConsentStatus.OPTED_OUT });

    const response = await request(server)
      .post('/api/sms/messages')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ contactId: contact.id, body: 'Please come back' });

    expect(response.status).toBe(409);
    expect(response.body.error.reason).toBe('OPTED_OUT');
    expect(fakeSend).not.toHaveBeenCalled();
  });

  it('blocks a contact with no usable time zone', async () => {
    const contact = await makeContact({
      timeZone: '',
      consentStatus: SmsConsentStatus.OPTED_IN,
    });

    const response = await request(server)
      .post('/api/sms/messages')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ contactId: contact.id, body: 'Unknown local clock' });

    expect(response.status).toBe(409);
    expect(response.body.error.reason).toBe('NO_TIME_ZONE');
    expect(fakeSend).not.toHaveBeenCalled();
  });

  it('sends to an OPTED_IN contact during allowed local hours', async () => {
    const contact = await makeContact({
      timeZone: allowedZone(),
      consentStatus: SmsConsentStatus.OPTED_IN,
    });

    const response = await request(server)
      .post('/api/sms/messages')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ contactId: contact.id, body: 'Your maintenance visit is confirmed.' });

    expect(response.status).toBe(201);
    expect(response.body.data.sent).toBe(true);
    expect(response.body.data.message.status).toBe('SENT');
    expect(response.body.data.message.segments).toBe(1);
    expect(fakeSend).toHaveBeenCalledTimes(1);
    expect(fakeSend.mock.calls[0][0]).toEqual({
      to: contact.phone,
      body: 'Your maintenance visit is confirmed.',
    });

    const updated = await prisma.smsContact.findUnique({ where: { id: contact.id } });
    expect(updated!.lastOutboundAt).not.toBeNull();
  });

  it('requires authentication on the operator surface (401)', async () => {
    const response = await request(server).post('/api/sms/campaigns').send({});
    expect(response.status).toBe(401);
  });

  it('forbids a TENANT from creating a campaign (403)', async () => {
    const response = await request(server)
      .post('/api/sms/campaigns')
      .set('Authorization', `Bearer ${tenant.token}`)
      .send({ contactIds: ['anything'], body: 'hello' });

    expect(response.status).toBe(403);
  });

  it('reports campaign tallies when one of three contacts has no consent', async () => {
    const allowed = allowedZone();
    const contacts = await Promise.all([
      makeContact({ timeZone: allowed, consentStatus: SmsConsentStatus.OPTED_IN }),
      makeContact({ timeZone: allowed, consentStatus: SmsConsentStatus.OPTED_IN }),
      makeContact({ timeZone: allowed, consentStatus: SmsConsentStatus.UNKNOWN }),
    ]);

    const response = await request(server)
      .post('/api/sms/campaigns')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({
        name: 'Winter notice',
        rentalId,
        contactIds: contacts.map((contact) => contact.id),
        body: 'Water will be shut off on Friday.',
      });

    expect(response.status).toBe(201);
    const { campaign, results } = response.body.data;
    expect(campaign.recipientCount).toBe(3);
    expect(campaign.sentCount).toBe(2);
    expect(campaign.blockedCount).toBe(1);
    expect(campaign.failedCount).toBe(0);
    expect(campaign.status).toBe('COMPLETED');
    expect(campaign.completedAt).not.toBeNull();

    expect(results).toHaveLength(3);
    const blocked = results.find((row: { status: string }) => row.status === 'BLOCKED');
    expect(blocked.reason).toBe('NO_CONSENT');
    expect(fakeSend).toHaveBeenCalledTimes(2);
  });

  it('returns 502 on provider failure without leaking the provider error', async () => {
    const contact = await makeContact({
      timeZone: allowedZone(),
      consentStatus: SmsConsentStatus.OPTED_IN,
    });
    const secret = 'provider account AC-super-secret-123 failed';

    fakeSend.mockRejectedValueOnce(new Error(secret));

    const response = await request(server)
      .post('/api/sms/messages')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ contactId: contact.id, body: 'This one fails' });

    expect(response.status).toBe(502);
    expect(response.body.error.code).toBe('SMS_PROVIDER_UNAVAILABLE');
    expect(JSON.stringify(response.body)).not.toContain('AC-super-secret-123');

    const failed = await prisma.smsMessage.findFirst({
      where: { contactId: contact.id, status: 'FAILED' },
    });
    expect(failed).not.toBeNull();
    expect(failed!.errorMessage).not.toContain('AC-super-secret-123');
  });

  // -------------------------------------------------------------------------
  // Inbound webhook (public, signature-authenticated)
  // -------------------------------------------------------------------------

  it('processes an inbound STOP with a valid signature and no Authorization header', async () => {
    const contact = await makeContact({ consentStatus: SmsConsentStatus.OPTED_IN });
    const params = { From: contact.phone, Body: '  stop ' };
    const url = `${serverBaseUrl()}/api/sms/webhooks/twilio/inbound`;
    const signature = computeTwilioSignature(twilioToken, url, params);

    const response = await request(server)
      .post('/api/sms/webhooks/twilio/inbound')
      .set('X-Twilio-Signature', signature)
      .type('form')
      .send(params);

    expect(response.status).toBe(200);
    expect(response.type).toMatch(/xml/);
    expect(response.text).toContain('<Response>');
    expect(response.text).toContain('<Message>');

    const updated = await prisma.smsContact.findUnique({ where: { id: contact.id } });
    expect(updated!.consentStatus).toBe('OPTED_OUT');
    expect(updated!.optedOutAt).not.toBeNull();

    const events = await prisma.smsConsentEvent.findMany({ where: { contactId: contact.id } });
    expect(events).toHaveLength(1);
    expect(events[0].action).toBe('OPT_OUT');
    expect(events[0].source).toBe('INBOUND_SMS');
    expect(events[0].body).toBe('  stop ');
  });

  it('rejects a wrong or missing webhook signature with 403 and no state change', async () => {
    const contact = await makeContact({ consentStatus: SmsConsentStatus.OPTED_IN });
    const params = { From: contact.phone, Body: 'STOP' };
    const path = '/api/sms/webhooks/twilio/inbound';

    const wrong = await request(server)
      .post(path)
      .set('X-Twilio-Signature', 'not-a-valid-signature')
      .type('form')
      .send(params);
    expect(wrong.status).toBe(403);

    const missing = await request(server).post(path).type('form').send(params);
    // 403, not 401: the global allowlist must let the request reach signature
    // verification rather than locking it behind the JWT guard.
    expect(missing.status).toBe(403);

    const unchanged = await prisma.smsContact.findUnique({ where: { id: contact.id } });
    expect(unchanged!.consentStatus).toBe('OPTED_IN');
    expect(await prisma.smsConsentEvent.count({ where: { contactId: contact.id } })).toBe(0);
  });

  it('returns 503 and changes nothing when TWILIO_AUTH_TOKEN is unconfigured', async () => {
    const contact = await makeContact({ consentStatus: SmsConsentStatus.OPTED_IN });
    const params = { From: contact.phone, Body: 'STOP' };
    const path = '/api/sms/webhooks/twilio/inbound';

    config.twilio.authToken = undefined;
    try {
      const response = await request(server)
        .post(path)
        .set('X-Twilio-Signature', 'anything')
        .type('form')
        .send(params);

      expect(response.status).toBe(503);

      const unchanged = await prisma.smsContact.findUnique({ where: { id: contact.id } });
      expect(unchanged!.consentStatus).toBe('OPTED_IN');
      expect(await prisma.smsConsentEvent.count({ where: { contactId: contact.id } })).toBe(0);
    } finally {
      config.twilio.authToken = twilioToken;
    }
  });

  it('lists campaigns as { items, total } for the operator', async () => {
    const contacts = await Promise.all([
      makeContact({ timeZone: allowedZone(), consentStatus: SmsConsentStatus.OPTED_IN }),
      makeContact({ timeZone: allowedZone(), consentStatus: SmsConsentStatus.OPTED_IN }),
    ]);

    const created = await request(server)
      .post('/api/sms/campaigns')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ name: 'List shape', rentalId, contactIds: contacts.map((c) => c.id), body: 'Hello' });
    expect(created.status).toBe(201);

    const response = await request(server)
      .get('/api/sms/campaigns')
      .set('Authorization', `Bearer ${manager.token}`);

    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.data)).toBe(false);
    expect(Array.isArray(response.body.data.items)).toBe(true);
    expect(typeof response.body.data.total).toBe('number');
    expect(response.body.data.items.map((c: { id: string }) => c.id)).toContain(
      created.body.data.campaign.id
    );
  });

  it('returns campaign detail as { campaign, messages } with lower-case keys', async () => {
    const contacts = await Promise.all([
      makeContact({ timeZone: allowedZone(), consentStatus: SmsConsentStatus.OPTED_IN }),
      makeContact({ timeZone: allowedZone(), consentStatus: SmsConsentStatus.OPTED_IN }),
    ]);

    const created = await request(server)
      .post('/api/sms/campaigns')
      .set('Authorization', `Bearer ${manager.token}`)
      .send({ name: 'Detail shape', rentalId, contactIds: contacts.map((c) => c.id), body: 'Hello' });
    expect(created.status).toBe(201);

    const response = await request(server)
      .get(`/api/sms/campaigns/${created.body.data.campaign.id}`)
      .set('Authorization', `Bearer ${manager.token}`);

    expect(response.status).toBe(200);
    expect(response.body.data.campaign.id).toBe(created.body.data.campaign.id);
    expect(Array.isArray(response.body.data.messages)).toBe(true);
    expect(response.body.data.messages).toHaveLength(2);
    expect(response.body.data.messages[0].contactId).toBeTruthy();
    // The ORM relation name must not leak onto the wire.
    expect(response.body.data.campaign.Messages).toBeUndefined();
    expect(response.body.data.messages).toBeDefined();
  });

  it('treats "please stop texting me" as a revocation, not ordinary inbound mail', async () => {
    const contact = await makeContact({ consentStatus: SmsConsentStatus.OPTED_IN });
    const params = { From: contact.phone, Body: 'please stop texting me' };
    const url = `${serverBaseUrl()}/api/sms/webhooks/twilio/inbound`;

    const response = await request(server)
      .post('/api/sms/webhooks/twilio/inbound')
      .set('X-Twilio-Signature', computeTwilioSignature(twilioToken, url, params))
      .type('form')
      .send(params);

    expect(response.status).toBe(200);
    expect(response.text).toContain('unsubscribed');

    const updated = await prisma.smsContact.findUnique({ where: { id: contact.id } });
    expect(updated!.consentStatus).toBe('OPTED_OUT');

    // The TwiML confirmation is an outbound text; it must exist in the ledger.
    const confirmation = await prisma.smsMessage.findFirst({
      where: { contactId: contact.id, provider: 'twilio_twiml', direction: 'OUTBOUND' },
    });
    expect(confirmation).not.toBeNull();
    expect(confirmation!.status).toBe('SENT');
  });

  it('sends at most one opt-out confirmation for repeated STOP messages', async () => {
    const contact = await makeContact({ consentStatus: SmsConsentStatus.OPTED_IN });
    const url = `${serverBaseUrl()}/api/sms/webhooks/twilio/inbound`;
    const post = (body: string) => {
      const params = { From: contact.phone, Body: body };
      return request(server)
        .post('/api/sms/webhooks/twilio/inbound')
        .set('X-Twilio-Signature', computeTwilioSignature(twilioToken, url, params))
        .type('form')
        .send(params);
    };

    expect((await post('STOP')).text).toContain('unsubscribed');
    const second = await post('STOP');

    expect(second.status).toBe(200);
    expect(second.text).not.toContain('unsubscribed');

    const confirmations = await prisma.smsMessage.count({
      where: { contactId: contact.id, provider: 'twilio_twiml', direction: 'OUTBOUND' },
    });
    expect(confirmations).toBe(1);
  });

  describe('classifyInboundKeyword', () => {
    it('recognises all seven federal standardized revocation words', () => {
      for (const word of [
        'stop',
        'quit',
        'end',
        'revoke',
        'opt out',
        'cancel',
        'unsubscribe',
      ]) {
        expect(classifyInboundKeyword(word)).toBe('OPT_OUT');
      }
      expect(classifyInboundKeyword('  OPT   OUT ')).toBe('OPT_OUT');
    });

    it('recognises plain-language revocation requests', () => {
      expect(classifyInboundKeyword('please stop texting me')).toBe('OPT_OUT');
      expect(classifyInboundKeyword("don't text me again")).toBe('OPT_OUT');
      expect(classifyInboundKeyword('take me off this list')).toBe('OPT_OUT');
      expect(classifyInboundKeyword('stop bothering me')).toBe('OPT_OUT');
    });

    it('does not read ordinary property messages as revocation', () => {
      expect(classifyInboundKeyword('can you stop by tomorrow at 5?')).toBeNull();
      expect(classifyInboundKeyword('please cancel my maintenance request')).toBeNull();
      expect(classifyInboundKeyword('the water is still off')).toBeNull();
    });

    it('keeps opt-in and help keywords working', () => {
      expect(classifyInboundKeyword('START')).toBe('OPT_IN');
      expect(classifyInboundKeyword('unstop')).toBe('OPT_IN');
      expect(classifyInboundKeyword('HELP')).toBe('HELP');
    });
  });
});
