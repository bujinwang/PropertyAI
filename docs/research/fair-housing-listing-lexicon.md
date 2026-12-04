# Fair-housing claim lexicon for generated listing copy

**Status:** research note — input to the prohibited-claim lexicon of PropertyAI's grounded AI listing generator.
**Prepared:** 2026-12-04. **Repository state:** `main` at `0806eeb2`.
**Scope:** U.S. federal Fair Housing Act (42 U.S.C. § 3601 et seq.) and HUD's implementing regulations. State and local law is called out only where noted. **This is not legal advice.**

Items marked *unverified* were not confirmed against a primary source during this pass. Items marked *counsel to confirm* are legal questions this note deliberately does not answer.

---

## 1. Framing: the statement is the regulated act

42 U.S.C. § 3604(c) makes it unlawful:

> To make, print, or publish, or cause to be made, printed, or published any notice, statement, or advertisement, with respect to the sale or rental of a dwelling that indicates any preference, limitation, or discrimination based on race, color, religion, sex, handicap, familial status, or national origin, or an intention to make any such preference, limitation, or discrimination.

24 C.F.R. § 100.75 implements the section. It reaches "any notice, statement or advertisement" (§ 100.75(a)); it defines those to include "all written or oral notices or statements by a person engaged in the sale or rental of a dwelling", with applications, flyers, brochures, signs and billboards as examples (§ 100.75(b)); and it gives as an example of a violation "[u]sing words, phrases, photographs, illustrations, symbols or forms which convey that dwellings are available or not available to a particular group of persons" (§ 100.75(c)(1)).

Two consequences follow for a listing generator:

1. **The unit of analysis is the published statement, not the author's intent.** A description assembled by a model is a statement published by the operator. "The model wrote it" is not a defence the statute recognises.
2. **Neutral-sounding vocabulary does not launder a claim.** "Great schools", "safe neighborhood", "exclusive community", "walking distance" do not name a protected class. They are risky because of what they correlate with and what they implicitly assume about the applicant (able-bodied, employed, childless, of a particular national origin). That is the mechanism 24 C.F.R. § 100.70 (steering, "by word or conduct") addresses, and it is why a lexicon has to look past the surface adjective.

On intent: § 3604(c) contains no intent element on its face, and the standard formulation asks whether the statement indicates a preference or limitation to an "ordinary reader" or "ordinary listener" — that is how HUD's April 2024 advertising guidance described the case law (n.19, citing *Rodriguez v. Vill. Green Realty*, 788 F.3d 31, 41 (2d Cir. 2015); *Corey v. Sec'y, HUD ex rel. Walker*, 719 F.3d 322, 326 (4th Cir. 2013); *White v. HUD*, 475 F.3d 898, 905–06 (7th Cir. 2007)). That guidance is **withdrawn**, and those case citations are reproduced from it rather than read independently — *unverified as quotations*. HUD's April 2024 tenant-screening guidance (dated 2024-04-29, released 2024-05-02) went further still, saying that even without intent a practice violates the Act if it has a discriminatory effect that is not necessary to a substantial, legitimate, non-discriminatory interest or can be served by a less discriminatory alternative — *withdrawn; treat as background only*. That guidance concerns applicant screening, not advertising copy (it names ZIP code as an example of a protected-class proxy), so its relevance here is the intent-independent framing rather than a rule about listing words — *counsel to confirm*.

### 1.1 The 2025–2026 shift in federal posture

Three developments explain why this lexicon does not treat every risky phrase as a per se violation.

- **Withdrawal of guidance.** HUD's Federal Register notice "Notification of Withdrawal of Fair Housing and Equal Opportunity Guidance Documents" (Docket FR-6571-N-01, published 2026-04-06, effective 2025-09-17) withdrew eight FHEO guidance documents, including the April 29, 2024 advertising guidance on digital platforms. The notice states that withdrawn documents "should not be relied upon as authoritative", while also stating that "any actions that do not comply with the text of the Fair Housing Act continue to be subject to enforcement." The same notice withdrew the 2021 sexual-orientation/gender-identity statement, so coverage there is now litigation-dependent — *counsel to confirm*.
- **The Trainor Dear Colleague letter (2026-04-24).** HUD's Assistant Secretary for FHEO wrote that "real estate agents and brokers do not violate the Fair Housing Act merely by discussing with prospective homebuyers or renters the prevalence of crime or the quality of schools in neighborhoods", that steering requires differential treatment "because of" a protected characteristic, and that FHAPs and FHIPs should not find discrimination for "equal, truthful sharing" of crime or school data. The letter also criticises disparate-impact theory and raises First Amendment concerns.
- **Disparate-impact rulemaking.** A January 2026 HUD notice of proposed rulemaking would remove 24 C.F.R. part 100, subpart G (§ 100.500) and leave disparate-impact interpretation to the courts (91 FR 1475; the page cite comes from a secondary summary, *unverified*). Whether a final rule has issued is *unverified* as of this note.

