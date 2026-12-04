# TCPA / A2P 10DLC compliance: what the SMS engine does and does not buy us

**Status:** research note, 2026-12-04. Normative claims are tied to a primary source; anything I could not verify against a primary source is marked **UNVERIFIED**. This is engineering guidance for the team that shipped the engine, not legal advice.

**Scope:** the code as it stands today: backend/src/services/smsCompliance.service.ts, backend/src/services/smsService.ts, backend/src/controllers/sms.controller.ts, backend/src/services/smsProvider.ts. The engine enforces (a) consent status must be OPTED_IN, (b) 08:00-21:00 in the recipient's time zone with no override, (c) keyword opt-in/opt-out, (d) an append-only consent ledger, (e) a 60-second per-contact interval, (f) fail-closed sending when the provider is unconfigured.

## Verdict

- **On consent and quiet hours the engine is stricter than federal law. On revocation and 10DLC it is looser, and those are the two places where it can actually be sued or blocked.**
- **Revocation is the sharpest defect.** Federal rules name seven standardized revocation words, including "revoke" and "opt out". The engine recognizes five of the seven and only as a bare message, so "please stop texting me" is silently ignored. See 47 CFR 64.1200(a)(10)-(11).
- **The engine has no marketing/informational classification.** Rent reminders, maintenance notices and referral promos take the same path. Federal consent standards differ for the two categories (47 CFR 64.1200(a)(1)-(2), (f)(9); FCC 15-72 para. 9), so the engine cannot prove the right consent was captured for a marketing send.
- **Quiet hours are directionally right and legally conservative.** The federal 8 a.m.-9 p.m. window is written for "telephone solicitation" and measured at the called party's location (47 CFR 64.1200(c)(1)); the engine applies it to every message from the contact's recorded time zone. That is stricter, which is the safe direction, but it means the time zone field is now a hard operational dependency.
- **10DLC is still the gate that actually stops traffic in late 2026.** Brand and campaign registration, opt-in/CTA descriptions, HELP/STOP copy, message-frequency disclosure and privacy/terms URLs are carrier requirements, not FCC rules, and the engine has no registration surface at all.
- **Statutory exposure is per message:** $500, trebled to $1,500 for willful or knowing violations, with a 4-year limitations period (47 U.S.C. §227(b)(3); 28 U.S.C. §1658(a)). Recent text-message class settlements run from $400K to $2.85M.
- **Net:** this engine is a good TCPA control for consented, low-volume, property-management messaging on registered 10DLC numbers. It is not a compliance program, and it cannot be described as one.

| Control | Where it lives | How it reads against the law |
|---|---|---|
| OPTED_IN-only gate | evaluateSendPolicy, smsCompliance.service.ts:161-199 | Stricter: federal informational standard is prior express consent, not a status flag |
| 08:00-21:00 in the contact's time zone, no override | 41-42, 131-146 | Stricter: 47 CFR 64.1200(c)(1) is written for telephone solicitations |
| Six opt-out keywords | 649 | Looser: misses two federal standardized words (REVOKE, OPT OUT) |
| Bare-keyword-only classifier | 658-664 | Looser: (a)(11) reasonable-means revocations are dropped |
| Append-only consent ledger | SmsConsentEvent, schema.prisma:2914 | Evidence, not a statutory safe harbor |
| 60-second per-contact interval | 38 | Neither: a deliverability/abuse control |
| Fail closed when provider unconfigured | smsProvider.ts | Sound engineering, but not a legal obligation |

## 1. What TCPA consent is required: marketing vs informational

