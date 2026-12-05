# Lease e-signature

Phase 1 roadmap item T1.11 replaces the legacy "sign a document" endpoint with a lease signing envelope: a frozen copy of the terms, one signature row per party, a capability link for the tenant, and a certificate that can be verified after completion.

This is the operator and engineer guide. It describes what the code records and what it cannot prove. It is not legal advice; the questions for counsel are at the end.

Status of this change set: the envelope model, operator API, public signing API, dashboard countersign panel, public signing page, tests, and this guide ship together. There is no email delivery, reminder, or PDF generation (§9).

## 1. The problem this replaces

The old surface was `POST /api/signatures/sign-document`. It read a `userId` from the request body, hash-HMAC'd a typed string into an `AuditEntry`, and did nothing else. Specifically, it did not:

- authenticate that the caller was the user it named;
- check that the caller had any relationship to the document;
- record consent to electronic signature;
- bind the signature to the content that was signed;
- keep a per-party record of who had signed and who had not;
- make the signed record readable to the signer afterwards.

The result looked like evidence — an audit row with a hash — without being evidence of anything. An envelope closes those gaps by construction: the content is frozen and hashed, each party has a row bound to one signer, the tenant's link is a secret stored only as a hash, and completion produces a certificate whose hash is recomputable from the rows.

## 2. The model

Three rows carry the workflow:

| Row | What it means |
|---|---|
| `LeaseSigningEnvelope` | One immutable snapshot of the lease terms for one lease: plain-text `content`, its `contentHash`, `contentVersion`, status, expiry, and (after completion) the certificate JSON and its hash. |
| `LeaseSignature` | One party's participation. `role` is `TENANT` or `LANDLORD`; status is `INVITED`, `VIEWED`, `SIGNED`, or `DECLINED`. The tenant row gets a one-way `tokenHash`, plus `typedName`, `consentAcceptedAt`, `consentVersion`, `contentHashAtSigning`, IP, and user agent when signed. |
| `AuditEntry` | Append-only events: created, viewed, signed, declined, completed, voided. `entityType` is `LeaseSigningEnvelope`, `correlationId` is the envelope id. |

Schema: `backend/prisma/schema.prisma` (enums at :3122-3140, envelope at :3143, signature at :3169). Migration: `backend/prisma/migrations/20261204180000_add_lease_signing`.

An envelope is created with status `SENT` and an expiry (default 7 days, 1–90 allowed). Only one `SENT` envelope may exist per lease at a time. Voiding requires a reason. Expiry is lazy: a `SENT` envelope past `expiresAt` becomes `EXPIRED` on the next read.

### What the signed text is

`buildLeaseAgreement` (`backend/src/services/leaseSigning.service.ts:153`) renders a deterministic plain-text record from rows that already exist:

- property address, unit, city, state, ZIP;
- tenant name;
- lease start and end dates (UTC date-only, so the hash does not depend on the server's timezone);
- monthly rent and security deposit;
- the lease's `leaseTerms` text, or an explicit "no additional terms were recorded" line;
- one consent paragraph stating that this record restates the terms and adds no clause.

The service invents no clause and makes no legal conclusion. The same lease + rental + tenant always produce byte-identical text, which is what lets `contentHash` mean "the terms as they were at send time".

## 3. The flow

```
operator creates envelope
  -> snapshot content + sha256, status SENT, tenant token (returned once)
  -> shares the /sign/<token> link with the tenant
tenant opens the link
  -> GET/POST view: first view marks VIEWED, audits ESIGN_ENVELOPE_VIEWED
tenant types name + consents
  -> server re-hashes stored content inside the transaction
       mismatch -> 409 ENVELOPE_TAMPERED, no signature
  -> signature row SIGNED + typed name, consent time/version, content hash,
     IP, user agent
  -> if every party signed: COMPLETED + certificate + certificateHash,
     lease.signedDate = completedAt
landlord countersigns (authenticated, in the dashboard)
  -> same checks; only the row whose signerId matches the JWT is accepted
```

### Operator API

All routes require a JWT and rental tenancy: ADMIN, or the rental's manager, owner, or creator. They are mounted at `/api/leases/:leaseId/signing-envelopes` before the generic `/api/leases` router (`backend/src/routes/index.ts:111-117`).

| Method | Path | Result |
|---|---|---|
| `POST` | `/` | 201 envelope + one-time invitation `{ token, url, expiresAt, signerName, signerEmail }`; 400 `INVALID_EXPIRY_IN_DAYS`; 403 `FORBIDDEN`; 404 `LEASE_NOT_FOUND`; 409 `ACTIVE_ENVELOPE_EXISTS` |
| `GET` | `/` | 200 `{ items }`, newest first; no token material |
| `GET` | `/:envelopeId` | 200 envelope with content and parties |
| `POST` | `/:envelopeId/sign` | 200 `{ envelope, completed }`; 400 `CONSENT_REQUIRED`/`INVALID_TYPED_NAME`; 403 `FORBIDDEN`; 409 `ENVELOPE_NOT_SIGNABLE` |
| `POST` | `/:envelopeId/void` | 200 voided envelope; 400 `VOID_REASON_REQUIRED`; 409 `ENVELOPE_NOT_VOIDABLE` |
| `GET` | `/:envelopeId/certificate` | 200 `{ certificate, certificateHash, valid, checks }` |

The invitation token is `randomBytes(32).toString('base64url')`; only `sha256(token)` is stored. The raw token appears once, in the create response. No read endpoint returns it.

### Public API

Mounted at `/api/signing` (`backend/src/app.ts:173`). These routes take no JWT; the token in the path is the capability. They are allowlisted in `backend/src/middleware/requireAuth.ts:153`, which matters because `app.use('/api', requireAuth)` runs before the mount.

| Method | Path | Result |
|---|---|---|
| `GET` | `/:token` | 200 public payload; 404 unknown/malformed token (identical response); 409 not signable; 410 expired token or envelope |
| `POST` | `/:token/view` | 200 same payload; first view records `VIEWED`; idempotent |
| `POST` | `/:token/sign` | 200; 400 consent/typed name; 409 `ENVELOPE_TAMPERED`, `ALREADY_SIGNED`, `SIGNATURE_DECLINED` |
| `POST` | `/:token/decline` | 200; optional reason; 409 if already signed or declined |

The public payload contains the content, its hash and version, expiry, the lease's money/dates, the signer's role/name/status, and a party status list without user ids. `publicPayload` is `backend/src/services/leaseSigning.service.ts:302`.

A completed envelope stays readable through the same token: `requireReadableSignature` (:787) allows `SENT` and `COMPLETED` but still enforces expiry, while signing and declining use `requireSignableSignature` (:755). That is the retention behavior — the signer can keep or print the record they signed — without leaving the signing action open.

## 4. What a signature records

`applySignature` (:955) runs in a transaction. Before writing the signature it re-computes `sha256(envelope.content)` and compares it with `envelope.contentHash`. A mismatch aborts with `ENVELOPE_TAMPERED`; the database row cannot be edited to change what the next party signs.

Each signed row stores:

- the exact typed name (validated against the invited name after trimming, collapsing spaces, and lowercasing — case and spacing do not fail, a different name does);
- `consentAcceptedAt` (server clock) and `consentVersion` (`1.0.0`);
- `contentHashAtSigning`, which should equal the envelope hash;
- IP address and user agent as supplied by Express;
- `signedAt`.

On completion the service writes `certificate` and `certificateHash`, and sets `lease.signedDate`. It deliberately leaves `lease.status` alone: signing a record is not the same product decision as activating or terminating a lease.

### The certificate

`buildCertificate` (:246) returns a fixed-shape object: version, envelope/lease ids, content hash and version, the lease facts, and one entry per signature (role, name, email, signed time, typed name, consent time, content hash at signing, IP, user agent). Keys are written in a fixed order and signatures are sorted TENANT then LANDLORD, so `sha256(JSON.stringify(certificate))` is reproducible even though Postgres JSONB does not preserve key order.

`GET .../certificate` recomputes the hash from the current rows and reports `valid` plus two checks: does the stored content still hash to `contentHash`, and does the rebuilt certificate hash match `certificateHash`. Editing either the content or a signature after completion makes the check fail.

This is tamper **evidence**, not tamper prevention: someone with database write access can change rows. The point is that the change is detectable against the certificate the parties received.

## 5. The operator experience

`dashboard/src/pages/LeaseDetail.tsx:194` adds an **E-signature** tab that renders `dashboard/src/components/ESignPanel.tsx`:

- create an envelope (default expiry), then copy the one-time tenant link — the panel holds the token only in component state and never writes it to storage or the URL;
- see each party's status;
- countersign, with a dialog requiring the typed name and an explicit ESIGN/UETA consent checkbox;
- void with a required reason;
- request the certificate and see whether both hash checks pass, with a note that this is not legal advice.

The countersign button is shown only to the party whose `signerId` matches the signed-in user (email fallback for older rows), because the backend accepts no one else.

## 6. The tenant experience

`/sign/:token` is a public route (`dashboard/src/App.tsx:143-149`) outside `ProtectedRoute` and the dashboard layout. `dashboard/src/pages/PublicSignPage.tsx`:

- calls `POST /api/signing/:token/view` on load, so the operator can see that the link was opened;
- shows the lease summary, the full agreement text, and party statuses;
- requires a typed full name and the consent checkbox before enabling **Sign document**;
- offers **Decline to sign** with an optional reason;
- after completion, keeps the signed text readable and explains that the link can no longer sign.

The public page uses its own axios client without the dashboard's auth interceptors: a stale bearer token must not be attached, and a 401/404 must not redirect a tenant to the operator login screen.

## 7. Security properties and limits

Properties:

- The token is a 256-bit random capability, stored only as a SHA-256 digest. A database dump does not yield working links.
- Unknown and malformed tokens get the same 404, so the endpoint is not an oracle for "valid format, wrong secret".
- Tenant signing is bound to `lease.tenantId`; a token cannot be used to sign as the landlord.
- Landlord countersigning is bound to the authenticated user matching the signature row, not merely to an operator role.
- Every state change is audited; audit failures are logged and swallowed so they cannot roll back a committed signature.
- The public payload never includes user ids, emails, or token material.

Limits:

- **The link is a bearer credential.** Anyone who receives the forwarded link can read and sign as the tenant. There is no email verification, one-time code, knowledge-based authentication, or identity document check. The typed name is a declaration, not proof of identity.
- **No delivery.** The API returns a link; it does not send email or SMS, and there is no reminder or resend flow.
- **No rate limiting on the public router.** It is mounted in `app.ts` outside the limiter configured in `routes/index.ts`. Token guessing is impractical at 256 bits, but per-IP throttling is still a follow-up.
- **Server clock and request metadata.** `signedAt`, consent time, IP, and user agent are whatever the server and proxy report.
- **No PDF, no visual signature image.** The record is plain text plus rows; printing is the browser's job.
- **Certificate hashes are recomputed, not stored as signed bytes.** JSONB key order makes storing the literal string unreliable; determinism comes from the fixed builder.
- **Expiry is lazy.** Nothing sweeps expired envelopes in the background; status changes on read.
- **Not a qualified signature provider.** There is no certificate authority, timestamp authority, or auditor attestation. Whether this satisfies a given statute is a counsel question.

## 8. Audit trail

Actions written directly to `AuditEntry` (`writeAudit`, service :339): `ESIGN_ENVELOPE_CREATED`, `ESIGN_ENVELOPE_VIEWED`, `ESIGN_ENVELOPE_SIGNED`, `ESIGN_ENVELOPE_DECLINED`, `ESIGN_ENVELOPE_COMPLETED`, `ESIGN_ENVELOPE_VOIDED`. Each carries `entityType = "LeaseSigningEnvelope"`, `entityId = correlationId = envelopeId`, and a compact JSON detail object (role, completion flag, IP where relevant). The service uses `prisma.auditEntry.create` rather than `auditService` because the correlation id is not part of the mocked helper's shape in tests.

## 9. Gaps and follow-ups

1. Email/SMS delivery, reminders, and resend are not built.
2. Public endpoints are unthrottled (above).
3. Signer identity is asserted by possession of the link, not verified.
4. No PDF export and no signature image.
5. `LEASE_NOT_READY` exists as defense-in-depth but is unreachable while `Lease.tenantId` is a required FK.
6. `Lease.signedDate` has a schema default `now()` from before this feature, so it stamps lease creation until completion overwrites it.
7. `lease.status` is intentionally untouched; a separate activation step is still required.
8. The legacy endpoint is deleted, not deprecated. Any external caller of `/api/signatures/sign-document` is broken by design.

## 10. Questions for counsel

1. Does a typed-name + checkbox + audit-trail record satisfy ESIGN/UETA for residential leases in the states we operate in, or is a specific disclosure or signature format required?
2. What retention period applies to the certificate and the signed content, and must the tenant be able to download a copy after the lease ends?
3. Is the current consent wording sufficient, and does it need state-specific notices?
4. For jurisdictions with consumer-signature rules, is a bearer link acceptable, or is an identity challenge required?
5. Does countersigning by a property manager (rather than the named landlord) require a power-of-attorney or delegated-signature record?
6. Are there local requirements to file, record, or deliver a signed lease copy after completion?