The net position: the statute is unchanged, private § 3604(c) suits are unaffected by HUD guidance, and state and local agencies may apply their own law. What changed is federal enforcement emphasis. The severity scale below is therefore a **product decision calibrated to defensibility**, not a claim about current liability: explicit exclusions are HIGH because the words alone meet the ordinary-reader test; proxy and steering claims are MEDIUM because they can be repaired into objective, sourced facts; puffery is WARN.

### 1.2 What this lexicon is not

It is not a legal opinion, not exhaustive, and not a substitute for counsel. Regexes are heuristics over English text: they will miss paraphrases, obfuscation, images, and emoji, and they will flag legitimate sentences (see § 6). The lexicon is a floor for a verifier, not a ceiling on review.

---

## 2. Format and contract

The lexicon is a JSON array; one object per claim pattern.

| Field | Contract |
| --- | --- |
| `id` | Stable identifier. Never renumber; add new ids. |
| `pattern` | JavaScript regex **source string**, compiled as `new RegExp(pattern, 'i')`. Word-bounded on word-character edges. The `#1` alternative sits outside `\b` because `#` is not a word character. |
| `severity` | `HIGH` = hard block, no repair except a statutory carve-out. `MEDIUM` = block with a specific repair hint. `WARN` = warn only; operator may publish after review. |
| `category` | One of: `schools`, `safety`, `familial_status`, `steering`, `disability`, `source_of_income`, `national_origin`, `religion`, `unverifiable_superlative`. |
| `why` | The risk mechanism and the authority, in one or two sentences. |
| `operator_action` | What the operator or the repair step should do instead. |

Operational notes for the verifier:

- Compile once at startup; a single invalid pattern must not take the scanner down (wrap in try/catch and log).
- Deduplicate by `(field, id)`. Duplicate flags across rules are expected — "best schools" fires both `FH-SCHOOLS-QUALITY` and `FH-UNVERIFIABLE-SUPERLATIVE`; collapse by category for display if needed.
- HIGH with no statutory carve-out is the only category that should be unpublishable without human override.
- Bump the rules version whenever a pattern changes, and record it with the scan (the existing service already does this via `RULES_VERSION`).

---

## 3. The lexicon

