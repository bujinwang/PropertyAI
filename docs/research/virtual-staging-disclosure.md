# Virtual staging disclosure: what the rules require, and what they do not

**Status:** research note, 2026-12-04. Normative claims are tied to a primary source where I could retrieve one. Anything I could not verify against a primary source is marked **UNVERIFIED**. This is engineering and product research for roadmap T1.6, not legal advice.

**Scope:** disclosure and misrepresentation risk for a rental listing image that a model has furnished. The product under discussion is PropertyFlow AI's staging pipeline (`docs/VIRTUAL_STAGING.md`); the question is what the operator and the platform must say about the image, and what neither can prove.

## Verdict

- **The direction of travel is disclosure, not prohibition.** NAR's "true picture" standard, the Texas real estate commission's 2026-2027 legal update, several large MLSs, California, Wisconsin, and Airbnb all converge on the same idea: a staged image is allowed, but it must not mislead, and in a growing number of places it must be labeled.
- **A UI badge is the floor, not the ceiling.** Some MLSs require the disclosure in public remarks, some require the original unaltered image next to the staged one, some require a stamp or caption. PropertyFlow stores a label and draws an overlay; it does not put text in an MLS field or into the file.
- **California's AB 723 is sale-only on its face.** It is the most detailed state disclosure regime I found, and it expressly requires a link to the original unaltered image. Do not assume it applies to a rental listing without counsel.
- **Federal exposure does not depend on an MLS rule.** FTC Section 5 reaches deceptive advertising, and the Fair Housing Act's advertising provision expressly names photographs. A disclosed image can still be discriminatory; an undisclosed image can still be deceptive.
- **The strongest engineering conclusion is negative:** the pipeline can prove what was requested and what was stored. It cannot prove the pixels are accurate, and it cannot make a downstream site keep the label.

## 1. The representation standard: NAR and TREC

The National Association of REALTORS® Code of Ethics, Article 12:

> "REALTORS® shall be honest and truthful in their real estate communications and shall present a true picture in their advertising, marketing, and other representations."

