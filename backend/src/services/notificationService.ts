import { sendEmail } from './emailService';
import { sendSms } from './smsService';
import { sendPushNotification } from './pushNotificationService';

export const sendNotification = async (channel: 'email' | 'sms' | 'push', to: string, subject: string, message: string) => {
  switch (channel) {
    case 'email':
      await sendEmail(to, subject, message);
      break;
    case 'sms': {
      const outcome = await sendSms(to, message);
      if (outcome.status === 'BLOCKED') {
        // A compliance block is an expected outcome, not a delivery outage:
        // e.g. the recipient never opted in or is outside quiet hours. Log the
        // reason code only (never the number or body) and move on.
        console.warn(`SMS notification blocked by compliance policy: ${outcome.reason}`);
      } else if (outcome.status === 'FAILED') {
        console.warn(`SMS notification could not be sent: ${outcome.reason}`);
      }
      break;
    }
    case 'push':
      await sendPushNotification(to, subject, message);
      break;
    default:
      throw new Error(`Invalid notification channel: ${channel}`);
  }
};