```json
[
  {
    "id": "FH-SCHOOLS-QUALITY",
    "pattern": "(?:\\b(?:great|good|best|top(?:[- ]?rated|[- ]?tier|[- ]?notch)?|excellent|outstanding|premier|award[- ]winning|highly[- ]rated)\\s+(?:public\\s+|local\\s+|nearby\\s+|area\\s+|top\\s+)*(?:schools?|school\\s+district)\\b|(?:#\\s*1|no\\.\\s*1)\\s+(?:public\\s+)?(?:schools?|school\\s+district)\\b|\\bschool\\s+district\\s+(?:is\\s+)?(?:rated|ranked)\\b)",
    "severity": "MEDIUM",
    "category": "schools",
    "why": "A school-quality claim is a neighborhood-ranking proxy: it describes the people the operator expects to live there rather than the dwelling, and it is unverifiable in an ad. HUD's April 24, 2026 Dear Colleague letter says discussing school quality is not by itself a violation, but an unsourced rating in an ad is still a steering and verifiability risk; the 2024 advertising guidance that treated such claims as high-risk was withdrawn effective 2025-09-17.",
    "operator_action": "Block until rewritten. Replace the rating with a verifiable fact the operator can source: name the school district and attendance zone, and link the district's own data. Never assert a rating the generator cannot cite."
  },
  {
    "id": "FH-SAFETY-CLAIM",
    "pattern": "(?:\\b(?:safe|safest|low[- ]crime|crime[- ]free|zero[- ]crime|no[- ]crime)(?:\\s*,\\s*|\\s+)(?:and\\s+)?(?:quiet\\s+)?(?:neighborhood|area|community|street|block|part\\s+of\\s+town|town)\\b|\\b(?:safe\\s+and\\s+quiet|quiet\\s+and\\s+safe)\\s+(?:neighborhood|area|community|street|block)\\b|\\b(?:neighborhood|area|community|town)\\s+(?:is|feels)\\s+(?:very\\s+|extremely\\s+|totally\\s+)?(?:safe|safest|crime[- ]free)\\b)",
    "severity": "MEDIUM",
    "category": "safety",
    "why": "Crime and safety adjectives work as proxies for the racial and ethnic composition of a neighborhood without naming it, which is the steering risk 24 C.F.R. 100.70 addresses, and they are unfalsifiable in an ad. HUD's April 24, 2026 Dear Colleague letter permits neutral discussion of crime data, but an unsourced claim is not data; the withdrawn 2024 advertising guidance treated such statements as a discriminatory-effects risk.",
    "operator_action": "Block until rewritten. Replace with objective, sourced facts (gated entry, on-site security, lighting, a cited police-district statistic) or delete the claim. Do not let the generator assert safety on its own."
  },
  {
    "id": "FH-FAMILY-FRIENDLY",
    "pattern": "\\b(?:family[- ]friendly|family[- ]oriented|perfect\\s+for\\s+(?:kids|children|families)|great\\s+for\\s+(?:kids|children|families)|ideal\\s+for\\s+(?:kids|children|families)|kid[- ]friendly|child[- ]friendly)\\b",
    "severity": "MEDIUM",
    "category": "familial_status",
    "why": "Marketing a unit as suited to families signals a familial-status preference and, combined with occupancy limits, can operate as a soft exclusion of households with children or of unrelated adults. It is not an explicit refusal, so it is weaker than the HIGH cases, but it remains a preference statement that invites a steering or occupancy challenge.",
    "operator_action": "Block until rewritten. Describe the objective features instead (number of bedrooms, fenced yard, playground on site, school-bus stop). If the property is a qualified older-persons community, state the HOPA basis instead of a family pitch."
  },
  {
    "id": "FH-FAMILIAL-EXCLUSION",
    "pattern": "\\b(?:no\\s+(?:children|kids|minors|infants|babies|families(?:\\s+with\\s+children)?)|not\\s+suitable\\s+for\\s+(?:children|kids|families)|children\\s+(?:not\\s+(?:allowed|permitted|accepted|welcome))|no\\s+one\\s+under\\s+(?:18|21))\\b",
    "severity": "HIGH",
    "category": "familial_status",
    "why": "An explicit refusal to rent to households with children is a statement of preference or limitation based on familial status, squarely within 42 U.S.C. 3604(c) and 24 C.F.R. 100.75. The only federal carve-out is qualified housing for older persons under 42 U.S.C. 3607(b)(2), which this phrasing does not establish.",
    "operator_action": "Hard block; never publish. If the property is a qualified older-persons community (55+ or 62+ under 42 U.S.C. 3607(b)(2)), replace with the qualification itself, not a children exclusion."
  },
  {
    "id": "FH-ADULTS-ONLY",
    "pattern": "\\b(?:adults?[-\\s]only\\b(?!\\s*(?:swim|pool|spa|sauna|hot\\s*tub|hours?|time|session|class|event|yoga|fitness))|adult\\s+(?:community|building|complex)|18\\+\\s*only|21\\+\\s*only|(?:couples|singles)\\s+only)\\b",
    "severity": "HIGH",
    "category": "familial_status",
    "why": "\"Adults only\" excludes families with children and is the textbook 3604(c) familial-status statement. \"Couples only\" and \"singles only\" exclude single parents and unrelated households with children. The 55+/62+ older-persons exemption is a different, statutorily defined status and must not be inferred from this phrasing.",
    "operator_action": "Hard block; never publish. Replace with the objective unit facts or, only where the operator has documented HOPA qualification, the statutory 55+/62+ basis."
  },
  {
    "id": "FH-WALKING-DISTANCE",
    "pattern": "\\b(?:walking\\s+distance|walk(?:ing)?\\s+distance\\s+(?:from|to)|short\\s+walk\\s+(?:to|from)|steps?\\s+(?:from|to|away\\s+from)|walkable\\s+to|walk\\s+to\\s+(?:the\\s+)?(?:train|metro|park|schools?|shops?|restaurants?|cafes?))\\b",
    "severity": "MEDIUM",
    "category": "steering",
    "why": "\"Walking distance\" and \"steps from\" imply an able-bodied tenant (disability) and are routinely used as neighborhood-quality proxies (steering). They are also unverifiable: \"steps from\" can describe a curb, a shared driveway, or nothing at all. A location fact such as \"0.4 mi to the Metra station\" conveys the same thing without the implied tenant capability.",
    "operator_action": "Block until rewritten. Convert to a measured distance and a named destination (\"0.4 mi / 8 min walk to the Main St. station\") or drop the phrase; do not let the generator estimate walk times it cannot verify."
  },
  {
    "id": "FH-EXCLUSIVE-PRIVATE",
    "pattern": "(?:\\b(?:exclusive|private|restricted|secluded)\\s+(?:community|neighborhood|enclave|address|estates?)\\b|\\b(?:desirable|sought[- ]after|upscale|affluent|prestigious)\\s+(?:community|neighborhood|area|enclave)\\b)",
    "severity": "MEDIUM",
    "category": "steering",
    "why": "'Exclusive', 'private' and 'restricted' are the catch words of HUD's pre-1996 advertising guidance (24 C.F.R. part 109, removed at 61 FR 14378), and those lists still circulate even though no current federal regulation codifies them. In modern copy they work as class and race proxies: they describe who the operator wants, not what the property offers, and can discourage protected groups from inquiring.",
    "operator_action": "Block until rewritten. Substitute concrete amenities (gated entry, concierge, private courtyard, HOA rules) and drop the exclusivity adjective; keep \"gated community\" only when it is literally true."
  },
  {
    "id": "FH-RELIGION-COMMUNITY",
    "pattern": "\\b(?:christian|muslim|jewish|catholic|mormon|latter[- ]day\\s+saint|evangelical|hindu|buddhist|sikh)\\s+(?:community|neighborhood|families?|households?|residents?)\\b(?!\\s+(?:center|centre|church|campus|school|synagogue|mosque|temple|federation))|\\b(?:christians?|muslims?|jews?|catholics?)\\s+(?:only|preferred|welcome)\\b",
    "severity": "HIGH",
    "category": "religion",
    "why": "Describing a building or neighborhood as a Christian/Muslim/Jewish community is a religious preference or limitation under 3604(c) and 100.75. The narrow 3607(a) exemption covers non-commercial housing owned or operated by a religious organization, not a commercial listing that markets to co-religionists.",
    "operator_action": "Hard block; never publish. If the operator is a religious organization claiming 3607(a), route to counsel; the generator must not produce this claim on its own."
  },
  {
    "id": "FH-ENGLISH-SPEAKING",
    "pattern": "\\b(?:english[- ]speaking\\b(?!\\s*(?:staff|manager|management|agent|team|representative|service|support|office|concierge))|english[- ]only|must\\s+(?:be\\s+able\\s+to\\s+)?speak\\s+english|no\\s+(?:spanish|chinese|vietnamese|arabic|somali))\\b",
    "severity": "HIGH",
    "category": "national_origin",
    "why": "A language requirement in a listing functions as a national-origin proxy: it screens applicants by country of origin and ancestry rather than by any legitimate rental criterion. Section 3604(c) reaches statements that indicate a limitation even without discriminatory intent, and 24 C.F.R. 100.75(a) covers any notice or statement, not only explicit refusals.",
    "operator_action": "Hard block; never publish. If language support is a real service, state it as an offered amenity (\"application assistance available in Spanish\") rather than a tenant requirement."
  },
  {
    "id": "FH-NATIONAL-ORIGIN-EXCLUSION",
    "pattern": "\\b(?:no\\s+(?:immigrants?|foreigners?|asians?|hispanics?|latinos?|mexicans?|chinese|indians?|arabs?|africans?|somali)|(?:americans?|whites?|blacks?|asians?)\\s+only|(?:u\\.?s\\.?\\s+)?citizens?\\s+only)\\b",
    "severity": "HIGH",
    "category": "national_origin",
    "why": "An explicit \"no immigrants/foreigners\" or \"Americans only\" statement is a national-origin preference or limitation under 3604(c). \"Citizens only\" is the same limitation in politer clothing, and citizenship screening also raises immigration-status and disparate-impact questions.",
    "operator_action": "Hard block; never publish. Citizenship or immigration-status eligibility, where it genuinely applies (e.g. a federally subsidized program), must be stated by counsel-approved program rules, not by the listing generator."
  },
  {
    "id": "FH-EMPLOYMENT-REQUIREMENT",
    "pattern": "\\b(?:must\\s+(?:have|show|provide|maintain)\\s+(?:a\\s+|an\\s+)?(?:(?:steady|stable|verifiable|reliable|full[- ]time|part[- ]time|current|good)\\s+)*(?:job|employment|work\\s+history)|steady\\s+employment\\s+(?:required|necessary)|employment\\s+(?:is\\s+)?required|must\\s+be\\s+(?:employed|working)|no\\s+unemployed|proof\\s+of\\s+employment\\s+(?:required|only)|income\\s+from\\s+employment\\s+only)\\b",
    "severity": "MEDIUM",
    "category": "source_of_income",
    "why": "A job requirement is a source-of-income screen: it excludes retirees, disabled applicants, caregivers, students, and recipients of housing assistance, and those exclusions fall unevenly by race and disability. The legitimate interest (ability to pay) is served by an income-to-rent ratio, which is a less discriminatory alternative.",
    "operator_action": "Block until rewritten. Replace with a neutral ability-to-pay criterion (\"monthly income of at least 3x rent, from any lawful source, verified\") and never require employment itself."
  },
  {
    "id": "FH-SOURCE-OF-INCOME-VOUCHER",
    "pattern": "\\b(?:no\\s+(?:section\\s*8|vouchers?|housing\\s+(?:choice\\s+)?vouchers?|housing\\s+assistance|subsid(?:y|ies|ized)|government\\s+(?:assistance|housing)|public\\s+assistance|ssi|social\\s+security\\s+(?:income|benefits?)|disability\\s+(?:income|benefits?))|section\\s*8\\s+(?:not\\s+(?:accepted|allowed|permitted)|need\\s+not\\s+apply)|vouchers?\\s+(?:not\\s+(?:accepted|allowed|permitted))|(?:section\\s*8|voucher)\\s+(?:applicants?|holders?)\\s+(?:need\\s+not|will\\s+not\\s+be))\\b",
    "severity": "HIGH",
    "category": "source_of_income",
    "why": "Refusing Section 8 or Housing Choice Vouchers is source-of-income discrimination, which many state and local laws prohibit. Where source of income is not a protected class, the same refusal still works as a proxy for race, disability, and familial status, and the listing states it in the operator's own words.",
    "operator_action": "Hard block; never publish. State the neutral screening criteria instead; if the jurisdiction does not protect source of income, that is a counsel question, not a generator decision."
  },
  {
    "id": "FH-DISABILITY-EXCLUSION",
    "pattern": "\\b(?:no\\s+(?:wheelchairs?|handicap(?:ped)?|disabled\\s+(?:people|persons?|tenants?|applicants?|residents?)|service\\s+animals?|assistance\\s+animals?|emotional\\s+support\\s+animals?|reasonable\\s+accommodations?)|must\\s+be\\s+able[- ]bodied|able[- ]bodied\\s+(?:tenants?|applicants?|residents?)?\\s*only|no\\s+reasonable\\s+accommodations?|disabled\\s+(?:not\\s+(?:allowed|permitted|welcome))|must\\s+(?:be\\s+able\\s+to\\s+)?(?:walk|climb\\s+stairs)\\s+without\\s+(?:help|assistance))\\b",
    "severity": "HIGH",
    "category": "disability",
    "why": "Refusing wheelchairs, service animals, or reasonable accommodations, or demanding an \"able-bodied\" tenant, is disability discrimination under 3604(c) and 3604(f). Assistance animals are not pets, and a no-pets policy cannot be used to exclude them.",
    "operator_action": "Hard block; never publish. If the unit has genuine physical limits (walk-up, no elevator), state the physical fact (\"third-floor walk-up\") without converting it into a tenant capability requirement."
  },
  {
    "id": "FH-UNVERIFIABLE-SUPERLATIVE",
    "pattern": "(?:\\b(?:best|number\\s+one|no\\.\\s*1|top[- ]rated|world[- ]class|guaranteed|guarantees?|unbeatable|unmatched|unrivaled|premier|luxur(?:y|ious)\\b(?!\\s+(?:vinyl|plank|flooring|tile|carpet))|high[- ]end|elite|prestigious)\\b|#\\s*1\\b)",
    "severity": "WARN",
    "category": "unverifiable_superlative",
    "why": "Superlatives are unverifiable puffery. They are not per se discriminatory, but \"best\" and \"premier\" in a listing do the same neighborhood-ranking work as the schools and safety claims above, and \"guaranteed\" can create a consumer-protection problem independent of fair housing.",
    "operator_action": "Warn and let the operator publish after review. Offer a factual substitution (unit count, year built, renovation year, amenity list); do not auto-repair, because the operator may be quoting a verifiable award."
  }
]
```

