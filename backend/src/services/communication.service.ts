import sgMail from '@sendgrid/mail';
import { config } from '../config/config';
import { sendSms as sendCompliantSms } from './smsService';

class CommunicationService {
  private clientsReady = false;

  /**
   * Resolve the SendGrid client lazily, on first use.
   *
   * This used to also instantiate Twilio here, and this module instantiates the
   * service at import time. A missing SENDGRID_API_KEY therefore made importing
   * the module throw. SMS is now delegated to the compliant smsService pipeline
   * (lazy Twilio resolution lives in smsProvider.ts); only SendGrid remains.
   */
  private ensureClients(): void {
    if (this.clientsReady) return;
    if (!config.sendgrid.apiKey) {
      throw new Error('SendGrid API key is not defined');
    }
    sgMail.setApiKey(config.sendgrid.apiKey);
    this.clientsReady = true;
  }

  async sendSms(to: string, body: string) {
    // Route through the single TCPA-compliant chokepoint. No time zone is known
    // here, so the empty-string sentinel applies and the message is blocked
    // (NO_TIME_ZONE) rather than sent at a guessed local hour. Callers that
    // need delivery must supply a contact with a real zone through the
    // /api/sms pipeline.
    return sendCompliantSms(to, body, { timeZone: '' });
  }

  async sendEmail(to: string, subject: string, html: string) {
    this.ensureClients();
    if (!config.sendgrid.fromEmail) {
      throw new Error('SendGrid from email is not defined');
    }
    const msg = {
      to,
      from: config.sendgrid.fromEmail,
      subject,
      html,
    };
    return sgMail.send(msg);
  }
}

export const communicationService = new CommunicationService();