The TCPA itself prohibits autodialed or prerecorded calls to wireless numbers without consent, and imposes a **written** consent requirement for calls that "include or introduce an advertisement or constitute telemarketing" (47 U.S.C. §227(b)(1)(A); 47 CFR 64.1200(a)(1)-(2), [eCFR](https://www.ecfr.gov/current/title-47/section-64.1200)). The FCC has treated texts as calls since 2003 and reaffirmed it in the 2015 order: "Except where context requires otherwise, our use of the term 'call' includes text messages." (FCC 15-72, 30 FCC Rcd 7961, n.3, [PDF](https://docs.fcc.gov/public/attachments/FCC-15-72A1.pdf)).

| | Marketing / telemarketing text | Informational / property-management text |
|---|---|---|
| Standard | **Prior express written consent (PEVC)** | **Prior express consent**, oral or written |
| Authority | 47 CFR 64.1200(a)(2), (f)(9) | 47 CFR 64.1200(a)(1); FCC 15-72 para. 9 |
| What it must contain | A writing bearing the consumer's signature (electronic signature counts), clearly authorizing the seller to deliver ads or telemarketing messages to that number via autodialer or prerecorded voice, plus the required disclosure | An agreement to receive the calls/texts; no federal form requirement |
| Condition of purchase | Cannot be required as a condition of buying property, goods or services, 47 CFR 64.1200(f)(9)(i)(B) | Not addressed |
| Example | "Text YES to get listing alerts and move-in specials" | "We will text you about rent, maintenance and your lease" |

The 2015 order states the distinction in one sentence: **"Prior express consent for these calls must be in writing if the message is telemarketing, but can be either oral or written if the call is informational."** (FCC 15-72 para. 9).

Two 2025-2026 developments matter:

- **The 2023 "one-to-one" consent rule is dead.** The Eleventh Circuit vacated Part III.D of the 2023 order: "we grant IMC's petition for review, vacate Part III.D of the 2023 Order, and remand for further proceedings" (Insurance Marketing Coalition Ltd. v. FCC, No. 24-10277, 11th Cir. Jan. 24, 2025, [PDF](https://media.ca11.uscourts.gov/opinions/pub/files/202410277.pdf)). The FCC then deleted the rule (DA-25-621, July 14, 2025, [FCC](https://www.fcc.gov/document/fcc-removes-one-one-consent-rule-nullified-court-decision)). Consent can again cover more than one seller, but it must still be clear and number-specific.
- **Nothing in 2025-2026 lowered the marketing-consent standard.** The 2026 revocation order (below) changed how consent is *revoked*, not how it is obtained.

**Where our rule is stricter / looser:** stricter, because the engine refuses to send without OPTED_IN and records the consent text. Looser, because it does not distinguish marketing from informational, so a marketing campaign can ride on an informational consent record. That is a consent-scope defect, not a delivery defect.

## 2. Revocation: words, plain language, deadline, scope

The current rule, as amended by FCC 26-67 and effective **November 25, 2026**, is 47 CFR 64.1200(a)(10)-(11) ([eCFR](https://www.ecfr.gov/current/title-47/section-64.1200)):

> "A called party may revoke prior express consent, including prior express written consent... Callers may designate any of the following methods as the exclusive means to revoke consent: (i) an automated, interactive voice or key press-activated opt-out mechanism...; (ii) replying to an incoming text message with any one of the following standardized words: 'stop,' 'quit,' 'end,' 'revoke,' 'opt out,' 'cancel,' or 'unsubscribe'; and/or (iii) pursuant to a website or telephone number designated by the caller..."

> "All requests to revoke prior express consent or prior express written consent made in the manner described above must be honored within a reasonable time not to exceed ten business days from receipt of such request."

| Input | Federal status | Engine behavior | Verdict |
|---|---|---|---|
| STOP | Standardized word | OPT_OUT (line 649) | OK |
| STOPALL | Not in the federal list; carrier-industry keyword | OPT_OUT | Stricter, keep |
| UNSUBSCRIBE | Standardized word | OPT_OUT | OK |
| CANCEL | Standardized word | OPT_OUT | OK |
| END | Standardized word | OPT_OUT | OK |
| QUIT | Standardized word | OPT_OUT | OK |
| REVOKE | **Standardized word** | **Ignored** | **P0 gap** |
| OPT OUT (two words) | **Standardized word** | **Ignored** | **P0 gap** |
| "please stop texting me" | Reasonable means under (a)(11) unless exclusive means was designated | **Ignored** (classifier requires a bare keyword, lines 658-664) | **P0 gap** |

Three mechanics matter:

- **Exclusive means is optional and must be disclosed.** A sender may designate reply-keyword as the *only* revocation channel, but only by "clearly and conspicuously" disclosing it, and a text sender can satisfy that by including at least one standardized word in every message "so long as the text sender recognizes the use of any of the standardized words as a valid revocation request" (47 CFR 64.1200(a)(10)). Our engine recognizes five of seven, so it cannot honestly claim the safe harbor even if every template ends in "Reply STOP".
- **If no exclusive means is designated, any reasonable means must be processed.** (a)(11) says callers "must process revocation requests made by any reasonable means", and use of an unlisted means creates "a rebuttable presumption that the consumer has revoked consent". Ignoring a plain-language request is therefore not a gray area in the consumer's favor.
- **Revocation reaches informational texts too.** (a)(10) applies to consent given under (a)(1) through (3) and (c)(2), which includes informational messaging. The 2026 order lets a caller read an informational revocation as limited to that category of informational messages, but a marketing revocation kills all future marketing consent from that caller. Our global OPTED_OUT is stricter than the category-limited rule, which is fine.

**Deadline:** within a reasonable time, never more than **10 business days**. Best practice is immediate; the engine's synchronous opt-out is well inside the limit. A single confirmation text is permitted if it only confirms the revocation and contains no marketing (47 CFR 64.1200(a)(12)); the current hardcoded confirmation ("You have been unsubscribed... Reply START to opt back in") is close to that line but is not persisted and has no template version.

**Timeline, because this area moved three times:**

- FCC 24-24, 89 FR 15756 (Mar. 5, 2024): any reasonable manner, 10 business days, one confirmation text. The Federal Register notes that the (a)(10)/(11) amendments were "delayed indefinitely" while (a)(12) took effect Apr. 4, 2024 ([FR](https://www.federalregister.gov/documents/2024/03/05/2024-04587/strengthening-the-ability-of-consumers-to-stop-robocalls)).
- The FCC later extended that delay to January 31, 2027.
- FCC 26-67, 91 FR 67214 (Oct. 26, 2026), effective Nov. 25, 2026, superseded the delay: "the rule modification to Sec. 64.1200(a)(10)... will go into effect at that time and supersede the delayed effective date... previously extended to January 31, 2027" ([FR](https://www.federalregister.gov/documents/2026/10/26/2026-21821/enhancing-the-ability-of-consumers-to-control-the-robocalls)). The companion Further Notice asks whether to shorten the 10-business-day window, require two-way texting, and require a revoke-all method (91 FR 67239, [FR](https://www.federalregister.gov/documents/2026/10/26/2026-21820/modernizing-the-ability-of-consumers-to-control-robocalls)).

## 3. Quiet hours: window, whose clock, and what it covers

The rule: **"No person or entity shall initiate any telephone solicitation to: (1) Any residential telephone subscriber before the hour of 8 a.m. or after 9 p.m. (local time at the called party's location)"** (47 CFR 64.1200(c)(1)). The FCC applies the (c) and (d) rules to "telephone solicitations or telemarketing calls or text messages to wireless telephone numbers" (47 CFR 64.1200(e)).

So, on the face of the rule:

- **8 a.m. to 9 p.m. is the correct federal window.**
- **It is the called party's local time, not the sender's, not the platform's.**
- **It is written for "telephone solicitation"**, which (f)(15) defines as a call or message encouraging a purchase, rental or investment, and expressly *excludes* calls made with the person's prior express invitation or permission. A fully consented informational text is therefore arguably outside (c)(1) altogether, and quiet-hours claims about informational texts are a plaintiff theory rather than a settled rule. The Ecommerce Innovation Alliance has petitioned the FCC to confirm that consent defeats a quiet-hours claim; as of this writing that petition is unresolved (**UNVERIFIED** as to its current status) ([FedSoc summary](https://fedsoc.org/commentary/fedsoc-blog/navigating-a-tcpa-minefield-understanding-the-quiet-hours-rule)).
- **Marketing texts are squarely covered.** Plaintiffs file quiet-hours text class actions even where prior express written consent exists, and defense costs in those cases are commonly reported at $75,000+ (same source).

**Where our rule is stricter:** we apply the window to *all* messages, including informational ones, with no override (smsCompliance.service.ts:30, 41-42, 161-199). That is a superset of the federal marketing rule and eliminates the classification argument. It also blocks legitimate after-hours maintenance emergencies; that is a product decision, not a legal defect. Note the boundary: the engine blocks at localHour >= 21, so 21:00 exactly is blocked, which is one minute stricter than the literal "after 9 p.m."

**Multiple time zones.** A single campaign can span four continental zones plus Alaska and Hawaii. Gating must be per recipient, which the engine does, and campaign scheduling has to tolerate partial sends. A 09:00 ET blast is 04:00 HST; a 21:00 ET blast is 18:00 PT. There is no single "safe hour" for a national list.

**How to determine a mobile number's time zone: no binding federal method exists (UNVERIFIED).** Area code is not a location: wireless local number portability (mandatory since 2003), overlay area codes, VoIP and number-spoofing all break the mapping. A "212" number can be answered in Honolulu. The defensible hierarchy is:

1. **Customer-provided time zone at opt-in** (dropdown, not free text), stored with source and timestamp. This is what the engine already requires (SmsContact.timeZone, required in schema.prisma:2888), and it is the best evidence available.
2. **Billing/mailing address state** as a cross-check, if the property record has one.
3. **Area-code lookup** only as a last-resort default, flagged as inferred and re-confirmed on the next interaction.
4. **Unknown time zone = do not send.** The engine's NO_TIME_ZONE block (smsCompliance.service.ts:161-199) is the correct fail-closed behavior. The cost is that a contact created from an inbound text gets an empty timeZone and can never be replied to until someone fills it in.

State law can be narrower than the federal window (Florida's FTSA and Washington's CEMA are the usual examples); we have not surveyed the states, so treat state quiet hours as **out of scope / UNVERIFIED**.

## 4. Consent records and retention

Neither the TCPA nor 47 CFR 64.1200 prescribes the contents of a consent record. What the sender needs is evidence sufficient to carry its burden that the consumer agreed, to what, when, and how. A defensible record contains:

| Field | Why | Engine today |
|---|---|---|
| Phone number in E.164, plus name | Identifies the consenting party | SmsContact.phone, unique (schema.prisma:2886) |
| Exact disclosure text shown or read | Proves *what* was agreed to, not just that something was | SmsContact.consentText (2893) |
| Source/channel + form identifier + page URL | Web form vs paper vs verbal vs import; a screenshot of the form is the usual exhibit | consentSource enum, but no URL/form ID/version |
| Timestamp with time zone | Reconstructs sequence against messages and opt-outs | consentCapturedAt (2894), occurredAt on events |
| IP address and user agent | Ties an e-signature to a device | SmsConsentEvent.ipAddress/userAgent |
| Signature evidence | E-SIGN Act: checkbox must not be pre-checked; keep the submission payload | Not stored beyond the event |
| Scope | Which messages/categories the consent covers; marketing vs informational | Not modelled |
| Revocation history | Must survive any later "they opted back in" dispute | Append-only SmsConsentEvent (2914) |
| Message log with bodies | Proves no send after opt-out and no quiet-hours send | SmsMessage (2931) with blockedReason (2944) |

**Retention.** There is no single federal retention period for consent records; the practical floor is the limitations period plus the period the record may be needed as evidence:

- TCPA federal claims: **4 years** (28 U.S.C. §1658(a), [govinfo](https://www.govinfo.gov/content/pkg/USCODE-2023-title28/html/USCODE-2023-title28-partV-chap111-sec1658.htm)).
- Do-not-call requests must be honored for **5 years** (47 CFR 64.1200(d)(6)).
- State mini-TCPAs add their own periods (commonly 2-4 years, sometimes longer).
- Practical policy: **keep consent and revocation records for at least 5 years after the last message to that contact, and keep opt-out records for the life of the number**, with a litigation hold that suspends deletion. Store them append-only (the ledger already is) and export to WORM/object-lock storage on a schedule so a database mistake cannot erase the history.

## 5. A2P 10DLC: what carriers require, and what unregistered traffic gets

10DLC registration is a carrier program administered through The Campaign Registry (TCR), not an FCC rule. The FCC's role is the underlying consent/revocation law; the carriers' role is whether your traffic is delivered at all. As of late 2026 the regime is still active and still mandatory for application-to-person messaging from 10-digit long codes.

**Brand registration:** legal name, EIN, address, business vertical, website; sole-proprietor brands get a restricted path. **Campaign registration:** use case (Marketing, Account Notification, Low Volume Mixed, etc.), a description that discloses messaging frequency, 1-3 sample messages, a description of the opt-in/CTA flow, HELP and STOP message text, opt-in/opt-out/help keywords, privacy policy and terms URLs, and flags for embedded links, age gating, and direct lending. Those fields are visible in the TCR API ([Campaign Registry docs](https://developer.campaignregistry.com/cadp/create-a-campaign.md)).

Carrier vetting requirements, which are stricter than the field list:

- The opt-in message must contain the brand name, a **message-frequency disclosure**, "**message and data rates may apply**", HELP information and STOP information; the opt-out message must identify the brand and confirm no further messages; the HELP message must include a support email, phone or website ([Bandwidth, updated 2026-01-22](https://www.bandwidth.com/support/en/articles/12822714-new-requirements-for-10dlc-vetting)).
- The campaign description must disclose frequency, and the CTA/Message Flow must be evidenced with a link, a written form, or a screenshot; a verbal opt-in script must include brand, message types, frequency, rates, HELP, STOP, and privacy/terms links.
- Every campaign must support inbound STOP and HELP, have a website on a custom domain with a privacy policy and SMS terms, and may not use public URL shorteners such as bitly or tinyurl ([Vonage, 2025-03-17](https://api.support.vonage.com/hc/en-us/articles/12132309081500-10DLC-Campaign-requirements)).
- Twilio's changelog lists PrivacyPolicyUrl and TermsAndConditionsUrl as required for new A2P 10DLC campaign registrations from 2026-06-30 ([Twilio changelog](https://static0.twilio.com/en-us/changelog?product=programmable-messaging&page=14)).

**Unregistered traffic is blocked or filtered, not merely deprioritized.** Carriers began blocking outbound SMS/MMS from unregistered 10-digit numbers in 2024; a January 2025 Zoom status incident states the policy plainly: "any SMS/MMS traffic originating from US/Canada toll or virtual service number, that is not registered with a fully approved 10DLC Campaign will be blocked by telecom carriers" ([Zoom status](https://www.zoomstatus.com/incidents/1ftv40j04zhj)). The often-cited "all major carriers, February 1, 2025" date comes from vendor blogs; the exact carrier-by-carrier dates are **UNVERIFIED**, but the direction is not in doubt.

**Throughput and money.** T-Mobile's default unvetted tier is 2,000 messages/day per brand/EIN, shared across campaigns, reset at midnight PT; vetted tiers go to 10,000 / 40,000 / 200,000 by trust score. Non-use fees run $250 per campaign with no number in a rolling 60 days; other fees include $2,000 for a new NNID, $500 for special business review, $10,000 for text enablement, $10/message for grey routes (currently waived), $1,000 for program evasion and $10,000 for content violations ([Bandwidth T-Mobile page, updated 2026-11-02](https://www.bandwidth.com/support/en/articles/12823101-t-mobile-10dlc)).

**Is 10DLC still required in late 2026?** Yes. Both the T-Mobile page (updated 2026-11-02) and Twilio's 2026 registration changes describe an active program, and TCR remains the registry. RCS business messaging is a separate registration path, not a replacement for 10DLC. There is no announced sunset.

## 6. Penalties and real exposure

- **Statutory damages:** the greater of actual loss or **$500 per violation**, and the court may treble that to **$1,500** for willful or knowing violations (47 U.S.C. §227(b)(3), [Cornell](https://www.law.cornell.edu/uscode/text/47/227)). Each text can be a separate violation: 1,000 texts is $500,000 at the base rate and $1.5M at the treble rate, before fees.
- **Do-not-call claims** under §227(c)(5) require more than one call in a 12-month period. The Seventh Circuit held in July 2026 that §227(c)(5) does not create a private right of action for texts (Steidinger v. Blackstone Medical Services, 7th Cir. July 14, 2026), splitting with the Ninth Circuit ([Duane Morris](https://blogs.duanemorris.com/classactiondefense/2026/07/17/seventh-circuit-holds-that-the-tcpas-do-not-call-provision-does-not-cover-text-message/)). That does not touch §227(b) marketing-text claims.
- **Real settlements:** Ahmad v. Fathom Realty agreed to pay **$2,847,456**, with payments up to $48 per text, for marketing texts to numbers on the National DNC Registry ([classaction.org](https://www.classaction.org/news/2.8m+-fathom-realty-settlement-offers-cash-for-each-allegedly-wrongful-spam-text-message)); Keller Williams Realty Landmark settled for **$400,000** covering 1,019 numbers ([classaction.org](https://www.classaction.org/news/400k-keller-williams-realty-landmark-settlement-ends-tcpa-litigation-over-telemarketing-texts)); Colony Ridge settled a Texas unsolicited-text case for roughly **$2M** ([courtdocket.org](https://courtdocket.org/colony-ridge-tcpa-settlement-3787-payouts-and-key-dates/)).
- **Carrier penalties** stack on top: content-violation fees, campaign suspension, and the revenue cost of silently blocked messages.

## 7. Gaps between the law and the engine

Severity: **P0** = active legal exposure or messages being lost; **P1** = fails a carrier audit or a foreseeable dispute; **P2** = evidence/ops hygiene.

| # | Gap | Sev | What breaks | Smallest honest fix |
|---|---|---|---|---|
| 1 | OPT_OUT_KEYWORDS omits REVOKE and OPT OUT (smsCompliance.service.ts:649) | P0 | A consumer who texts the exact words the FCC names is treated as opted in; each later text is a willful violation at $1,500 | Add "REVOKE" and "OPT OUT" to the array and to tests; the classifier already collapses whitespace, so "opt   out" matches once normalized |
| 2 | Classifier only accepts a bare keyword (658-664) | P0 | "please stop texting me", "stop bothering me", "take me off this list" are ignored; under (a)(11) that is a presumed revocation | If a short inbound (say <= 160 chars) contains stop/quit/end/revoke/cancel/unsubscribe/opt out as a word, treat as OPT_OUT; route ambiguous cases to a human queue with a < 1 business day SLA, defaulting to opt-out |
| 3 | No exclusive-means disclosure stored, and no proof every template contains a standardized word | P1 | Cannot rely on (a)(10)'s "need not process other means" safe harbor; must honor any reasonable means | Add a required footer token (STOP) enforced by a template lint at campaign creation; store template id/version with each campaign |
| 4 | HELP reply lacks brand, frequency, "message and data rates may apply", support contact (sms.controller.ts:118-129) | P1 | Fails carrier vetting and the 10DLC HELP requirement; also a poor consumer experience | Replace the hardcoded string with a versioned template: brand, what we text about, "Msg frequency varies", "Msg & data rates may apply", support email/phone, STOP |
| 5 | Campaign model has no use case, frequency disclosure, CTA/opt-in description, registration IDs, or HELP/STOP templates (sms.controller.ts:398-505) | P1 | Cannot answer a carrier audit, cannot prove what was disclosed, cannot reproduce a campaign | Add SmsCampaign fields (useCase, messageFrequency, optInUrl, optInDescription, brandId, campaignId, helpTemplateId, optOutTemplateId), snapshot them at creation. Requires a schema change, which is out of bounds for this task; the lead owns it |
| 6 | No check that the sending number belongs to an approved brand/campaign | P0 | Carrier silently blocks or filters traffic; messages show FAILED or vanish; fees accrue | Config map number -> {brandId, campaignId, status}; refuse to send in production unless status is approved, matching the existing fail-closed provider check |
| 7 | Time zone comes from an unverified field; inbound-created contacts get an empty timeZone and can never receive (smsCompliance.service.ts:691+) | P1 | Legitimate replies to inbound texts are blocked; a wrong stored zone sends at the wrong local hour | Capture tz at opt-in with a source/verifiedAt, ask for it on first inbound ("Reply with your time zone"), and never infer silently from area code |
| 8 | No double opt-in / confirmation step on web or paper capture | P2 | Weaker evidence that the number's owner (not a form-filler) consented; carriers increasingly expect a confirmation message | Send one confirmation request after capture, store the confirmation as its own consent event. Note: no federal double-opt-in mandate found (UNVERIFIED as a negative) |
| 9 | Consent record lacks disclosure version, page URL, form ID, and scope/category | P2 | In a dispute we can show text but not the exact page or version the consumer saw | Add disclosureVersion, pageUrl, formId, consentScope; store an immutable snapshot of the rendered disclosure |
| 10 | Opt-out confirmation is hardcoded, bypasses the policy engine, and is not persisted as an SmsMessage (sms.controller.ts:619-642) | P2 | Audit trail hole; template drift; risk of more than one confirmation | Persist confirmations as inbound-triggered outbound messages with a template id, and enforce a single confirmation per revocation |
| 11 | No state-law layer | P1 | Florida FTSA, Washington CEMA and similar statutes can be stricter on consent, quiet hours and damages | Add contact state; apply per-state rules in evaluateSendPolicy; ship as a table, not code branches |
| 12 | Emergency/after-hours informational messaging is blocked | P2 (product) | A water shutoff at 22:00 cannot be texted | Keep the default; if product needs it, scope an explicit "emergency" category with its own consent and legal review. Do not add an admin override |

**Fix order if we only get one sprint:** (1) add REVOKE and OPT OUT to the keyword list, (2) widen the inbound classifier with a human-review queue that defaults to opt-out, (3) refuse to send unless the number maps to an approved brand/campaign, (4) move HELP/STOP/opt-in copy into versioned templates and store the version on the campaign, (5) add the campaign disclosure fields (schema change; lead owns it), (6) make time-zone capture a first-class opt-in step, (7) add the state rule table.

Not gaps: the 60-second per-contact interval (a deliverability/abuse control, not a legal requirement), the global (rather than per-campaign) opt-out (stricter than the category-limited rule), and the OPTED_IN-only gate (stricter than the federal "prior express consent" standard for informational texts).

## 8. What we should not claim

- **Do not claim "TCPA compliant" or "guarantees compliance".** Compliance is fact-specific (was the message marketing? was the consent scoped? was the number reassigned?) and depends on state law, carrier rules and human process. The engine enforces a subset of controls.
- **Do not claim STOP is the only revocation we must honor.** REVOKE and OPT OUT are federal standardized words, and plain-language requests count unless exclusive means was properly designated and disclosed.
- **Do not claim the 8 a.m.-9 p.m. window is legally required for all texts.** It is written for telephone solicitations; we apply it more broadly as a risk choice.
- **Do not claim area-code lookup gives us a reliable time zone.** We do not do it, and it would be wrong for ported and VoIP numbers anyway.
- **Do not claim our consent ledger is a legal safe harbor.** It is evidence, and only as good as the disclosure text and capture flow behind it.
- **Do not claim 10DLC registration is optional or already handled.** There is no registration surface in this codebase; registration is an operational prerequisite outside the engine.
- **Do not claim the HELP reply meets carrier requirements.** It currently lacks the frequency, rates and support-contact content carriers vet for.
- **Do not claim consent never expires or that opt-out is global across channels.** This engine handles SMS only; email, push and voice have separate consent state.
- **Do not claim coverage of state mini-TCPAs.** Florida, Washington and others add requirements this engine does not model.

## Verification log

Primary sources fetched and quoted above: 47 CFR 64.1200 via [eCFR](https://www.ecfr.gov/current/title-47/section-64.1200) and [Cornell LII](https://www.law.cornell.edu/cfr/text/47/64.1200); FCC 15-72 [PDF](https://docs.fcc.gov/public/attachments/FCC-15-72A1.pdf); FCC 24-24 [89 FR 15756](https://www.federalregister.gov/documents/2024/03/05/2024-04587/strengthening-the-ability-of-consumers-to-stop-robocalls); FCC 26-67 [91 FR 67214](https://www.federalregister.gov/documents/2026/10/26/2026-21821/enhancing-the-ability-of-consumers-to-control-the-robocalls); the companion FNPRM [91 FR 67239](https://www.federalregister.gov/documents/2026/10/26/2026-21820/modernizing-the-ability-of-consumers-to-control-robocalls); 47 U.S.C. §227 [Cornell](https://www.law.cornell.edu/uscode/text/47/227); 28 U.S.C. §1658 [govinfo](https://www.govinfo.gov/content/pkg/USCODE-2023-title28/html/USCODE-2023-title28-partV-chap111-sec1658.htm); Insurance Marketing Coalition v. FCC [11th Cir. PDF](https://media.ca11.uscourts.gov/opinions/pub/files/202410277.pdf); Bandwidth [vetting](https://www.bandwidth.com/support/en/articles/12822714-new-requirements-for-10dlc-vetting) and [T-Mobile](https://www.bandwidth.com/support/en/articles/12823101-t-mobile-10dlc); [TCR campaign API](https://developer.campaignregistry.com/cadp/create-a-campaign.md); [Vonage campaign requirements](https://api.support.vonage.com/hc/en-us/articles/12132309081500-10DLC-Campaign-requirements).

**UNVERIFIED / open:**

- The exact, current status of the Ecommerce Innovation Alliance petition asking the FCC to confirm that consent defeats a quiet-hours claim.
- Any binding FCC or court method for determining a mobile number's time zone; area-code vs customer-provided is a practice question, not a rule.
- Carrier-by-carrier dates for blocking unregistered 10DLC traffic (the "February 1, 2025 all major carriers" claim is vendor-blog sourced).
- Whether the FCC's 2015 order contains an explicit double-opt-in discussion; the negative claim ("no federal double-opt-in mandate") is based on the absence of such a requirement in 47 CFR 64.1200, not on a quoted holding.
- A full 50-state survey of mini-TCPA consent, quiet-hours and retention rules; this note only flags that they exist.
- Whether any 2027 FCC action follows the 2026 Further Notice (comment deadlines were still open when this note was written).