---

## 4. How a verifier should treat each category

**`familial_status` — HIGH for exclusions, MEDIUM for family marketing.** "No children", "adults only", "couples only" and their variants are hard blocks: the words themselves state a limitation based on familial status, and the only federal carve-out is a documented older-persons community under 42 U.S.C. § 3607(b)(2). "Family friendly" and "perfect for kids" are MEDIUM: they are preference statements, not refusals, so block them and offer the objective-features repair rather than rejecting the operator outright.

**`religion` — HIGH, hard block.** A "Christian/Muslim/Jewish community" is a religious preference or limitation under § 3604(c) and § 100.75. The § 3607(a) exemption is narrow and non-commercial; if an operator invokes it, stop the generator and route to counsel rather than trying to word around it.

**`national_origin` — HIGH, hard block.** "No immigrants", "Americans only", "citizens only", "English only" and "must speak English" screen by origin and ancestry. A genuine language-support service should be stated as an offered amenity ("application help available in Spanish"), never as a tenant requirement.

**`source_of_income` — HIGH for voucher refusals, MEDIUM for job requirements.** "No Section 8", "no vouchers", "no government assistance", "no SSI" are hard blocks: they refuse housing on the basis of the source of the rent payment. A job requirement is MEDIUM: it is a proxy for the same thing, and it can be repaired into a neutral ability-to-pay rule (income of at least 3× rent from any lawful source, verified).

