/**
 * Contract tests for the dashboard SMS client. The axios instance is mocked,
 * so these assert URL/params/body wiring and envelope unwrapping - not the
 * backend's behaviour.
 */
jest.mock('./api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

import api from './api';
import smsService, {
  describeBlockReason,
  type CreateSmsContactPayload,
  type SmsCampaign,
  type SmsContact,
} from './smsService';

const mockedGet = api.get as unknown as jest.Mock;
const mockedPost = api.post as unknown as jest.Mock;

const envelope = <T>(data: T) => ({ data: { success: true, data } });

const httpError = (status: number, data?: unknown) =>
  Object.assign(new Error('Request failed with status code ' + status), {
    response: { status, data },
  });

const contact: SmsContact = {
  id: 'contact-1',
  phone: '+15551234567',
  name: 'Alex Doe',
  timeZone: 'America/Edmonton',
  consentStatus: 'OPTED_IN',
  consentSource: 'SIGNED_LEASE',
  consentCapturedAt: '2026-12-01T12:00:00.000Z',
  optedOutAt: null,
  lastInboundAt: null,
  lastOutboundAt: null,
  rentalId: 'rental-1',
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
};

const campaign: SmsCampaign = {
  id: 'campaign-1',
  name: null,
  body: 'Lease renewal reminder',
  status: 'COMPLETED',
  recipientCount: 2,
  sentCount: 1,
  blockedCount: 1,
  failedCount: 0,
  createdAt: '2026-12-02T12:00:00.000Z',
  completedAt: '2026-12-02T12:00:05.000Z',
};

describe('smsService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('contacts', () => {
    it('lists contacts for a rental and forwards rentalId as a query param', async () => {
      mockedGet.mockResolvedValue(envelope([contact]));

      await expect(smsService.listContacts('rental-1')).resolves.toEqual({
        kind: 'ok',
        data: [contact],
      });
      expect(mockedGet).toHaveBeenCalledWith('/sms/contacts', {
        params: { rentalId: 'rental-1' },
      });
    });

    it('creates a contact with only the required fields when optionals are absent', async () => {
      mockedPost.mockResolvedValue(envelope(contact));

      await expect(
        smsService.createContact({ phone: '+15551234567', timeZone: 'America/Edmonton' })
      ).resolves.toEqual({ kind: 'ok', data: contact });

      expect(mockedPost).toHaveBeenCalledTimes(1);
      expect(mockedPost).toHaveBeenCalledWith('/sms/contacts', {
        phone: '+15551234567',
        timeZone: 'America/Edmonton',
      });
    });

    it('creates a contact with every documented optional field it is given', async () => {
      mockedPost.mockResolvedValue(envelope(contact));

      await smsService.createContact({
        phone: '+15551234567',
        name: 'Alex Doe',
        timeZone: 'America/Edmonton',
        rentalId: 'rental-1',
        consentSource: 'SIGNED_LEASE',
        consentText: 'I agree to receive SMS from PropertyFlow.',
      });

      expect(mockedPost).toHaveBeenCalledWith('/sms/contacts', {
        phone: '+15551234567',
        name: 'Alex Doe',
        timeZone: 'America/Edmonton',
        rentalId: 'rental-1',
        consentSource: 'SIGNED_LEASE',
        consentText: 'I agree to receive SMS from PropertyFlow.',
      });
    });

    it('never sends fields outside the documented contact contract', async () => {
      mockedPost.mockResolvedValue(envelope(contact));
      const contaminated = {
        phone: '+15551234567',
        timeZone: 'America/Edmonton',
        id: 'server-generated',
        consentStatus: 'OPTED_IN',
        updatedAt: '2026-12-01T12:00:00.000Z',
      } as CreateSmsContactPayload;

      await smsService.createContact(contaminated);

      expect(mockedPost).toHaveBeenCalledWith('/sms/contacts', {
        phone: '+15551234567',
        timeZone: 'America/Edmonton',
      });
    });

    it('maps the CONTACT_EXISTS conflict to the conflict branch', async () => {
      mockedPost.mockRejectedValue(httpError(409, { error: { code: 'CONTACT_EXISTS' } }));

      await expect(
        smsService.createContact({ phone: '+15551234567', timeZone: 'America/Edmonton' })
      ).resolves.toEqual({ kind: 'conflict' });
    });

    it('maps INVALID_PHONE to an invalid result with actionable copy', async () => {
      mockedPost.mockRejectedValue(httpError(400, { error: { code: 'INVALID_PHONE' } }));

      const result = await smsService.createContact({
        phone: '555',
        timeZone: 'America/Edmonton',
      });

      expect(result.kind).toBe('invalid');
      if (result.kind === 'invalid') {
        expect(result.message).toContain('phone number');
      }
    });

    it('maps INVALID_TIME_ZONE to an invalid result with actionable copy', async () => {
      mockedPost.mockRejectedValue(httpError(400, { error: { code: 'INVALID_TIME_ZONE' } }));

      const result = await smsService.createContact({
        phone: '+15551234567',
        timeZone: 'Mars/Olympus',
      });

      expect(result.kind).toBe('invalid');
      if (result.kind === 'invalid') {
        expect(result.message).toContain('time zone');
      }
    });

    it('prefers the backend message on a 400 when one is supplied', async () => {
      mockedPost.mockRejectedValue(
        httpError(400, { error: { code: 'INVALID_PHONE', message: 'Phone must be E.164.' } })
      );

      await expect(
        smsService.createContact({ phone: '555', timeZone: 'America/Edmonton' })
      ).resolves.toEqual({ kind: 'invalid', message: 'Phone must be E.164.' });
    });

    it('records consent with action, source, and the optional body', async () => {
      mockedPost.mockResolvedValue(envelope({ ...contact, consentStatus: 'OPTED_OUT' }));

      await smsService.recordConsent('contact-1', {
        action: 'OPT_OUT',
        source: 'MANAGER_MANUAL_ENTRY',
        body: 'STOP',
      });

      expect(mockedPost).toHaveBeenCalledWith('/sms/contacts/contact-1/consent', {
        action: 'OPT_OUT',
        source: 'MANAGER_MANUAL_ENTRY',
        body: 'STOP',
      });
    });

    it('omits the optional consent body and URL-encodes the contact id', async () => {
      mockedPost.mockResolvedValue(envelope(contact));

      await smsService.recordConsent('contact/1', {
        action: 'OPT_IN',
        source: 'SIGNED_LEASE',
      });

      expect(mockedPost).toHaveBeenCalledWith('/sms/contacts/contact%2F1/consent', {
        action: 'OPT_IN',
        source: 'SIGNED_LEASE',
      });
    });
  });

  describe('messages', () => {
    it('sends exactly contactId and body and unwraps the sent confirmation', async () => {
      const data = { sent: true as const, message: { id: 'message-1' } };
      mockedPost.mockResolvedValue(envelope(data));

      await expect(
        smsService.sendMessage({ contactId: 'contact-1', body: 'Hello', extra: 'ignored' } as never)
      ).resolves.toEqual({ kind: 'ok', data });

      expect(mockedPost).toHaveBeenCalledWith('/sms/messages', {
        contactId: 'contact-1',
        body: 'Hello',
      });
    });

    it.each([
      'NO_CONSENT',
      'OPTED_OUT',
      'QUIET_HOURS',
      'RATE_LIMITED',
      'NO_TIME_ZONE',
      'PROVIDER_NOT_CONFIGURED',
    ])('surfaces the exact MESSAGE_BLOCKED reason %s', async (reason) => {
      mockedPost.mockRejectedValue(
        httpError(409, { success: false, error: { code: 'MESSAGE_BLOCKED', reason } })
      );

      await expect(
        smsService.sendMessage({ contactId: 'contact-1', body: 'Hello' })
      ).resolves.toEqual({ kind: 'blocked', reason });
    });

    it('describes every documented block reason with its exact code', () => {
      expect(describeBlockReason('NO_CONSENT')).toContain('no documented opt-in');
      expect(describeBlockReason('NO_CONSENT')).toContain('NO_CONSENT');
      expect(describeBlockReason('OPTED_OUT')).toContain('STOP');
      expect(describeBlockReason('QUIET_HOURS')).toContain('08:00-21:00');
      expect(describeBlockReason('SOMETHING_NEW')).toContain('SOMETHING_NEW');
    });

    it('maps a 502 provider failure to the unavailable branch', async () => {
      mockedPost.mockRejectedValue(
        httpError(502, { error: { code: 'SMS_PROVIDER_UNAVAILABLE' } })
      );

      await expect(
        smsService.sendMessage({ contactId: 'contact-1', body: 'Hello' })
      ).resolves.toEqual({ kind: 'unavailable' });
    });

    it('maps 403 to forbidden and 404 to notFound', async () => {
      mockedPost.mockRejectedValueOnce(httpError(403, { message: 'No access' }));
      mockedPost.mockRejectedValueOnce(httpError(404, { message: 'Missing' }));

      await expect(
        smsService.sendMessage({ contactId: 'contact-1', body: 'Hello' })
      ).resolves.toEqual({ kind: 'forbidden' });
      await expect(
        smsService.sendMessage({ contactId: 'contact-1', body: 'Hello' })
      ).resolves.toEqual({ kind: 'notFound' });
    });

    it('returns an error result instead of throwing on a transport failure', async () => {
      mockedPost.mockRejectedValue(new Error('Network Error'));

      await expect(
        smsService.sendMessage({ contactId: 'contact-1', body: 'Hello' })
      ).resolves.toEqual({
        kind: 'error',
        message: 'Failed to send the SMS message.',
      });
      expect(console.error).toHaveBeenCalled();
    });

    it('reports an unexpected 500 with the backend message', async () => {
      mockedPost.mockRejectedValue(httpError(500, { message: 'Internal SMS failure' }));

      await expect(
        smsService.sendMessage({ contactId: 'contact-1', body: 'Hello' })
      ).resolves.toEqual({ kind: 'error', message: 'Internal SMS failure' });
    });
  });

  describe('campaigns', () => {
    it('lists the operator campaign history with its optional total', async () => {
      mockedGet.mockResolvedValue(envelope({ items: [campaign], total: 1 }));

      await expect(smsService.listCampaigns()).resolves.toEqual({
        kind: 'ok',
        data: { items: [campaign], total: 1 },
      });
      expect(mockedGet).toHaveBeenCalledWith('/sms/campaigns');
    });

    it('creates a campaign with only the documented fields and unwraps its results', async () => {
      const data = {
        campaign,
        results: [
          { contactId: 'contact-1', status: 'SENT' },
          { contactId: 'contact-2', status: 'BLOCKED', reason: 'NO_CONSENT' },
        ],
      };
      mockedPost.mockResolvedValue(envelope(data));

      await smsService.createCampaign({
        name: 'Renewals',
        rentalId: 'rental-1',
        contactIds: ['contact-1', 'contact-2'],
        body: 'Lease renewal reminder',
        status: 'ignored',
      } as never);

      expect(mockedPost).toHaveBeenCalledWith('/sms/campaigns', {
        name: 'Renewals',
        rentalId: 'rental-1',
        contactIds: ['contact-1', 'contact-2'],
        body: 'Lease renewal reminder',
      });
    });

    it('omits optional campaign name and rentalId when they are absent', async () => {
      mockedPost.mockResolvedValue(
        envelope({ campaign, results: [{ contactId: 'contact-1', status: 'SENT' }] })
      );

      await smsService.createCampaign({
        contactIds: ['contact-1'],
        body: 'Hello',
      });

      expect(mockedPost).toHaveBeenCalledWith('/sms/campaigns', {
        contactIds: ['contact-1'],
        body: 'Hello',
      });
    });

    it('unwraps GET campaign detail into campaign plus messages', async () => {
      mockedGet.mockResolvedValue(
        envelope({ campaign, messages: [{ id: 'message-1' }, { id: 'message-2' }] })
      );

      const detail = await smsService.getCampaign('campaign-1');

      expect(detail).toEqual({
        kind: 'ok',
        data: { campaign, messages: [{ id: 'message-1' }, { id: 'message-2' }] },
      });
      expect(mockedGet).toHaveBeenCalledWith('/sms/campaigns/campaign-1');
    });

    it('tolerates a campaign detail that is the campaign row with messages', async () => {
      mockedGet.mockResolvedValue(envelope({ ...campaign, messages: [] }));

      await expect(smsService.getCampaign('campaign-1')).resolves.toEqual({
        kind: 'ok',
        data: { campaign, messages: [] },
      });
    });

    it('returns an error result for a malformed success envelope', async () => {
      mockedGet.mockResolvedValue({ data: { success: true } });

      await expect(smsService.getCampaign('campaign-1')).resolves.toEqual({
        kind: 'error',
        message: 'Failed to load the SMS campaign.',
      });
    });
  });
});
