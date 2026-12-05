# 0007 — Lease e-signature envelopes

- **Status:** Accepted
- **Date:** 2026-12-04
- **Area:** backend (`/api/leases/:leaseId/signing-envelopes`, `/api/signing`), dashboard lease detail + public signing page
- **Supersedes:** the legacy `/api/signatures/sign-document` surface (deleted)
- **Related:** [0001 — Compliance guardrails](0001-compliance-guardrails.md), [operator guide](../E_SIGNATURE.md)

## Context

The existing signing surface was an audit-log shim. `POST /api/signatures/sign-document` accepted a `userId` from the request body, never checked the caller or document ownership, collected no consent, and HMAC'd the typed string into an `AuditEntry`. It proved only that a request had been made.

A lease signature has to answer different questions: what exactly was signed, who signed it, did they mean to sign electronically, and can anyone later show that the record has not changed. The platform already had a `Lease` with terms, a `Document`/upload surface, rental tenancy helpers, and an append-only `AuditEntry`. It had no envelope, no per-party signature row, no token capability, and no certificate.

Constraints: no new dependency, additive schema only, no PDF pipeline, dashboard work in parallel against one contract, and no claim that the result is a legally qualified signature.

## Decision

1. **Snapshot the terms.** An envelope stores deterministic plain text plus `contentHash` and `contentVersion`. The text is built only from the lease, rental, and tenant rows; it adds no clause. The same inputs always produce byte-identical text, so the hash means "the terms at send time".
2. **One row per party.** `LeaseSignature` carries role, status, invited name/email, and the signature evidence. Tenant and landlord are separate rows; completion requires every row to be `SIGNED`.
3. **The tenant uses a capability token.** 32 random bytes, base64url, stored only as SHA-256. The raw token is returned once at creation and never by a read endpoint. Unknown and malformed tokens return the same 404.
4. **The landlord uses their JWT.** Countersigning requires an operator for the rental and a signature row whose `signerId` equals the caller. Role alone is not enough.
5. **Consent is explicit and recorded.** The API accepts only `consent: true`; it stores `consentAcceptedAt` and `consentVersion`. The typed name must match the invited name after trim/collapse/lowercase.
6. **Signing re-hashes the content in the transaction.** A row edited after sending fails with `ENVELOPE_TAMPERED` instead of silently changing what the next person signs.
7. **Completion freezes a certificate.** Fixed key order and role-sorted signatures make `sha256(JSON.stringify(certificate))` reproducible; the certificate endpoint recomputes both hashes and reports validity. This is tamper evidence, not tamper prevention.
8. **Signed records stay readable, signing does not.** `requireReadableSignature` admits `SENT` and `COMPLETED` (still enforcing expiry); `requireSignableSignature` admits only `SENT`. A signer can keep a copy without leaving the action open.
9. **Void requires a reason; expiry is lazy.** Only `SENT` envelopes can be voided. A `SENT` envelope past `expiresAt` becomes `EXPIRED` on read.
10. **The public page is outside the dashboard shell.** `/sign/:token` uses a separate axios client with no auth interceptor, so it neither attaches a stale operator token nor redirects a tenant to login.
11. **The old surface is deleted.** No compatibility shim: it was unsafe, and keeping it would keep the vulnerability.
12. **Signing is not lease activation.** `lease.signedDate` is stamped on completion, but `lease.status` is left to the existing activation workflow.

## Consequences

### Positive

- "What was signed" is a hash over deterministic text, not a mutable pointer to the current lease row.
- "Who signed" is a row bound to a tenant or to an authenticated landlord, with consent, time, IP, and user agent.
- A leaked database does not yield working signing links; a forwarded link is still a bearer credential, which the guide states plainly.
- Refusals are specific and non-destructive: tampered, already signed, declined, expired, voided, not signable.
- The tenant can read the completed record after signing, which the first draft got wrong (it returned 409 once the envelope completed).
- A certificate can be checked by anyone with API access; no external service is required.

### Negative

- **Possession is identity.** Email forwarding, a shared inbox, or a compromised mailbox defeats the tenant binding. There is no OTP or KBA.
- **No delivery or reminders.** The operator copies a link; the platform does not send it.
- **Public routes are unthrottled** because they are mounted in `app.ts` outside the router-level limiter.
- **No PDF or signature image.** The signed artifact is the text plus database rows.
- **Server trust.** Times, IP, and user agent are only as good as the server and proxy.
- **Certificate determinism depends on the builder.** A future field or reordering changes the hash; the version field is the migration hook.
- **Not a qualified signature.** No CA, timestamp authority, or audit attestation; legal sufficiency is a counsel question.

## Alternatives rejected

- **Keep the old endpoint and add checks.** It had no content to bind a signature to; retrofitting an envelope would be the same work with a vulnerable route left mounted.
- **Store the token in clear text.** A read-only database leak would become a signing capability.
- **Use a third-party e-sign vendor.** No credential or contract exists in this deployment; the envelope contract is vendor-neutral and can be swapped later.
- **Return 409 for completed envelopes.** It blocked the signer's own retention copy; split into readable vs signable instead.
- **Generate a PDF now.** It adds a rendering pipeline and a second artifact to keep in sync; the text record and hashes are the evidence layer first.