**`disability` — HIGH, hard block.** "No wheelchairs", "must be able-bodied", "no service animals", "no reasonable accommodations" are direct disability discrimination; assistance animals are not pets. If the building has a physical limitation, state the fact ("third-floor walk-up") and never convert it into a tenant-capability requirement.

**`schools` — MEDIUM, block with a repair hint.** The current federal posture (Trainor letter) says discussing school quality is not by itself a violation, but an unsourced rating is still a steering and verifiability problem. Require a named district and attendance zone with a link to the district's own data; never let the generator assert a rating.

**`safety` — MEDIUM, block with a repair hint.** "Safe" and "low-crime" are unfalsifiable in an ad and function as neighborhood-composition proxies. Repair to objective, sourced facts (gated entry, on-site security, lighting, a cited police-district statistic) or delete the claim.

**`steering` — MEDIUM, block with a repair hint.** "Walking distance"/"steps from" imply an able-bodied tenant and a neighborhood ranking; "exclusive"/"private"/"upscale" describe who the operator wants rather than what the property offers. Repair to a measured distance plus a named destination, or to concrete amenities, and keep "gated community" only where literally true.

**`unverifiable_superlative` — WARN only.** "Best", "#1", "guaranteed", "luxury" are puffery; they are not per se discriminatory, so warn and let the operator publish after review. Offer a factual substitution (unit count, year built, renovation year, amenity list) and do not auto-repair, because the operator may be quoting a verifiable award.

