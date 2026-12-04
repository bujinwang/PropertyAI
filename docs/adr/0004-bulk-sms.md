# 0004 — Bulk SMS behind a TCPA consent chokepoint

- **Status:** Accepted
- **Date:** 2026-12-04
- **Area:** backend (`/api/sms`), dashboard Messaging → Bulk SMS
- **Supersedes:** nothing (supersedes the unchecked `sendSms` path in behaviour only)
- **Related:** [0001 — Compliance guardrails](0001-compliance-guardrails.md), [docs/BULK_SMS.md](../BULK_SMS.md), `deliverables/software-company/propertyai-gtm-free-tier-spec-2026-09-17.md` §5.2-5.3

## Context

The platform already sent SMS, one message at a time, with no compliance layer. `backend/src/services/smsService.ts` called Twilio directly; `notificationService.ts`, `legalNotice.service.ts`, `reminderService.ts` and `communication.service.ts` (the second raw Twilio client, reached from `triage.service.ts` for vendor alerts) all used it. Nothing checked whether the recipient had agreed to receive texts, nothing honoured STOP, nothing knew the recipient's local time, and nothing kept a record that a message had been sent or refused. The GTM specification calls this a live TCPA exposure at statutory damages of $500-$1,500 per message (§5.2) and asks for a consent ledger, opt-out engine and quiet hours before bulk sending is offered at all (§5.3).

Two constraints shaped the design. The platform has no Twilio credentials and no A2P 10DLC registration in this environment, so a design that needs a provider round-trip to be testable would be untestable. And the existing one-to-one callers must keep working: an SMS is a side channel next to an email or a push notification, and a policy refusal there must not turn a maintenance reminder into a 500.

## Decision

Add a compliance engine in `backend/src/services/smsCompliance.service.ts` and route every outbound message through it. The HTTP surface is `backend/src/routes/sms.routes.ts` → `backend/src/controllers/sms.controller.ts`; the transport is `backend/src/services/smsProvider.ts`.

1. **The ledger is the product, the send is a side effect.** Every attempt writes an `SmsMessage` row, including refusals: `BLOCKED` with a `blockedReason` (`NO_CONSENT`, `OPTED_OUT`, `NO_TIME_ZONE`, `QUIET_HOURS`, `RATE_LIMITED`, `PROVIDER_NOT_CONFIGURED`) or `FAILED` with a generic `errorMessage`. A refusal that leaves no trace is indistinguishable from a message that was never attempted, which is exactly the record a complaint requires.
2. **Consent is a state machine with an append-only event log.** `SmsContact.consentStatus` is `UNKNOWN` | `OPTED_IN` | `OPTED_OUT`; `UNKNOWN` fails closed. Every transition writes an `SmsConsentEvent` (action, source, exact disclosure text, IP, user agent, actor). Contacts are never deleted by the send path, and a new phone number starts `UNKNOWN` even when created implicitly by a legacy caller.
3. **Policy order names the fixable problem.** `evaluateSendPolicy` (`smsCompliance.service.ts:161`) checks `OPTED_OUT` → `NO_CONSENT` → `NO_TIME_ZONE` → `QUIET_HOURS` → `RATE_LIMITED`. The reason is shown to an operator, so an unknown-consent contact must report `NO_CONSENT` rather than the incidental missing time zone behind it. There is no admin override: an override is a bypass with a UI, and the recipient's clock and consent are not the operator's to waive.
4. **Quiet hours are the recipient's, 08:00-21:00 local, and fail closed.** `SmsContact.timeZone` is required, using `''` as the sentinel for "unknown"; `getLocalHour` (`:131`) resolves it with `Intl.DateTimeFormat` and treats a bad zone as no zone. Storing a default (`UTC`) would silently text someone at 03:00 and look compliant while doing it.
5. **The legacy path returns a refusal instead of throwing.** `sendSms` (`backend/src/services/smsService.ts`) now returns `{status: 'SENT' | 'BLOCKED' | 'FAILED'}`. A policy block is a value, so email/push/legal-notice flows continue; a provider failure still throws `SmsProviderError` because the caller asked for a delivery and did not get one.
6. **The transport is swappable and lazy.** `smsProvider.ts` defines a one-method `SmsProvider`; the Twilio implementation reads `config.twilio` and `require('twilio')` inside `send`. The old module-scope `twilio(undefined, undefined)` made importing the service throw when credentials were missing; keeping the SDK lazy is what lets the suite run with a fake and no network.
7. **Campaigns are bounded and synchronous in v1.** `MAX_CAMPAIGN_RECIPIENTS` defaults to 200 (`SMS_MAX_CAMPAIGN_RECIPIENTS`), sends are sequential, and the response carries per-recipient results plus `sentCount`/`blockedCount`/`failedCount`. A queue would be the right shape for thousands of recipients; at 200 the synchronous path keeps the operator's screen and the database in agreement.
8. **Webhooks are public routes with their own authentication.** Twilio cannot present a JWT, so `/api/sms/webhooks/*` is added to `PUBLIC_API_PATHS` in `backend/src/middleware/requireAuth.ts` and the handlers verify an HMAC-SHA1 signature over the exact URL plus sorted form parameters (`verifyTwilioSignature`, `smsCompliance.service.ts:900`). Missing `TWILIO_AUTH_TOKEN` → 503; missing or wrong signature → 403; both fail closed. The handlers always answer 200 TwiML so Twilio does not retry a message the platform has already recorded.
9. **Inbound messages are the opt-out engine, and the keyword list is the federal list.** STOP, QUIT, END, REVOKE, OPT OUT, CANCEL, UNSUBSCRIBE are the seven standardized words in 47 CFR 64.1200(a)(10)(ii); STOPALL, STOP ALL and UNSUB are carrier-industry extras. Plain-language requests ("please stop texting me", "take me off this list") are also `OPT_OUT` because (a)(11) requires reasonable means to be honoured unless exclusive means was disclosed. A revocation verb must be paired with a messaging object, so "stop by tomorrow" is still an ordinary message. START/YES/UNSTOP → `OPT_IN`, HELP/INFO → `HELP`; anything else is stored as `RECEIVED`. The opt-out confirmation is sent once per revocation and persisted as an outbound `SmsMessage` (`provider: 'twilio_twiml'`), because a confirmation that exists only in a TwiML response is invisible to the ledger.
10. **Every send, block and consent change is audited as `ComplianceType.TCPA`.** `writeSmsAudit` prefers `auditService.logComplianceAction` and falls back to a direct `AuditEntry` row; details carry reason codes, the last four digits of the phone and a short body excerpt — not the full number and not the full message.
11. **Tenancy is per contact, and contact-less contacts are admin-only.** A contact belongs to a rental or to the operator (`rentalId null`). Rental contacts require manager/owner/creator access; null-rental contacts are visible only to `ADMIN`; a campaign validates every contact id and refuses the batch (403, naming the ids) if any is out of scope.
12. **The dashboard is an operator convenience, not a compliance boundary.** `dashboard/src/pages/Messaging/BulkSmsPage.tsx` records consent only through "Record opt-in" with evidence text; adding a contact does not imply consent.

