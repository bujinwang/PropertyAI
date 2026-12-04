import { config } from '../config/config';

/**
 * SMS transport abstraction.
 *
 * The compliance pipeline (smsCompliance.service.ts) owns consent, quiet hours,
 * rate limiting and the message ledger. A provider only knows how to put bytes
 * on the wire. Keeping that split means the Twilio SDK is never instantiated at
 * import time (the old smsService.ts bug class: `twilio(undefined, undefined)`
 * in module scope made importing the module throw when credentials were absent)
 * and tests can swap in a fake without any network access.
 */

export interface SmsProvider {
  name: string;
  send(input: { to: string; body: string }): Promise<{ sid: string; status: string }>;
}

/** The provider cannot send because its credentials/from-number are absent. */
export class SmsProviderNotConfiguredError extends Error {
  constructor(message = 'SMS provider is not configured') {
    super(message);
    this.name = 'SmsProviderNotConfiguredError';
  }
}

/**
 * Typed wrapper for a provider-side send failure. The legacy one-to-one
 * `sendSms` keeps throwing on provider failure (as it always did) but now the
 * error is identifiable instead of a raw Twilio exception.
 */
export class SmsProviderError extends Error {
  constructor(message = 'SMS provider send failed', readonly cause?: unknown) {
    super(message);
    this.name = 'SmsProviderError';
  }
}

class TwilioSmsProvider implements SmsProvider {
  name = 'twilio';

  async send(input: { to: string; body: string }): Promise<{ sid: string; status: string }> {
    // Read the config lazily, at call time. Importing this module must never
    // throw just because the process has no Twilio credentials.
    const { accountSid, authToken, fromNumber } = config.twilio;

    if (!accountSid || !authToken || !fromNumber) {
      throw new SmsProviderNotConfiguredError();
    }

    // Load the SDK lazily too, so a test process that installs a fake provider
    // never pays for (or depends on) the Twilio module.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const twilio = require('twilio');
    const client = twilio(accountSid, authToken);

    const message = await client.messages.create({
      body: input.body,
      from: fromNumber,
      to: input.to,
    });

    return {
      sid: String(message.sid),
      status: String(message.status ?? 'queued'),
    };
  }
}

const defaultProvider = new TwilioSmsProvider();

let testProvider: SmsProvider | null = null;
let testOverrideActive = false;

/**
 * Install a fake provider for tests. Pass `null` to restore the real one.
 * Deliberately module-level so the pipeline can be exercised without HTTP.
 */
export function setSmsProviderForTests(p: SmsProvider | null): void {
  testProvider = p;
  testOverrideActive = p !== null;
}

/**
 * Resolve the active provider. The default Twilio provider is constructed at
 * module load but performs all credential/SDK work inside `send`, so this never
 * throws for a missing configuration.
 */
export function getSmsProvider(): SmsProvider {
  return testOverrideActive && testProvider ? testProvider : defaultProvider;
}
