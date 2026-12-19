import { Type } from "@google/genai";
import {
  buildEmailHtml,
  buildRelevantBackupEmail,
  classifyProspect,
  validateDraftQuality,
  withOptOut,
} from "./backupTemplates";
import { generateWithRetry } from "./geminiHelper";
import type { DraftedIntroEmail, OutreachContact } from "./types";

export { buildEmailHtml, buildRelevantBackupEmail, classifyProspect, validateDraftQuality };

/**
 * Drafts a single personalized intro email using Gemini,
 * backed by a deterministic, role- and geography-matched fixed backup structure
 * whenever Gemini is unavailable, times out, or fails validation.
 */
export async function draftIntroEmailWithGemini(
  contact: OutreachContact,
  senderName: string
): Promise<DraftedIntroEmail> {
  const classified = classifyProspect(contact);
  const { archetype, geoSegment, cleanFirstName, cleanCompanyName, cleanCity, cleanIndustry } =
    classified;

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    return buildRelevantBackupEmail(contact, senderName);
  }

  const isSelfAshish = senderName.toLowerCase().includes("ashish");
  const senderContext = isSelfAshish
    ? "Ashish Lalwani himself, a RERA-licensed senior Dubai real estate advisor with over 23 years of experience in the market (living and advising in Dubai since 2003). Write in first person (I / my) — NEVER say 'reaching out from the office of Ashish Lalwani'."
    : `${senderName} from Ashish Lalwani's team (reaching out from the office of Ashish Lalwani, a senior Dubai real estate advisor with over 23 years of experience in the market, living and advising in Dubai since 2003). Explicitly introduce yourself as "${senderName} from Ashish Lalwani's team" or "${senderName}, part of Ashish Lalwani's advisory team in Dubai".`;

  const geoInstruction =
    geoSegment === "uae_local"
      ? "The prospect is ALREADY based in the UAE/Dubai — do NOT call them an NRI or overseas buyer; focus on net rental yield, developer track records, and portfolio upgrades across Dubai."
      : geoSegment === "india_nri"
      ? "The prospect is based in India — naturally mention NRIs, cross-border rules, and UAE Golden Visa (AED 2M+) alongside straight net yield numbers."
      : "The prospect is an international investor outside India/UAE — focus on tax-free net rental yields, USD-pegged capital preservation, and UAE Golden Visa residency.";

  let angleGuidance = "";
  if (archetype === "discreet_hni") {
    angleGuidance = `USE ARCHETYPE: DISCREET HNI / PRINCIPAL ADVISORY:
- Introduce ${senderContext}
- Position as a discreet point of contact if they or their family ever evaluate residential, commercial, or branded investment property in Dubai — not pushing a listing.
- Mention 23+ years in Dubai, RERA-licensed advisor, guiding HNIs, families, and principals across market cycles.
- Philosophy: never overwhelm a client with 200 options, never judge a project by its brochure; evaluate by developer delivery record, long-term community demand, and downside risk, working directly with Tier-1 developers (Emaar, Nakheel, Sobha, Meraas, Omniyat, Aldar).
- Mention examples like Palm Jumeirah waterfront villas, Dubai Hills Estate golf-side homes, or yield-focused commercial assets.
- Soft CTA: ask if it makes sense to connect for a private conversation when the timing is right.
- Sign off with "Best regards," followed by "${senderName}".`;
  } else if (archetype === "finance_investment") {
    angleGuidance = `USE ARCHETYPE: ANALYTICAL FINANCE & INVESTMENT LEADER:
- Introduce ${senderContext}
- Appeal to their analytical lens: contrast promotional brochures with straight numbers — real net yields after service charges, developer delivery/escrow track records, and downside protection across Downtown Dubai, Business Bay, Dubai Hills, Dubai Marina, and JVC.
- Mention weekly walkthroughs and market briefs at ashishlalwani.com (over 43,000 investors follow the updates).
- Soft CTA: ask if they'd be open to a brief, no-pressure 15-minute intro call if Dubai real estate is on their radar over the next 6–12 months.
- Sign off with "Warm regards," followed by "${senderName}".`;
  } else {
    angleGuidance = `USE ARCHETYPE: STRAIGHT-NUMBERS INVESTOR / FOUNDER BRIEF (${archetype}):
- Introduce ${senderContext}
- Contrast the common problem: getting flooded with 50 brochures and "urgent deal of the day" pitches with very little clarity on real net yields, developer delivery history, or cross-border rules.
- Highlight the track record: living and advising in Dubai since 2003, comparing off-plan vs. ready options, vetting developer track records, and structuring portfolios for rental income across Downtown Dubai, Dubai Marina, Business Bay, Dubai Hills, and JVC.
- Mention weekly walkthroughs and market briefs at ashishlalwani.com (over 43,000 investors follow the updates).
- Soft CTA: ask if they'd be open to a brief, no-pressure 15-minute intro call if Dubai real estate is on their radar over the next 6–12 months.
- Sign off with "Warm regards," followed by "${senderName}".`;
  }

  const sizeTier = contact.companySizeTier ?? "unknown";
  const sizeLabel =
    sizeTier === "boutique"
      ? `Boutique / Small (${contact.companySize ?? "1–50"} employees)`
      : sizeTier === "mid_market"
      ? `Mid-Market (${contact.companySize ?? "51–250"} employees)`
      : sizeTier === "enterprise"
      ? `Enterprise (${contact.companySize ?? "251+"} employees)`
      : "Not specified";

  const sizeRule =
    sizeTier === "boutique"
      ? "They lead a boutique/smaller firm — keep it founder-to-founder, nimble, and focused on high-conviction personal/client opportunities."
      : sizeTier === "mid_market"
      ? "They lead a growing mid-market firm — frame around scaling cross-border portfolio diversification, JV/investor appetite, and straight net yields."
      : sizeTier === "enterprise"
      ? "They are a senior leader at a large enterprise — keep it executive-brief, institutional-grade, and focused on Tier-1 Dubai developers and capital preservation."
      : "Adapt naturally to their role and company context.";

  const prompt = `Write ONE concise, natural, peer-to-peer intro email from ${senderName} (Dubai real estate advisory) to the prospect below.

PROSPECT DETAILS:
- Greeting Name: ${cleanFirstName}
- Title / Post: ${contact.title}
- Company: ${cleanCompanyName || contact.companyName}
- Company Size: ${sizeLabel}
- Industry: ${cleanIndustry || "Not specified"}
- Place / Location: ${[cleanCity, contact.country].filter(Boolean).join(", ") || "Global"}

GEOGRAPHIC RULE:
${geoInstruction}

SIZE & ROLE RULE:
${sizeRule}

${angleGuidance}

STRICT RULES:
1. Start with "Hi ${cleanFirstName}," on its own line.
2. Keep the tone understated, calm, and high-trust — never pushy, never salesy, no bullet lists, no emojis, NO placeholder brackets like [Name].
3. Lightly adapt 1 phrase to fit their background without sounding automated or mentioning Apollo.
4. Include "ashishlalwani.com" naturally if not using discreet_hni.
5. Subject line: short, natural, 5 to 10 words, no clickbait, no ALL CAPS.
6. Return JSON with "subject" and "bodyText" only.`;

  try {
    const response = await generateWithRetry(apiKey, {
      contents: prompt,
      config: {
        temperature: 0.4,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            subject: { type: Type.STRING },
            bodyText: { type: Type.STRING },
          },
          required: ["subject", "bodyText"],
        },
      },
    });

    const raw = response.text?.trim();
    if (!raw) {
      return buildRelevantBackupEmail(contact, senderName);
    }

    const parsed = JSON.parse(raw) as { subject?: string; bodyText?: string };
    if (!validateDraftQuality(parsed, contact)) {
      console.warn(
        `[drafter] Gemini draft failed quality check for ${contact.fullName}, using verified backup template.`
      );
      return buildRelevantBackupEmail(contact, senderName);
    }

    const subject = parsed.subject!.trim();
    const lines = parsed.bodyText!.trim().split(/\r?\n/);
    // Guarantee line 1 always greets the exact Apollo person name ("Hi <FirstName>,")
    if (/^(hi|hello|dear)\b/i.test(lines[0] || "")) {
      lines[0] = `Hi ${cleanFirstName},`;
    }
    const coreText = lines.join("\n").trim();

    return {
      subject,
      bodyText: withOptOut(coreText),
      bodyHtml: buildEmailHtml(coreText, senderName),
      angle: archetype,
      draftSource: "gemini",
    };
  } catch (err) {
    console.warn(
      `[drafter] Gemini draft unavailable for ${contact.fullName}, using verified backup template:`,
      err instanceof Error ? err.message : err
    );
    return buildRelevantBackupEmail(contact, senderName);
  }
}
