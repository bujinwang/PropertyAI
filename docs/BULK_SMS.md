# Bulk SMS (roadmap T2.10)

**Status:** shipped 2026-12-04. Backend `/api/sms`, dashboard Messaging → Bulk SMS.
**Related:** [ADR 0004](adr/0004-bulk-sms.md), [TCPA research note](research/tcpa-sms-compliance.md), [compliance guardrails](COMPLIANCE_GUARDRAILS.md).

## 1. The problem it replaces

The platform already sent SMS, one message at a time, through `backend/src/services/smsService.ts`, and four callers reached it: `notificationService.ts`, `legalNotice.service.ts`, `reminderService.ts`, and `communication.service.ts` (a second raw Twilio client, used by `triage.service.ts` for vendor alerts). None of them checked consent, honoured STOP, looked at the recipient's clock, or recorded that a message had been attempted.

That is a statutory exposure, not a code smell. The TCPA allows $500 per text, trebled to $1,500 for willful or knowing violations, with a four-year limitations period (47 U.S.C. §227(b)(3); 28 U.S.C. §1658(a)). Recent text-message class settlements range from $400,000 to $2.85M ([research note §6](research/tcpa-sms-compliance.md)). The GTM specification calls the unchecked path a live TCPA liability at §5.2 and asks for a consent ledger, opt-out engine and quiet hours before bulk sending is offered at all (§5.3).

The feature is therefore built in this order: the compliance engine first, bulk sending second, and the legacy one-to-one path routed through the engine rather than left beside it.

## 2. What ships

| Surface | Route | Auth |
|---|---|---|
| List contacts for a rental | `GET /api/sms/contacts?rentalId=` | JWT + rental tenancy |
| Create a contact (optional consent evidence) | `POST /api/sms/contacts` | JWT (+ admin for `rentalId`-less) |
| Record an opt-in/opt-out/help event | `POST /api/sms/contacts/:id/consent` | JWT + contact tenancy |
| Send one message | `POST /api/sms/messages` | JWT + contact tenancy |
| Create and send a campaign | `POST /api/sms/campaigns` | JWT + operator role + per-contact tenancy |
| List campaigns | `GET /api/sms/campaigns` | JWT + operator role, operator-scoped |
| Campaign detail (tallies + per-recipient rows) | `GET /api/sms/campaigns/:id` | JWT + rental access or creator |
| Twilio inbound (STOP/START/HELP) | `POST /api/sms/webhooks/twilio/inbound` | HMAC-SHA1 signature, no JWT |
| Twilio delivery status | `POST /api/sms/webhooks/twilio/status` | HMAC-SHA1 signature, no JWT |

Routes: `backend/src/routes/sms.routes.ts`, mounted at `backend/src/routes/index.ts:163`. The webhooks sit on `PUBLIC_API_PATHS` (`backend/src/middleware/requireAuth.ts:137`) because Twilio posts `application/x-www-form-urlencoded` and cannot present a bearer token; the handlers authenticate the request themselves.

Four tables carry the state (`backend/prisma/schema.prisma`): `SmsContact` (`:2883`), `SmsConsentEvent` (`:2914`), `SmsMessage` (`:2931`), `SmsCampaign` (`:2959`). Migrations: `20261204170000_add_sms_compliance_models`, `20261204170001_add_tcpa_compliance_type`.

## 3. The send policy

Every outbound message — single, campaign, legacy notification, vendor alert — passes `evaluateSendPolicy` (`backend/src/services/smsCompliance.service.ts:161`). It is pure: no database, no provider, injected clock. Rules, in order:

| # | Rule | Reason code | Why the order |
|---|---|---|---|
| 1 | Consent status is `OPTED_OUT` | `OPTED_OUT` | An explicit STOP always wins |
| 2 | Consent status is not `OPTED_IN` | `NO_CONSENT` | `UNKNOWN` is not consent; checked before time zone so the operator sees the fixable problem |
| 3 | `timeZone` is empty or not a real IANA name | `NO_TIME_ZONE` | Cannot prove the local hour, so cannot prove quiet hours |
| 4 | Recipient-local hour < 08:00 or >= 21:00 | `QUIET_HOURS` | 47 CFR 64.1200(c)(1), applied to every message, not just solicitations |
| 5 | Last outbound < 60 s ago | `RATE_LIMITED` | Abuse/deliverability control, not a legal rule |

Constants: `SMS_MIN_INTERVAL_SECONDS = 60` (`:38`), `QUIET_HOURS_START = 8` / `QUIET_HOURS_END = 21` (`:41`), `MAX_CAMPAIGN_RECIPIENTS` default 200 from `SMS_MAX_CAMPAIGN_RECIPIENTS` (`:51`).

Three deliberate choices:

- **No admin override.** Consent and the recipient's clock are not operator choices. An override would be the first thing a regulator asks about.
- **Unknown time zone fails closed.** `SmsContact.timeZone` is required; `''` is the documented "unknown" sentinel. A guessed zone is how a 03:00 text happens with a compliant-looking log. This is why an inbound-only contact can receive nothing until somebody records their zone — a cost accepted on purpose (gap 7 below).
- **Quiet hours are stricter than federal law.** 64.1200(c)(1) is written for telephone solicitations; the engine applies it to informational messages too, and blocks at exactly 21:00 rather than "after 9 p.m.". That removes a classification argument at the cost of after-hours emergency texts (gap 12).

## 4. The consent ledger

`SmsContact.consentStatus` is a cache; `SmsConsentEvent` is the record. Every transition — API opt-in, inbound STOP, inbound START — appends one immutable row with action, source, the exact body/disclosure text, IP, user agent and actor (`recordConsentChange`, `:345`, contact update + event insert in one transaction).

Creating a contact with `consentSource` **and** `consentText` records `OPTED_IN` plus the evidence row; creating one without them produces `UNKNOWN`, which cannot be messaged. A boolean "consented: true" is not accepted: a flag with no disclosure text is not evidence (`grantsConsent`, `sms.controller.ts:254`).

There is no delete path for contacts or events, and a blocked message is stored as an `SmsMessage` row with `blockedReason` so a refusal is distinguishable from a message that was never attempted.

## 5. Inbound messages and revocation

`classifyInboundKeyword` (`smsCompliance.service.ts:716`) runs on every inbound webhook:

- **Bare keyword** (case-insensitive, whitespace-collapsed): STOP, STOPALL, STOP ALL, UNSUB, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE, OPT OUT → `OPT_OUT`; START, YES, UNSTOP → `OPT_IN`; HELP, INFO → `HELP`.
- **Plain-language revocation** (`REVOCATION_PATTERNS`, `:695`): "please stop texting me", "don't text me again", "take me off this list", "stop bothering me" → `OPT_OUT`. A revocation verb must be paired with a messaging object (or an unambiguous phrase), so "can you stop by tomorrow" and "cancel my maintenance request" stay ordinary messages.
- Anything else is stored as an inbound `RECEIVED` message and audited; it is not interpreted.

All seven standardized words from 47 CFR 64.1200(a)(10)(ii) are present, which is what makes the "Reply STOP" footer an honest exclusive-means designation. Missing words were a P0 defect in the first build (REVOKE and OPT OUT were absent); the research note caught it.

**Confirmations.** The webhook replies with TwiML, not through the provider. Three constraints apply: the opt-out confirmation is sent **at most once per revocation** (64.1200(a)(12) permits a single confirmation), a repeated STOP gets an empty `<Response/>`, and every confirmation is persisted as an outbound `SmsMessage` with `provider: 'twilio_twiml'` (`recordConfirmationMessage`, `sms.controller.ts:155`) so the ledger has no hole. Confirmations do not touch `lastOutboundAt`, because they are not operator sends and must not start the 60-second interval.

HELP copy carries brand, message frequency, "Msg & data rates may apply", STOP instructions and, when `SMS_SUPPORT_CONTACT` is set, the support contact (`consentConfirmation`, `:125`; `config.sms`). The brand defaults to "PropertyFlow AI" via `SMS_BRAND_NAME`.

## 6. Webhooks and signatures

Both webhook handlers call `verifyTwilioRequest` (`sms.controller.ts:664`): 503 when `TWILIO_AUTH_TOKEN` is unset, 403 when the signature is missing or wrong, both before any database write. The signature is HMAC-SHA1 over the exact request URL plus every string POST parameter in alphabetical key order, base64-encoded, compared with `timingSafeEqual` (`verifyTwilioSignature`, `smsCompliance.service.ts:900`). The URL is reconstructed from `req.protocol`, `req.get('host')` and `req.originalUrl`; behind a proxy that rewrites `Host`, that reconstruction must match what Twilio signed or every webhook will 403.

Both handlers always answer 200, because a non-2xx makes Twilio retry and duplicate consent events. The status callback maps `delivered` → `DELIVERED` and `failed`/`undelivered` → `FAILED` on the `SmsMessage` matched by `providerSid`.

## 7. The legacy one-to-one path

`sendSms(to, body, options?)` in `backend/src/services/smsService.ts` is now a thin wrapper over `sendToContact` and returns `{status: 'SENT' | 'BLOCKED' | 'FAILED'}`. A policy refusal is a **value**, not an exception: a maintenance reminder whose SMS is blocked must still send its email and must not 500. A provider failure still throws `SmsProviderError`, because the caller asked for delivery and did not get it.

An unknown phone number is auto-created as `SmsContact` with `consentStatus: UNKNOWN` and `timeZone: options.timeZone ?? ''`. It is ledgered, and it fails closed on the next send. That is deliberate: a caller cannot mint consent by inventing a recipient.

The Twilio SDK is loaded lazily inside `smsProvider.ts`, so importing the module no longer throws when credentials are absent — the old module-scope `twilio(undefined, undefined)` made the whole service unimportable in a test process.