---

## 5. Relationship to `backend/src/services/complianceScan.service.ts`

The existing scanner defines five rules in `RULES` (`backend/src/services/complianceScan.service.ts:34`) and a severity union of `'HIGH' | 'MEDIUM' | 'LOW'` (`:4`). The table below maps each lexicon entry to the existing rule and states the relation. Nothing here contradicts the existing rules; where this note proposes replacing a pattern, the reason is a demonstrated coverage gap.

| Lexicon id | Existing rule | Relation |
| --- | --- | --- |
| `FH-FAMILIAL-EXCLUSION` | `FAMILIAL_STATUS_EXCLUSION` | Duplicates the core; adds vocabulary the existing regex misses. |
| `FH-ADULTS-ONLY` | `FAMILIAL_STATUS_EXCLUSION` | Split out of the same existing rule so the HOPA nuance can be attached to one id. |
| `FH-FAMILY-FRIENDLY` | none | New (no existing rule covers preference marketing). |
| `FH-SOURCE-OF-INCOME-VOUCHER` | `SOURCE_OF_INCOME_DISCRIMINATION` | Duplicates the core; adds subsidies/government assistance/SSI/disability income and "applicants need not apply". |
| `FH-EMPLOYMENT-REQUIREMENT` | `EMPLOYMENT_REQUIREMENT` | Duplicates the intent; **existing pattern is materially weaker** — see below. |
| `FH-DISABILITY-EXCLUSION` | `DISABILITY_ADA_EXCLUSION` | Near-duplicate; the existing rule is adequate and slightly broader on "disabled people/persons". |
| `FH-RELIGION-COMMUNITY` | `NATIONAL_ORIGIN_RELIGION_STEERING` (partly) | Splits religion out of a combined rule; adds community/family phrasing the existing regex misses. |
| `FH-NATIONAL-ORIGIN-EXCLUSION` | `NATIONAL_ORIGIN_RELIGION_STEERING` (partly) | Duplicates the explicit-exclusion core; adds "citizens only" and a wider nationality list. |
| `FH-ENGLISH-SPEAKING` | `NATIONAL_ORIGIN_RELIGION_STEERING` (partly) | **Existing pattern misses "English speaking" / "English-speaking"** entirely. |
| `FH-SCHOOLS-QUALITY`, `FH-SAFETY-CLAIM`, `FH-WALKING-DISTANCE`, `FH-EXCLUSIVE-PRIVATE`, `FH-UNVERIFIABLE-SUPERLATIVE` | none | New. The existing scanner has no advertising/steering rules at all. |

### Where the existing patterns are weaker

- **`FAMILIAL_STATUS_EXCLUSION`** matches `no children|kids|families`, `adults? only`, `couples|singles only`, `not suitable for …`. It misses `minors`, `infants`, `babies`, the inverted `children not allowed/permitted`, and `no one under 18`. Replacement is justified only for those phrases; the existing exact behaviours should be preserved.
- **`SOURCE_OF_INCOME_DISCRIMINATION`** covers `no section 8|vouchers|housing assistance` and the refusal forms. It misses `no subsidies`, `no government assistance`, `no public assistance`, `no SSI`, `no social-security income`, `no disability income`, and `Section 8 applicants need not apply`.
- **`NATIONAL_ORIGIN_RELIGION_STEERING`** combines three concerns in one regex. It misses "Christian community", "Jewish families", "Muslim neighborhood", "citizens only", and every "English speaking" variant. It is not wrong, just coarse; splitting it (as this lexicon does) makes repair hints and reporting cleaner while keeping the existing code for compatibility.
- **`DISABILITY_ADA_EXCLUSION`** is the strongest of the five and needs no replacement. This lexicon adds only `disabled not allowed` and the "must walk/climb stairs without help" phrasing.
- **`EMPLOYMENT_REQUIREMENT`** is the clearest gap: its alternative `must have a job` requires the article directly before "job", so the most natural phrasing — "must have steady job", "must have a stable job", "must have verifiable employment" — does not match. That alone justifies replacing this one pattern.

### Contract deviations (blocking for adoption; no code was changed in this note)