## Consequences

**Positive**

- Every outbound SMS has a row, a reason, and an audit entry; a refused message is a first-class outcome.
- The compliance rules are unit-testable without Twilio, and the HTTP surface is testable without a network (20 tests, `backend/src/__tests__/sms-compliance.test.ts`).
- The legacy one-to-one callers are covered by the same ledger without changing their signatures.
- Quiet hours, opt-out and consent are enforced by construction on every path, including vendor alerts.

**Negative**

- The policy is conservative in ways operators will notice: a legacy contact with no time zone and no recorded consent can no longer be texted at all. That is intentional, but it is a support burden.
- Campaigns are synchronous and capped at 200; there is no scheduling, no retry, no template/merge field, and no segment targeting yet.
- A2P 10DLC registration is an external process and is not implemented; until it is, US carriers will filter or block traffic regardless of what the platform records.
- Consent capture is only as good as its evidence. The API accepts a source and disclosure text from an operator; nothing verifies that the tenant actually agreed.
- The opt-out engine only sees webhooks. If a provider delivery report or inbound message is lost, the platform does not know about the STOP until the next one arrives.
- Plain-language revocation detection is a small set of phrasings with a length bound, not an intent classifier. "Please cancel" is stored and not acted on; the research note's smallest honest fix is a human review queue that defaults to opt-out, which does not exist yet.
- Message bodies are stored in plaintext for the ledger's sake; there is no retention policy or redaction beyond the audit excerpt.

**Rejected alternatives**

- *Block bulk sending but leave one-to-one untouched.* Rejected: the exposure is per message, not per endpoint, and the legacy path is the larger surface.
- *Default `timeZone` to UTC.* Rejected: it converts "unknown" into a wrong answer that passes the quiet-hours check.
- *Trust a client-supplied consent flag on send.* Rejected: the flag would be the only evidence, and it would live in the sender's request.
- *Let admins override quiet hours.* Rejected: consent and the recipient's clock are not operator choices; an override would be the first thing a regulator asks about.
- *Queue campaigns behind BullMQ in v1.* Rejected for now: at 200 recipients the synchronous path is simpler and the operator sees per-recipient results immediately.