The accompanying narrative is blunt: "A 'true picture' is truthful, accurate advertising, and nothing less. Descriptions that go beyond 'puffing' may mislead the public." ([NAR Article 12, PDF](https://www.nar.realtor/sites/default/files/policies/2007/PREP-Article-12-Updated-2014.pdf)). NAR's consumer-facing guidance on photo editing makes the same point for images: a photo should be a true representation, and retouching that hides significant imperfections or repair issues is over the line ([NAR, "When Does Photoshopping Go Too Far?"](https://www.nar.realtor/magazine/real-estate-news/technology/when-does-photoshopping-go-too-far)).

Some vendor blogs attribute a digital-image disclosure duty to a specific NAR Standard of Practice. I could not verify a Standard of Practice that names virtual staging or digital images; the durable citation is Article 12's "true picture" standard, not a second-hand SOP number. **UNVERIFIED** as a staging-specific authority.

Texas is the most explicit regulator I found. The Texas Real Estate Commission's *Legal Update II 2026-2027* calls virtual staging "the most prominent application of AI in home staging" and warns that AI can add furniture and decor and "even change wall colors or flooring." Its risk list includes unrealistic layouts, floating or disproportionate furniture, and "alterations to fixed features (baseboards, ceilings) without the user's knowledge." The consequence is stated directly:

> "If virtual staging makes a property look significantly better than its actual condition, buyers may feel misled upon visiting the property. This can lead to disappointment, mistrust, and even legal repercussions if structural elements are altered or flaws are hidden. It is a violation of The Real Estate License Act (TRELA) and TREC rules to advertise in a way that misleads, is likely to deceive the public, or tends to create a misleading impression."

The same document says the license holder is accountable for the AI output and must ensure fair-housing compliance. ([TREC Legal Update II 2026-2027, PDF](https://www.trec.texas.gov/sites/default/files/Legal%20Update%20II%202026-2027.pdf), pp. 21-23.)

That is the core of the problem: the regulator is not saying "do not stage." It is saying the licensee owns the result. A pipeline that says "the model did it" is not an answer.

## 2. MLS policies: four different disclosure shapes

MLSs are private rules, not statutes, and they differ. The table is a sample, not a survey of every market.

| MLS / board | What the rule appears to require | Primary source status |
|---|---|---|
| **CRMLS** (California) | Rule 11.5.2 (January 2026): a digitally enhanced image must have the original unaltered image next to it and a disclosure that it was edited. Minor aesthetic edits are exempt. No penalty as of the January 2026 report. | [CRMLS January 2026 broker report](https://blog.crmls.org/brokers/january-2026-broker-report/) — verified summary. |
| **SmartMLS** (Connecticut) | Staged photos must carry a stamp/watermark saying they are virtually staged (or use the connectMLS watermark). There is a listing field, "Are any property photos virtually staged?" Originals are not required. | [SmartMLS compliance article](https://compliance.smartmls.com/hc/en-us/articles/34224328235675-Virtually-Staged-Photos) — verified. |
| **Realcomp** (Michigan) | Any altered, retouched, or virtually staged photo must have a conspicuous caption. Permitted edits are narrow: lighten/darken rooms, remove temporary obstructions such as cars, add furniture to an empty room, remove furniture/clutter, enhance weather, blur private info/faces/plates, blur trademarks. Everything else is prohibited. Effective 2019-10-16. | [Realcomp policy changes](https://realcomp.moveinmichigan.com/News-Events/Feature-2018/November-2018/Policy-Changes) — verified summary. |
| **Bright MLS** (mid-Atlantic) | Virtual staging is not prohibited; it must reflect a true picture and be disclosed in **both** the Private and Public remarks fields. | Support article body could not be fetched. Search-result snippet of [Bright MLS "Virtual Staging"](https://support.brightmls.com/s/article/Virtual-Staging) says exactly that. **Snippet-verified only; treat the exact wording as UNVERIFIED.** |
| **NWMLS** (Washington) | Secondary reports say Rule 105(d) requires a "virtually staged" label visible to consumers, on the image or in the photo description, and prohibits photos showing people. | Rulebook is members-only. **UNVERIFIED exact text.** |
| **CREB** (Alberta, Canada) | Virtual staging is permitted when it adds virtual unattached goods (chattels) of realistic size, and must be disclosed in public remarks under CREB Rules Part III 2.04(g). "Virtual enhancing" — changing walls, layout, windows, replacing carpet with hardwood, moving appliances, adding windows/skylights/beams/fireplaces, or showing better repair — is not permitted on MLS. | [CREB, "Virtual staging vs. virtual enhancing"](https://www.creblink.com/crebtalk/Articles/2026/April/virtual_staging_vs_virtual_enhancing/) — verified summary; the article also reports a disclosed case of a C$1,000 fine under the Real Estate Services Act. |

Three practical conclusions:

1. **"Disclose it" is not one requirement.** It can mean a file stamp, a caption, a public-remarks sentence, a private-remarks note, an adjacent original, or a listing field. PropertyFlow does none of the MLS-field or file-level forms today.
2. **Some rules require the original.** CRMLS and California's statute are the clearest. A product that stores only the staged output cannot satisfy a side-by-side rule by itself.
3. **The rules are not uniform across the U.S., let alone Canada.** A single hardcoded label is a global default, not a compliance strategy.

## 3. State statutes: California and Wisconsin

### California AB 723 (2025)

AB 723 (Chapter 497, approved October 10, 2025) adds Business and Professions Code §10140.8. As chaptered, it applies to an advertisement or promotional material for the **sale** of real property. A broker, salesperson, or person acting on their behalf who includes a digitally altered image must include:

- a statement disclosing that the image was altered; and
- a link to a publicly accessible website, URL, or QR code containing the clearly identified original unaltered image.

The statement must be reasonably conspicuous and located on or adjacent to the image. If the image is posted on a website the advertiser controls, the original or a link must also be there. "Digitally altered image" is defined broadly: photo editing or AI that adds, removes, or changes elements, including fixtures, furniture, appliances, flooring, walls, paint, hardscape, landscape, facade, floor plans, and elements outside or visible from the property (streetlights, utility poles, views through windows, neighboring properties). Lighting, sharpening, white balance, color correction, angle, straightening, cropping, and exposure are excluded. ([AB 723 chaptered text](https://leginfo.legislature.ca.gov/faces/billNavClient.xhtml?bill_id=202520260AB723).)

The operative date is reported as January 1, 2026 in secondary sources; I did not confirm that date against the chaptered text. **UNVERIFIED operative date.** More importantly, the sale-only scope is on the face of the bill, so applying it to a rental listing is a counsel question.

### Wisconsin 2025 Act 69

2025 Assembly Bill 456, published as Wisconsin Act 69 on December 10, 2025, creates Wis. Stat. §452.136(1m), effective **January 1, 2027**:

> "Advertising enhanced by technology. A licensee shall in all advertising disclose if the advertising has been altered or modified using technology, including artificial intelligence, to add, remove, or change elements of the property that creates a false or misleading impression of the property."

([2025 Wisconsin Act 69](https://docs.legis.wisconsin.gov/2025/related/acts/69), sec. 4; effective date sec. 9.)

This is a licensee duty, in "all advertising," with no sale/rental limitation in the quoted subsection. It does not prescribe a watermark or an adjacent original; it requires disclosure. Whether a UI badge that travels with the image satisfies it when the image is republished is exactly the kind of question the statute does not answer.

### Texas and Alberta

Texas's requirement is in the licensing/TREC framework described above, not a virtual-staging-specific statute. Alberta's rule is a CREB MLS rule, backed by the Real Estate Services Act; the CREB article reports a fine, but I did not independently retrieve the disciplinary decision. **UNVERIFIED case details.**

## 4. Federal: FTC deception and fair housing

### FTC

Section 5 of the FTC Act, 15 U.S.C. §45(a)(1):

> "Unfair methods of competition in or affecting commerce, and unfair or deceptive acts or practices in or affecting commerce, are hereby declared unlawful."

([govinfo, 15 U.S.C. §45](https://www.govinfo.gov/content/pkg/USCODE-2023-title15/html/USCODE-2023-title15-chap2-subchapI-sec45.htm).)

The FTC's 1983 Deception Policy Statement supplies the test:

> "the Commission will find deception if there is a representation, omission or practice that is likely to mislead the consumer acting reasonably in the circumstances, to the consumer's detriment."

A statement is material if it is likely to affect the consumer's conduct or decision. Actual deception is not required; likely deception is enough. ([FTC Deception Policy Statement, PDF](https://www.ftc.gov/system/files/documents/public_statements/410531/831014deceptionstmt.pdf); ftc.gov returned 403 to automated fetch, so I read the [Wayback copy](https://web.archive.org/web/2023id_/https://www.ftc.gov/system/files/documents/public_statements/410531/831014deceptionstmt.pdf).)

For an objective claim — "this room has a fireplace," "this unit has a view" — the FTC's advertising guidance expects a reasonable basis before the claim is disseminated. I could not fetch the Advertising FAQs page directly (403), so I am citing the URL without quoting it: [FTC Advertising FAQs](https://www.ftc.gov/business-guidance/resources/advertising-faqs-guide-small-business). The .com Disclosures guidance is the general framework for clear and conspicuous online disclosure ([FTC .com Disclosures](https://www.ftc.gov/business-guidance/resources/com-disclosures-how-make-effective-disclosures-digital-advertising)).

A staged image with no disclosure is a candidate representation that the room is furnished as shown. A disclosure that is buried, separated from the image, or stripped in syndication weakens the defense. The FTC does not require a particular label; it asks whether the net impression is misleading.

### Fair housing

The Fair Housing Act's advertising provision, 42 U.S.C. §3604(c), prohibits notices or statements that indicate a preference, limitation, or discrimination based on a protected class. HUD's implementing regulation is explicit about images: 24 C.F.R. §100.75(c)(1) prohibits:

> "[u]sing words, phrases, photographs, illustrations, symbols or forms which convey that dwellings are available or not available to a particular group of persons because of [protected characteristics]."

HUD's April 29, 2024 guidance, "Advertising of Housing, Credit, and Other Real Estate-Related Transactions through Digital Platforms," applies the FHA to advertising, including AI-assisted advertising and ad delivery. It states that violations may occur when ad targeting or delivery is used to "display content that could discourage or deter potential consumers," and it lists the protected classes: race, color, national origin, religion, sex (including gender identity and sexual orientation), disability, and familial status. The standard is the ordinary reader or listener, regardless of intent; the guidance cites *Rodriguez v. Village Green Realty*, 788 F.3d 31 (2d Cir. 2015). ([HUD guidance, PDF](https://archives.hud.gov/news/2024/FHEO_Guidance_on_Advertising_through_Digital_Platforms.pdf); [HUD press release](https://archives.hud.gov/news/2024/pr24-098.cfm).)

Applied to staging: a nursery, religious art, family photos, luxury cues, or a layout that reads as inaccessible can convey who the unit is for. The regulation names photographs, not just words. PropertyFlow's notes scan does not look at the rendering, so it cannot catch this. The fact that the image is "just furniture" is not a defense if the net impression is exclusionary.

## 5. Platform rules: Zillow and Airbnb

**Zillow.** Zillow's July 2026 post, "Zillow's take on AI-generated listing photos and why transparency matters," is reported to support clear disclosure when AI materially alters a listing image, consistent with standards requiring photos to accurately represent the home. The page returns 403 to automated fetch even with a browser user agent. I saw the wording only in search snippets and secondary coverage, so I am marking the full policy **partially verified / UNVERIFIED as a quotable rule**. URL: [Zillow news post](https://www.zillow.com/news/ai-generated-listing-photos-and-why-transparency-matters/).

**Airbnb.** Airbnb's Ground rules for home hosts are verified:

> "The place provided should be the one that was booked, and the photos and description on the listing page should accurately represent the space provided (with some minor differences allowed for hotel-like representative inventory). Any content that misrepresents the listing or misleads guests violates this policy. We will ask hosts to remove content if AI or other digital technology has been used to edit flaws, hide damage, add amenities or attributes that are not part of a listing, or otherwise misrepresent the listing."

([Airbnb Ground rules for home hosts](https://www.airbnb.ca/help/article/2895); airbnb.com redirects to airbnb.ca.)

Airbnb's rule is accuracy-based, not label-based. A disclosed image that adds an amenity the listing does not have is still a violation. That is a useful counterweight to the intuition that disclosure cures everything.

I did not find a verifiable, current Redfin policy on virtual staging; do not cite one. **UNVERIFIED.**

## 6. What this means for PropertyFlow

| Question | What the pipeline does | What it does not do |
|---|---|---|
| Is the image labeled? | Stores `disclosureLabel = "Virtually staged"` and `disclosureRequired = true`; dashboard draws a badge over the result. | Burn the label into the file, stamp it, or put it in MLS remarks. |
| Is the original available? | Stores the source image id/URL and the output URL. | Produce a side-by-side original/rendered asset for AB 723/CRMLS-style rules. |
| Are structural claims refused? | Scans notes against 14 feature rules before calling the provider; blocks with 422. | Inspect the generated pixels or compare them to the source. |
| Is fair housing checked? | Scans notes against the shared lexicon plus a familial-status rule. | Review the rendering for discriminatory cues. |
| Can the operator publish? | Returns a JWT-guarded URL and tells the operator to keep the label. | Publish to the listing/MLS, enforce the label, or verify the operator's downstream disclosure. |
| Is there a record? | Source, notes, prompt/hash, provider/model, status, violations, label, audit action. | Guarantee the audit entry (best effort) or retain the record for a defined period. |

The honest product claim is: **constrained request, stored disclosure, attributable output.** Not: "compliant staging." The operator still has to know the MLS rule for each market, keep the original, put the disclosure where that MLS requires it, and not publish an image whose net impression is false.

## 7. What I could not verify

- **Bright MLS exact policy text.** The support article body could not be fetched; only a search snippet with the "both Private and Public remarks" sentence. Treat as snippet-verified, not primary.
- **NWMLS Rule 105(d) exact text.** The rulebook is members-only; secondary trade summaries are the only source.
- **Zillow's full post.** 403 to automated fetch; only snippets/secondary coverage.
- **California AB 723's operative date.** Secondary sources say January 1, 2026; the chaptered text is the source for the obligations, not the date.
- **Whether AB 723 applies to rental advertising.** The text says sale; no opinion here.
- **CREB's reported C$1,000 fine.** Reported in CREB's article; the disciplinary decision was not retrieved.
- **Any Redfin, Realtor.com, or other platform policy.** Not verified; not cited.
- **A NAR Standard of Practice that specifically names digital images.** Not verified; do not cite one.
- **Other states' virtual-staging statutes or commission guidance.** This note samples California, Wisconsin, Texas, and Alberta; it is not a 50-state survey.
- **Local MLS rules outside the sampled boards.** Not surveyed.

## 8. Sources

1. NAR, Code of Ethics, Article 12 — https://www.nar.realtor/sites/default/files/policies/2007/PREP-Article-12-Updated-2014.pdf
2. NAR, "When Does Photoshopping Go Too Far?" — https://www.nar.realtor/magazine/real-estate-news/technology/when-does-photoshopping-go-too-far
3. TREC, *Legal Update II 2026-2027* — https://www.trec.texas.gov/sites/default/files/Legal%20Update%20II%202026-2027.pdf
4. CRMLS, January 2026 broker report (Rule 11.5.2) — https://blog.crmls.org/brokers/january-2026-broker-report/
5. SmartMLS, "Virtually Staged Photos" — https://compliance.smartmls.com/hc/en-us/articles/34224328235675-Virtually-Staged-Photos
6. Realcomp, policy changes — https://realcomp.moveinmichigan.com/News-Events/Feature-2018/November-2018/Policy-Changes
7. Bright MLS, "Virtual Staging" (snippet only) — https://support.brightmls.com/s/article/Virtual-Staging
8. CREB, "Virtual staging vs. virtual enhancing" — https://www.creblink.com/crebtalk/Articles/2026/April/virtual_staging_vs_virtual_enhancing/
9. California AB 723 chaptered text — https://leginfo.legislature.ca.gov/faces/billNavClient.xhtml?bill_id=202520260AB723
10. Wisconsin 2025 Act 69 — https://docs.legis.wisconsin.gov/2025/related/acts/69
11. 15 U.S.C. §45 — https://www.govinfo.gov/content/pkg/USCODE-2023-title15/html/USCODE-2023-title15-chap2-subchapI-sec45.htm
12. FTC Deception Policy Statement — https://www.ftc.gov/system/files/documents/public_statements/410531/831014deceptionstmt.pdf (Wayback copy used)
13. FTC Advertising FAQs — https://www.ftc.gov/business-guidance/resources/advertising-faqs-guide-small-business
14. FTC .com Disclosures — https://www.ftc.gov/business-guidance/resources/com-disclosures-how-make-effective-disclosures-digital-advertising
15. HUD FHEO advertising guidance (2024) — https://archives.hud.gov/news/2024/FHEO_Guidance_on_Advertising_through_Digital_Platforms.pdf
16. HUD press release 24-098 — https://archives.hud.gov/news/2024/pr24-098.cfm
17. Zillow, AI-generated listing photos (partially verified) — https://www.zillow.com/news/ai-generated-listing-photos-and-why-transparency-matters/
18. Airbnb, Ground rules for home hosts — https://www.airbnb.ca/help/article/2895