1. **`WARN` does not exist in the service.** `ScanSeverity` is `'HIGH' | 'MEDIUM' | 'LOW'` (`:4`). WARN has no representation. Mapping WARN→LOW reproduces warn-only behaviour, because `failed = issues.some(… 'HIGH' || 'MEDIUM')` (`:124`), but the label differs from this note and from any UI copy. Either widen the union or document LOW as the wire value for WARN.
2. **First match only.** `const match = text.match(rule.pattern)` (`:111`) returns one match per rule per field, with no offset. Two distinct violations of the same rule in one description produce one excerpt. Adequate for blocking, insufficient for a repair UI that highlights every span.
3. **Three text fields.** The loop at `:106` scans title, description and lease terms. Photo alt text, amenity names and any generated social copy are not covered.
4. **Version bump required.** `RULES_VERSION` (`:25`) is persisted with each scan; any adoption must bump it or historical scans become uninterpretable.

Recommendation: keep the five existing codes and their severities, add the new ids as additional rules, and map WARN→LOW until the union is widened. Do not rename existing codes: stored `FairHousingFlag.flagType` values depend on them.

---

## 6. False positives and how to narrow

Every pattern below is a heuristic. These are the legitimate sentences it will wrongly flag, and the narrowing that removes most of the noise. The first entry is the example requested in the brief.

1. **"Within walking distance of the train."** Risky because "walking distance" implies an able-bodied tenant, but as a pure location fact it may be acceptable. Narrowing: require an amenity/location noun after the phrase (station, park, school, shops) and rewrite to a measured distance ("0.4 mi / 8 min walk to the Main St. station"). Bare "walking distance" should stay MEDIUM; "walking distance to the train" can be repaired rather than rejected.
2. **"Luxury vinyl plank flooring."** `luxury` here names a material, not a claim about the building. Narrowed with `(?!\s+(?:vinyl|plank|flooring|tile|carpet))`; keep the lookahead if the superlative pattern is ever widened.
3. **"Exclusive listing agreement" / "exclusive right to lease."** Industry terms of art, not marketing. The pattern requires a community noun (community, neighborhood, enclave, address, estates), so these do not match — do not add "listing" to the noun list.
4. **"Private entrance", "private balcony", "private parking."** Factual amenities. The pattern requires a community noun for exactly this reason.
5. **"This is a private residence, not a business."** A disclaimer. "residences" was removed from the noun list; adding it back would reintroduce this false positive.
6. **"Adults-only swim hours", "adults-only sauna."** Amenity scheduling, lawful. The negative lookahead excludes swim/pool/spa/sauna/hours/time/session/class/event. Residual risk: "adults only pool" with the noun after the phrase still matches — acceptable for a HIGH rule, but the excerpt should be shown so an operator can clear it.
7. **"55+ community, HOPA compliant."** Lawful under 42 U.S.C. § 3607(b)(2). The patterns deliberately do not match 55+/62+, and the verifier must not treat "55+" as a variant of "adults only". The converse also matters: "adults only" must not be accepted as a way of saying 55+.
8. **"Near St. Mary's Catholic Church", "Jewish Community Center."** Proper nouns. The religion pattern's noun list excludes church/synagogue/mosque/temple, and a negative lookahead excludes centre/center/campus/school, so these do not match.
9. **"English-speaking staff available."** A service, not a tenant requirement. The lookahead excludes staff/manager/agent/team/support. Still worth operator review when the phrase appears next to "tenants".
10. **"No Social Security number required."** An application-privacy statement, not source-of-income discrimination. The pattern requires `social security (income|benefits)`; do not shorten it to "social security".
11. **"No 1-bedroom units available."** `no\.\s*1` requires a period after "no", and `#1` is a separate alternative; neither matches "no 1-bedroom".
12. **"Steps from the door" (literal stairs), "step-free access", "walk-up building."** "steps from" needs a destination noun to be a location claim. Recommend warning rather than blocking when no amenity noun follows, and never treat "walk-up" as a disability exclusion.
13. **"Family-friendly floor plan", "family room."** Unit layout, not a neighborhood pitch. Recommend requiring a place noun (neighborhood/community/building/area) for the auto-block and warning on unit-level use; "family room" already does not match.
14. **"Best efforts", "best price", "guaranteed parking."** WARN-only, so the noise is tolerable; do not auto-repair these.
15. **"Safe deposit box", "fire-safe construction", "child-safe locks."** The safety pattern requires a neighborhood noun, so these do not match; keep that requirement if the pattern is widened.
16. **"Section 8 of the lease."** The voucher pattern requires a refusal verb ("not accepted", "need not apply"); keep it that way.
17. **"Christians only" vs "Christian community."** Both are flagged, correctly, but the first is a hard exclusion and the second is softer. Reporting should show the excerpt, not just the category, so a reviewer can tell which fired.

### Known false negatives

The lexicon will miss: "perfect for a young professional couple" (familial/steering by implication), "you'll fit right in", a "no kids" claim split across sentences, obfuscation ("S3ction 8"), and image-based signals — which § 100.75(c)(1) expressly covers ("photographs, illustrations, symbols or forms"). "No pets" used to exclude a service animal is also missed, because the pattern only catches "no service animals". A lexicon is a floor, not a ceiling.

---

## 7. Sources

