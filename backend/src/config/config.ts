import * as dotenv from 'dotenv';

dotenv.config();

export const config = {
  google: {
    apiKey: process.env.GEMINI_API_KEY,
    clientEmail: process.env.GOOGLE_CLIENT_EMAIL,
    privateKey: process.env.GOOGLE_PRIVATE_KEY,
    projectId: process.env.GOOGLE_PROJECT_ID,
  },
  aws: {
    region: process.env.AWS_REGION,
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  },
  jwt: {
    secret: process.env.JWT_SECRET,
  },
  redis: {
    url: process.env.REDIS_URL,
    password: process.env.REDIS_PASSWORD,
  },
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY,
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  },
  paypal: {
    clientId: process.env.PAYPAL_CLIENT_ID,
    clientSecret: process.env.PAYPAL_CLIENT_SECRET,
  },
  plaid: {
    clientId: process.env.PLAID_CLIENT_ID,
    secret: process.env.PLAID_SECRET,
    env: process.env.PLAID_ENV || 'sandbox',
  },
  transunion: {
    apiKey: process.env.TRANSUNION_API_KEY,
  },
  experian: {
    apiKey: process.env.EXPERIAN_API_KEY,
  },
  zillow: {
    apiKey: process.env.ZILLOW_API_KEY,
  },
  apartmentsCom: {
    apiKey: process.env.APARTMENTS_COM_API_KEY,
  },
  twilio: {
    accountSid: process.env.TWILIO_ACCOUNT_SID,
    authToken: process.env.TWILIO_AUTH_TOKEN,
    fromNumber: process.env.TWILIO_FROM_NUMBER,
  },
  sendgrid: {
    apiKey: process.env.SENDGRID_API_KEY,
    fromEmail: process.env.SENDGRID_FROM_EMAIL,
  },
  sms: {
    // Brand name and support contact are carrier-vetting requirements for the
    // HELP reply (10DLC), not cosmetic copy. No defaults are invented: when the
    // support contact is unset the HELP reply omits that sentence rather than
    // publishing an address nobody reads.
    brandName: process.env.SMS_BRAND_NAME?.trim() || 'PropertyFlow AI',
    supportContact: process.env.SMS_SUPPORT_CONTACT?.trim() || '',
  },
};
