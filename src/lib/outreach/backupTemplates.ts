import type { DraftedIntroEmail, OutreachAngle, OutreachContact } from "./types";

export type GeoSegment = "india_nri" | "uae_local" | "global_investor";

export interface ProspectClassification {
  archetype: OutreachAngle;
  geoSegment: GeoSegment;
  cleanFirstName: string;
  cleanCompanyName: string;
  cleanCity: string | null;
  cleanIndustry: string | null;
}

const INDIAN_CITY_HINTS = new Set([
  "delhi",
  "new delhi",
  "gurugram",
  "gurgaon",
  "noida",
  "greater noida",
  "faridabad",
  "ghaziabad",
  "mumbai",
  "navi mumbai",
  "thane",
  "bengaluru",
  "bangalore",
  "pune",
  "hyderabad",
  "chennai",
  "kolkata",
  "ahmedabad",
  "jaipur",
  "chandigarh",
  "surat",
  "kochi",
  "indore",
  "lucknow",
  "nagpur",
  "coimbatore",
  "vadodara",
]);

const UAE_CITY_HINTS = new Set([
  "dubai",
  "abu dhabi",
  "sharjah",
  "ajman",
  "ras al khaimah",
  "fujairah",
]);

/**
 * Strips legal suffixes like "Pvt. Ltd.", "Private Limited", "LLC", "Inc."
 * so company mentions in subjects and body read naturally.
 */
export function cleanCompanyName(raw: string | null | undefined): string {
  const base = (raw || "").trim();
  if (!base || base.toLowerCase() === "unknown company") return "";
  let stripped = base;
  const suffixRe =
    /,?\s+\b(private limited|pvt\.?\s*ltd\.?|limited|ltd\.?|inc\.?|incorporated|corp\.?|corporation|llc|l\.l\.c\.?|llp|plc|gmbh|india)\b\.?$/i;
  while (suffixRe.test(stripped)) {
    stripped = stripped.replace(suffixRe, "").trim();
  }
  return stripped || base;
}

const HONORIFIC_PREFIXES = new Set([
  "mr",
  "mrs",
  "ms",
  "miss",
  "dr",
  "prof",
  "ca",
  "cs",
  "er",
  "adv",
  "shri",
  "smt",
  "sir",
]);

const NON_PERSON_TOKENS = new Set([
  "there",
  "executive",
  "unknown",
  "team",
  "admin",
  "info",
  "office",
  "support",
  "contact",
  "founder",
  "director",
]);

function normalizeNameCasing(token: string): string {
  if (!token) return token;
  // Normalize ALL CAPS ("SANDEEP") or all lowercase ("sandeep") to Title Case ("Sandeep")
  if (token === token.toUpperCase() || token === token.toLowerCase()) {
    return token
      .split("-")
      .map((part) =>
        part ? part.charAt(0).toUpperCase() + part.slice(1).toLowerCase() : ""
      )
      .join("-");
  }
  return token;
}

/**
 * Extracts a clean, properly cased personal first name from Apollo's `firstName` and `fullName`.
 * Handles honorifics ("Dr. Vikram" -> "Vikram"), leading initials ("K. Siddharth" -> "Siddharth"),
 * and ALL-CAPS/lowercase Apollo records ("SANDEEP" -> "Sandeep").
 */
export function cleanFirstName(
  rawFirstName: string | null | undefined,
  rawFullName?: string | null | undefined
): string {
  const combinedSource = [rawFirstName, rawFullName]
    .map((s) => (s || "").trim())
    .filter(Boolean)
    .join(" ");

  const tokens = combinedSource
    .replace(/[,()]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[^a-zA-Z]+|[^a-zA-Z.-]+$/g, ""))
    .filter(Boolean);

  for (const rawToken of tokens) {
    const strippedDots = rawToken.replace(/\./g, "");
    const lower = strippedDots.toLowerCase();
    if (!strippedDots || strippedDots.length < 2) continue; // skip single initials like "K."
    if (HONORIFIC_PREFIXES.has(lower)) continue; // skip "Dr.", "Mr.", "CA", etc.
    if (NON_PERSON_TOKENS.has(lower)) continue; // skip placeholders like "Executive" or "There"
    if (!/[a-zA-Z]{2,}/.test(strippedDots)) continue;
    return normalizeNameCasing(strippedDots);
  }

  return "there";
}