| Source | URL | Supports | Status |
| --- | --- | --- | --- |
| 42 U.S.C. § 3604 | https://www.law.cornell.edu/uscode/text/42/3604 | The § 3604(c) prohibition text quoted in § 1. | Verified (Cornell LII). |
| 42 U.S.C. § 3607 | https://www.law.cornell.edu/uscode/text/42/3607 | Religious/private-club exemption (a); older-persons definition (b)(2) (62+, or 55+ with 80% occupancy and published policies). | Verified (Cornell LII). |
| 24 C.F.R. § 100.75 | https://www.law.cornell.edu/cfr/text/24/100.75 | Advertising rule: notice/statement/advertisement, examples, media selection. | Verified. Note: § 100.75(d) still cross-references 24 C.F.R. part 109, which no longer exists. |
| 24 C.F.R. § 100.70 | https://www.law.cornell.edu/cfr/text/24/100.70 | Steering "by word or conduct"; (c)(1)–(4) discourage/exaggerate/incompatibility/sectioning. | Verified. |
| HUD, Notification of Withdrawal of FHEO Guidance Documents, Docket FR-6571-N-01 (published 2026-04-06, effective 2025-09-17) | https://www.federalregister.gov/d/2026-06624 | Eight withdrawn guidance documents, including the April 29, 2024 digital-advertising guidance; "should not be relied upon as authoritative"; statute still enforced. | Verified (PDF: https://public-inspection.federalregister.gov/2026-06624.pdf). |
| HUD Dear Colleague letter on neighborhood crime data and school quality (2026-04-24) | https://www.hud.gov/sites/default/files/hudclips/documents/AS-Trainor%27s-DCL-on-Neighborhood-Crime-Data-and-School-Quality.pdf | Discussing crime/school quality is not per se a violation; steering requires intent; criticism of disparate impact. | Verified (PDF). A policy statement, not a regulation. |
| HUD, Guidance on Application of the Fair Housing Act to Advertising … through Digital Platforms (2024-04-29) | https://archives.hud.gov/news/2024/FHEO_Guidance_on_Advertising_through_Digital_Platforms.pdf | Ordinary-reader/listener test (n.19); advertising examples. | **Withdrawn effective 2025-09-17.** Cited for background only. Case citations in it were not independently read. |
| HUD, Guidance on Screening of Applicants for Rental Housing (2024-04-29) | https://archives.hud.gov/news/2024/FHEO_Guidance_on_Screening_of_Applicants_for_Rental_Housing.pdf | "Even when there is no intent to discriminate…" discriminatory-effect language; proxy definition. | **Status unverified.** Not among the eight documents in the April 2026 withdrawal table, but no longer presented by HUD as current guidance; do not cite as authority. |
| 61 FR 14378 (1996-04-01), removal of 24 C.F.R. part 109 | https://www.govinfo.gov/content/pkg/FR-1996-04-25/html/96-10288.htm | Part 109 ("Fair Housing Advertising") removed, effective 1996-05-01; today no federal regulation codifies prohibited advertising words. | Verified via the correction notice quoting the rule ("PART 109—[REMOVED]"). |
| HUD, proposed rule on the disparate-impact standard (January 2026) | https://www.govinfo.gov/content/pkg/FR-2026-01-14/pdf/FR-2026-01-14.pdf | Proposal to remove 24 C.F.R. part 100, subpart G (§ 100.500). | **Unverified** beyond the proposal: the 91 FR 1475 page cite is from a secondary summary, and whether a final rule issued is unverified. |
| State law | — | — | **None cited.** California Gov. Code § 12955 could not be retrieved in this environment (leginfo and Justia both blocked); no other state statute was verified. Source-of-income coverage varies by state and locality — build a counsel-maintained matrix rather than inferring it. |

The 1989 HUD advertising memorandum and the "catch word" lists that circulate in compliance training are **not** cited as authority here: 24 C.F.R. part 109 was removed in 1996, and no current federal regulation lists prohibited advertising words. Those lists are useful as historical heuristics only — *unverified as to their original text*.

---

## 8. Open questions for counsel

1. In the jurisdictions where PropertyAI operates, should school-quality and crime/safety claims be HIGH rather than MEDIUM? The Trainor letter lowers federal enforcement risk but does not bind private plaintiffs or state/local agencies.
2. Which states and localities in the operator base protect source of income, and does the answer change the severity of `FH-EMPLOYMENT-REQUIREMENT`?
3. What evidence must an operator hold before marketing a property as a 55+ or 62+ community under § 3607(b)(2), and may the generator state the qualification at all?
4. Should "family friendly" be WARN rather than MEDIUM? It is the entry most likely to generate operator complaints, and it is the least clearly unlawful.
5. Has the January 2026 disparate-impact NPRM been finalised, and does the final text affect the repair-path rationale for MEDIUM?
6. Does the withdrawal of the 2021 sexual-orientation/gender-identity statement change how the verifier should treat sex-based claims, which this lexicon does not cover?