## 8. What it does not do: A2P 10DLC

The engine is a TCPA control. It is not a carrier registration, and registration is what decides whether messages arrive at all in late 2026. Missing entirely:

- Brand and campaign registration with The Campaign Registry (use case, sample messages, opt-in/CTA description, privacy-policy and terms URLs, HELP/STOP copy, message-frequency disclosure).
- Any check that the sending number maps to an approved brand/campaign, so an unregistered number fails at the carrier, not in this code.
- A campaign record that could answer a carrier audit: `SmsCampaign` stores name, body, rental, tallies and creator — no use case, no registration ids, no template version.
- Versioned HELP/STOP/opt-in templates. The copy is centralized in `consentConfirmation` but it is code, not a reviewable, versioned artifact.

Twilio requires `PrivacyPolicyUrl` and `TermsAndConditionsUrl` for new A2P 10DLC campaigns from 2026-06-30; T-Mobile's unvetted default tier is 2,000 messages/day/Brand; unregistered 10-digit traffic is blocked, not merely deprioritized ([research note §5](research/tcpa-sms-compliance.md)). None of that is implemented here.

## 9. Limits and open gaps

Severity: **P0** active legal exposure or lost messages, **P1** fails a carrier audit or a foreseeable dispute, **P2** evidence/ops hygiene.

| # | Gap | Sev | Status |
|---|---|---|---|
| 1 | REVOKE / OPT OUT missing from keywords | P0 | **fixed** in this change set (`:667`) |
| 2 | Plain-language revocation ignored | P0 | **partly fixed**: common phrasings are detected; ambiguous requests ("please cancel") are stored but not routed to a human queue and do not opt out |
| 3 | No exclusive-means disclosure stored; no proof every template ends in STOP | P1 | open — templates are operator-typed free text |
| 4 | HELP copy lacks a support contact when `SMS_SUPPORT_CONTACT` is unset | P1 | **partly fixed**: frequency and rates are always present; support contact is config |
| 5 | Campaign has no use case / frequency / CTA / registration ids | P1 | open — needs schema fields and a registration surface |
| 6 | No check that the sending number belongs to an approved 10DLC brand/campaign | P0 | open — carrier-side failure, not code-side |
| 7 | Time zone is unverified; inbound-created contacts can never be messaged | P1 | open — capture is an operator action, no first-inbound tz prompt |
| 8 | No double opt-in | P2 | open — no federal mandate found, carrier expectation only |
| 9 | Consent record lacks disclosure version, page URL, form id, scope/category | P2 | open |
| 10 | Opt-out confirmation hardcoded, bypasses policy, unpersisted | P2 | **fixed**: persisted, single per revocation, copy centralized |
| 11 | No state-law layer (Florida FTSA, Washington CEMA, others) | P1 | open — no state survey |
| 12 | After-hours emergency messaging is blocked | P2 (product) | accepted — do not add an override without its own consent category and review |

Other operational limits: campaigns are synchronous and capped at 200 recipients; there is no scheduling, retry, segment targeting or template/merge field; message bodies are stored in plaintext with no retention policy; and the opt-out engine only sees webhooks, so a lost inbound message is an unknown STOP until the next one arrives.

## 10. What not to claim

- Not "TCPA compliant" and not "guarantees compliance". The engine enforces a subset of controls; compliance is fact-specific and depends on state law, carrier rules and human process.
- Not "STOP is the only revocation we honour" — the seven standardized words and common plain-language requests are handled; ambiguous ones are not.
- Not "the 8-9 window is legally required for all texts" — it is applied as a risk choice.
- Not "area-code lookup gives a time zone" — no lookup exists, and it would be wrong for ported numbers.
- Not "the consent ledger is a safe harbor" — it is evidence, and only as good as the disclosure text and capture flow behind it.
- Not "10DLC is handled" — it is an external operational prerequisite with no code surface here.
- Not "the HELP reply meets carrier requirements" unless `SMS_SUPPORT_CONTACT` is configured and the copy is registered.
- Not "opt-out is global across channels" — this is SMS only; email, push and voice have separate consent state.

## 11. For counsel

1. Are rent reminders, maintenance notices and lease updates informational or telemarketing under 47 CFR 64.1200(f)(15) for our actual message mix, and does any campaign cross into marketing without written consent?
2. Is "Reply STOP to opt out" in every template a sufficient exclusive-means designation under 64.1200(a)(10), given that ambiguous plain-language requests are not auto-processed?
3. Which states in our operating footprint impose quiet hours, consent or retention rules stricter than federal (Florida FTSA, Washington CEMA, others)?
4. What retention period should consent and revocation records have, and does a litigation hold need to suspend any planned cleanup?
5. Does the confirmation copy (single opt-out confirmation, HELP text) satisfy carrier vetting and 64.1200(a)(12)?
6. For a 10DLC registration, which use case and opt-in flow should we describe, and what evidence must we be able to produce for each consent record?