function cleanIndustryLabel(raw: string | null | undefined): string | null {
  const val = (raw || "").trim();
  if (!val) return null;
  const lower = val.toLowerCase();
  if (lower.includes("information technology") || lower.includes("computer software")) {
    return "technology";
  }
  if (lower.includes("internet")) return "tech";
  if (lower.includes("financial services")) return "financial services";
  return val;
}

/**
 * Deterministically classifies any Apollo prospect into the right email archetype
 * and geographic angle so both Gemini and the backup templates stay 100% relevant.
 */
export function classifyProspect(contact: OutreachContact): ProspectClassification {
  const titleLower = (contact.title || "").toLowerCase();
  const seniorityLower = (contact.seniority || "").toLowerCase();
  const industryLower = (contact.industry || "").toLowerCase();

  let archetype: OutreachAngle = "corporate_leader";

  if (
    /\b(chairman|chairperson|managing partner|family office|owner|promoter|principal)\b/.test(
      titleLower
    ) ||
    (seniorityLower === "owner" && !/\bfounder\b/.test(titleLower))
  ) {
    archetype = "discreet_hni";
  } else if (
    /\b(cfo|chief financial|cio|chief investment|vp finance|director of finance|finance director|treasurer|fund manager|venture partner|general partner|private equity|wealth)\b/.test(
      titleLower
    ) ||
    (/\b(venture capital|private equity|investment management|capital markets)\b/.test(
      industryLower
    ) &&
      /\b(partner|director|vp|head|chief)\b/.test(titleLower))
  ) {
    archetype = "finance_investment";
  } else if (
    /\b(founder|co-founder|cofounder|ceo|chief executive|managing director|president)\b/.test(
      titleLower
    ) ||
    seniorityLower === "founder"
  ) {
    archetype = "founder_ceo";
  }

  const countryLower = (contact.country || "").trim().toLowerCase();
  const cityLower = (contact.city || "").trim().toLowerCase();

  let geoSegment: GeoSegment = "global_investor";
  if (
    countryLower === "united arab emirates" ||
    countryLower === "uae" ||
    UAE_CITY_HINTS.has(cityLower)
  ) {
    geoSegment = "uae_local";
  } else if (countryLower === "india" || INDIAN_CITY_HINTS.has(cityLower)) {
    geoSegment = "india_nri";
  }

  return {
    archetype,
    geoSegment,
    cleanFirstName: cleanFirstName(contact.firstName, contact.fullName),
    cleanCompanyName: cleanCompanyName(contact.companyName),
    cleanCity: contact.city?.trim() || null,
    cleanIndustry: cleanIndustryLabel(contact.industry),
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const OPT_OUT_LINE =
  "If this isn't relevant, just reply with \"unsubscribe\" and I won't contact you again.";

/** Appends the opt-out line to a plain-text body (idempotent). */
export function withOptOut(bodyText: string): string {
  const trimmed = bodyText.trim();
  return trimmed.includes(OPT_OUT_LINE) ? trimmed : `${trimmed}\n\n${OPT_OUT_LINE}`;
}

/**
 * Converts plain-text drafted email into clean HTML with clickable ashishlalwani.com link
 * and a refined executive signature block for the sender.
 */
export function buildEmailHtml(bodyText: string, senderName: string): string {
  const escaped = escapeHtml(bodyText.trim());
  const withLinks = escaped.replace(
    /\bashishlalwani\.com\b/gi,
    '<a href="https://ashishlalwani.com/" target="_blank" rel="noopener noreferrer" style="color:#8a6b3e;text-decoration:underline;">ashishlalwani.com</a>'
  );
  const paragraphs = withLinks
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 14px 0;">${p.replace(/\n/g, "<br/>")}</p>`)
    .join("\n");

  const safeSender = escapeHtml(senderName);
  const isSelfAshish = senderName.toLowerCase().includes("ashish");
  const roleSubtitle = isSelfAshish
    ? "Senior Dubai Real Estate Advisor"
    : "Office of Ashish Lalwani · Senior Dubai Real Estate Advisor";

  return `<!DOCTYPE html>
<html>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; font-size: 15px; color: #1a1a1a; line-height: 1.65; margin: 0; padding: 0;">
  <div style="max-width: 600px; margin: 0 auto; padding: 12px 4px;">
    ${paragraphs}
    <table style="border-top: 1px solid #e5e0d5; margin-top: 22px; padding-top: 14px; width: 100%; max-width: 520px; font-size: 13px; color: #475569;">
      <tr>
        <td>
          <div style="font-weight: 700; font-size: 15px; color: #111111;">${safeSender}</div>
          <div style="color: #8a6b3e; font-size: 12px; font-weight: 600; margin-top: 2px;">
            ${roleSubtitle}
          </div>
          <div style="color: #64748b; font-size: 12px; margin-top: 2px;">
            Vibgyor Real Estate · <i>Always the right investment</i>
          </div>
          <div style="margin-top: 8px; color: #334155; font-size: 12px; line-height: 1.55;">
            Office 2104, Control Tower, Motor City, Dubai, UAE<br/>
            WhatsApp: <a href="https://wa.me/971545821600" style="color: #16a34a; text-decoration: none; font-weight: 600;">+971 54 582 1600</a> |
            Web: <a href="https://ashishlalwani.com/" style="color: #8a6b3e; text-decoration: none;">ashishlalwani.com</a>
          </div>
        </td>
      </tr>
    </table>
    <p style="margin: 16px 0 0 0; font-size: 11px; color: #94a3b8;">${escapeHtml(OPT_OUT_LINE)}</p>
  </div>
</body>
</html>`;
}

function buildIntroLine(senderName: string, variant: "team" | "office"): string {
  if (senderName.toLowerCase().includes("ashish")) {
    return "I am Ashish Lalwani, a RERA-licensed senior Dubai real estate advisor living and working in Dubai since 2003.";
  }
  if (variant === "team") {
    return `I'm ${senderName}, from Ashish Lalwani's advisory team in Dubai.`;
  }
  return `I'm ${senderName}, reaching out from the office of Ashish Lalwani, a senior Dubai real estate advisor with over 23 years of experience in the market.`;
}

function buildGeoInvestorSentence(geo: GeoSegment, city: string | null): string {
  const cityPhrase = city ? ` in ${city}` : "";
  if (geo === "uae_local") {
    return "Having lived and advised in Dubai since 2003, Ashish works with Dubai-based executives and families who want straight numbers: comparing off-plan vs. ready communities, vetting developer delivery track records, and structuring portfolios for net rental yield across Downtown Dubai, Dubai Marina, Business Bay, Dubai Hills, and JVC.";
  }
  if (geo === "india_nri") {
    return `Having lived and advised in Dubai since 2003, Ashish works with founders, NRIs${cityPhrase}, and global investors who want straight numbers: comparing off-plan vs. ready options, vetting developer track records, and structuring portfolios for both rental income and UAE Golden Visa eligibility across Downtown Dubai, Dubai Marina, Business Bay, Dubai Hills, and JVC.`;
  }
  return `Having lived and advised in Dubai since 2003, Ashish works with international investors${cityPhrase} who want straight numbers: comparing off-plan vs. ready options, vetting developer track records, and structuring portfolios for tax-free rental yield and UAE Golden Visa residency across Downtown Dubai, Dubai Marina, Business Bay, Dubai Hills, and JVC.`;
}

/**
 * Deterministic, role- and geography-matched backup email builder.
 * Guarantees every outbound email stays relevant and well-structured even if Gemini is unavailable.
 */
function buildBackupEmailCore(
  contact: OutreachContact,
  senderName: string
): DraftedIntroEmail {
  const c = classifyProspect(contact);
  const { archetype, geoSegment, cleanFirstName: firstName, cleanCompanyName: company, cleanCity: city, cleanIndustry: industry } = c;
  const isSelfAshish = senderName.toLowerCase().includes("ashish");
  const sizeTier = contact.companySizeTier ?? "unknown";
  const placeSuffix = city ? ` in ${city}` : "";
  const sizeContext =
    sizeTier === "boutique"
      ? `leading a nimble team at ${company}${placeSuffix}`
      : sizeTier === "mid_market"
      ? `scaling ${company}${placeSuffix}`
      : sizeTier === "enterprise"
      ? `guiding ${company}${placeSuffix}`
      : company
      ? `at ${company}${placeSuffix}`
      : placeSuffix.trim();

  if (archetype === "discreet_hni") {
    const intro = buildIntroLine(senderName, "team");
    const introduceLine = isSelfAshish
      ? "I'm writing not with a listing, but to introduce myself as a discreet point of contact if you or your family are ever evaluating residential, commercial, or branded investment property in Dubai."
      : "I'm writing to introduce Ashish, not with a listing, but as a discreet point of contact if you or your family are ever evaluating residential, commercial, or branded investment property in Dubai.";

    const ctaLine = isSelfAshish
      ? "Would it make sense to connect for a private conversation when the timing is right?"
      : "Would it make sense to connect you directly with Ashish for a private conversation when the timing is right?";

    const bodyText = `Hi ${firstName},

I hope your week is going well. ${intro}

${introduceLine}

Over 23+ years in Dubai, Ashish (a RERA-licensed real estate advisor) has guided HNIs, families, and principals through multiple market cycles. His philosophy is simple: never overwhelm a client with 200 options, and never judge a project by its brochure. He evaluates every opportunity by the developer's actual delivery record, long-term community demand, and downside risk, working directly with Tier-1 developers including Emaar, Nakheel, Sobha, Meraas, Omniyat, and Aldar.

Whether you're considering a waterfront villa on Palm Jumeirah, a golf-side home in Dubai Hills Estate, or a yield-focused commercial asset, Ashish treats every decision with the same care as his own.

${ctaLine}

Best regards,
${senderName}`;

    const subject = company
      ? `Introduction for ${company} — Ashish Lalwani's Dubai advisory`
      : "Introduction from Ashish Lalwani's advisory office in Dubai";

    return {
      subject,
      bodyText,
      bodyHtml: buildEmailHtml(bodyText, senderName),
      angle: archetype,
      draftSource: "backup_template",
    };
  }

  if (archetype === "finance_investment") {
    const intro = buildIntroLine(senderName, "office");
    const marketContext =
      geoSegment === "uae_local"
        ? "comparing true net yields after service charges, developer escrow and delivery track records, and commercial vs. residential risk across Downtown Dubai, Business Bay, Dubai Hills, and Dubai Marina"
        : "comparing true net yields after service charges, developer delivery histories, cross-border capital rules, and Golden Visa qualification across Downtown Dubai, Business Bay, Dubai Hills, Dubai Marina, and JVC";

    const ctaLine = isSelfAshish
      ? "If Dubai real estate is on your radar over the next 6 to 12 months, would you be open to a brief 15-minute intro call?"
      : "If Dubai real estate is on your radar over the next 6 to 12 months, would you be open to a brief, no-pressure 15-minute intro call with Ashish?";

    const bodyText = `Hi ${firstName},

${intro}

Most finance and investment leaders we speak with run into the same friction when looking at Dubai property: plenty of promotional brochures, with very little clarity on real net yields, developer execution records, or downside protection.

Since 2003, Ashish has worked exclusively with investors who prefer straight numbers: ${marketContext}.

You can review his weekly walkthroughs and market briefs at ashishlalwani.com, where over 43,000 investors follow his updates.

${ctaLine}

Warm regards,
${senderName}`;

    const subject = company
      ? `Straight numbers on Dubai property yields for ${company}`
      : "Straight numbers on Dubai real estate yields — Ashish Lalwani's office";

    return {
      subject,
      bodyText,
      bodyHtml: buildEmailHtml(bodyText, senderName),
      angle: archetype,
      draftSource: "backup_template",
    };
  }

  if (archetype === "founder_ceo") {
    const intro = buildIntroLine(senderName, "office");
    const sectorNote = industry
      ? `Leaders in ${industry}${city ? ` in ${city}` : ""} often tell us the same thing:`
      : "Most founders and CEOs we speak with run into the same problem:";

    const geoSentence = buildGeoInvestorSentence(geoSegment, city);
    const ctaLine = isSelfAshish
      ? "If Dubai real estate is on your radar over the next 6–12 months, would you be open to a brief, no-pressure 15-minute intro call?"
      : "If Dubai real estate is on your radar over the next 6–12 months, would you be open to a brief, no-pressure 15-minute intro call with Ashish?";

    const bodyText = `Hi ${firstName},

${intro}

${sectorNote} the moment they look at Dubai property, they get flooded with 50 brochures and "urgent deal of the day" pitches, with very little clarity on real net yields, developer delivery history, or cross-border rules.

${geoSentence}

You can see his weekly walkthroughs and market briefs at ashishlalwani.com, where over 43,000 investors follow his updates.

${ctaLine}

Warm regards,
${senderName}`;

    const subject = company
      ? `Dubai property insights for ${company} leadership`
      : "Straight numbers on Dubai real estate — Ashish Lalwani's office";

    return {
      subject,
      bodyText,
      bodyHtml: buildEmailHtml(bodyText, senderName),
      angle: archetype,
      draftSource: "backup_template",
    };
  }

  // corporate_leader (default)
  const intro = buildIntroLine(senderName, "office");
  const geoSentence = buildGeoInvestorSentence(geoSegment, city);
  const ctaLine = isSelfAshish
    ? "If Dubai real estate is on your radar over the next 6–12 months, would you be open to a brief, no-pressure 15-minute intro call?"
    : "If Dubai real estate is on your radar over the next 6–12 months, would you be open to a brief, no-pressure 15-minute intro call with Ashish?";

  const bodyText = `Hi ${firstName},

${intro}

Most investors we speak with run into the same problem: the moment they look at Dubai property, they get flooded with 50 brochures and "urgent deal of the day" pitches, with very little clarity on real net yields, developer delivery history, or cross-border rules.

${geoSentence}

You can see his weekly walkthroughs and market briefs at ashishlalwani.com, where over 43,000 investors follow his updates.

${ctaLine}

Warm regards,
${senderName}`;

  const subject = company
    ? `Quick intro for ${company} — Dubai real estate advisory`
    : "Quick intro from Ashish Lalwani's team (Dubai real estate)";

  return {
    subject,
    bodyText,
    bodyHtml: buildEmailHtml(bodyText, senderName),
    angle: archetype,
    draftSource: "backup_template",
  };
}

/**
 * Validates Gemini-generated drafts before sending.
 * Rejects unfilled placeholders, wrong/missing greetings, or malformed length.
 */
export function buildRelevantBackupEmail(
  contact: OutreachContact,
  senderName: string
): DraftedIntroEmail {
  const draft = buildBackupEmailCore(contact, senderName);
  return { ...draft, bodyText: withOptOut(draft.bodyText) };
}

export function validateDraftQuality(
  draft: { subject?: string; bodyText?: string },
  contact: OutreachContact
): boolean {
  const subject = (draft.subject || "").trim();
  const body = (draft.bodyText || "").trim();

  if (!subject || subject.length < 8 || subject.length > 100) return false;
  if (!body) return false;

  // Reject unfilled placeholder tokens like [Company], {FirstName}, <Name>
  if (/\[[^\]]{2,40}\]|\{[^}]{2,40}\}/.test(subject + "\n" + body)) {
    return false;
  }

  // Apollo text goes into the prompt, so a planted record could ask the model to add its own link.
  const rest = (subject + "\n" + body).replace(/ashishlalwani\.com/gi, "");
  if (/https?:|www\.|@|\b[a-z0-9-]+\.(com|net|org|io|in|ae|co|biz|info|xyz|me|ly)\b/i.test(rest)) {
    return false;
  }

  // Must start with a polite greeting
  if (!/^(hi|hello|dear)\s+/i.test(body)) {
    return false;
  }

  // Ensure reasonable word count (55 - 260 words)
  const words = body.split(/\s+/).filter(Boolean).length;
  if (words < 55 || words > 260) {
    return false;
  }

  // Never allow legacy test sender "Ranbir" unless the Apollo contact is literally named Ranbir
  const first = cleanFirstName(contact.firstName, contact.fullName);
  if (first.toLowerCase() !== "ranbir" && /\branbir\b/i.test(subject + "\n" + body)) {
    return false;
  }

  // Never greet a placeholder like "Hi Executive"
  if (/^(hi|hello|dear)\s+executive\b/i.test(body)) {
    return false;
  }

  // If contact has a personal first name (>=2 chars), ensure line 1 greets that exact person
  if (first !== "there") {
    const firstLine = body.split(/\r?\n/)[0].toLowerCase();
    if (!firstLine.includes(first.toLowerCase())) {
      return false;
    }
  }

  return true;
}
