import { Type } from "@google/genai";
import { generateWithRetry } from "./geminiHelper";
import { DEFAULT_LEVEL_CODES, splitLevels } from "./seniority";
import type { ApolloSearchFilters } from "./types";

const CITY_MAP: Array<[RegExp, string[]]> = [
  [/\b(delhi|new delhi|ncr)\b/i, ["Delhi, India", "New Delhi, India", "Gurugram, India", "Noida, India"]],
  [/\b(gurgaon|gurugram)\b/i, ["Gurugram, India", "Gurgaon, India", "Delhi, India"]],
  [/\bnoida\b/i, ["Noida, India", "Greater Noida, India", "Delhi, India"]],
  [/\bmumbai\b/i, ["Mumbai, India", "Navi Mumbai, India", "Thane, India"]],
  [/\b(bangalore|bengaluru)\b/i, ["Bengaluru, India", "Bangalore, India"]],
  [/\bpune\b/i, ["Pune, India"]],
  [/\bhyderabad\b/i, ["Hyderabad, India"]],
  [/\bchennai\b/i, ["Chennai, India"]],
  [/\bkolkata\b/i, ["Kolkata, India"]],
  [/\bahmedabad\b/i, ["Ahmedabad, India"]],
  [/\bjaipur\b/i, ["Jaipur, India"]],
  [/\bchandigarh\b/i, ["Chandigarh, India"]],
  [/\bsurat\b/i, ["Surat, India"]],
  [/\b(kochi|cochin)\b/i, ["Kochi, India"]],
  [/\bindore\b/i, ["Indore, India"]],
  [/\blucknow\b/i, ["Lucknow, India"]],
  [/\bnagpur\b/i, ["Nagpur, India"]],
  [/\bcoimbatore\b/i, ["Coimbatore, India"]],
  [/\bvadodara\b/i, ["Vadodara, India"]],
  [/\bindia\b/i, ["India"]],
  [/\bdubai\b/i, ["Dubai, United Arab Emirates"]],
  [/\babu dhabi\b/i, ["Abu Dhabi, United Arab Emirates"]],
  [/\buae\b|\bunited arab emirates\b/i, ["United Arab Emirates"]],
  [/\blondon\b/i, ["London, United Kingdom"]],
  [/\buk\b|\bunited kingdom\b/i, ["United Kingdom"]],
  [/\bsingapore\b/i, ["Singapore"]],
  [/\bnew york\b/i, ["New York, United States"]],
  [/\bsan francisco\b|\bsilicon valley\b/i, ["San Francisco, United States"]],
  [/\busa\b|\bunited states\b/i, ["United States"]],
  [/\btoronto\b/i, ["Toronto, Canada"]],
  [/\bsydney\b/i, ["Sydney, Australia"]],
  [/\bhong kong\b/i, ["Hong Kong"]],
];

const INDUSTRY_MAP: Array<[RegExp, string[]]> = [
  [/\b(tech|software|it\b|saas|cloud|ai\b|artificial intelligence|cyber|data)\b/i, ["information technology", "software", "saas", "internet", "technology"]],
  [/\b(fintech|finance|financial|banking|nbfc|wealth|insurance|payments)\b/i, ["financial services", "fintech", "banking", "investment"]],
  [/\b(vc|venture capital|private equity|family office|fund|asset management)\b/i, ["venture capital", "private equity", "investment management"]],
  [/\b(real estate|property|construction|infra|infrastructure|architecture)\b/i, ["real estate", "construction", "architecture"]],
  [/\b(health|healthcare|pharma|pharmaceutical|biotech|medical|hospital)\b/i, ["hospital & health care", "pharmaceuticals", "biotechnology", "medical"]],
  [/\b(manufactur\w*|industrial\w*|factory|factories|engineering|textile\w*|steel|chemical\w*)\b/i, ["manufacturing", "industrial automation", "mechanical engineering"]],
  [/\b(auto|automotive|ev\b|mobility)\b/i, ["automotive", "electric vehicles"]],
  [/\b(ecommerce|e-commerce|retail|d2c|consumer|fmcg|fashion|apparel)\b/i, ["retail", "e-commerce", "consumer goods"]],
  [/\b(consult\w*|advisory|legal|law|accounting|ca\b)\b/i, ["management consulting", "legal services", "accounting"]],
  [/\b(logistics|supply chain|shipping|freight|transport)\b/i, ["logistics & supply chain", "transportation"]],
  [/\b(hospitality|hotel|travel|tourism|restaurant|f&b)\b/i, ["hospitality", "leisure, travel & tourism"]],
  [/\b(media|marketing|advertising|agency|pr\b|entertainment)\b/i, ["marketing & advertising", "media production"]],
  [/\b(edtech|education|university|school)\b/i, ["education management", "e-learning"]],
  [/\b(energy|solar|renewable|oil|gas|power)\b/i, ["oil & energy", "renewables & environment"]],
  [/\b(telecom|telecommunications)\b/i, ["telecommunications"]],
  [/\b(jewelry|jewellery|gems|diamond|luxury)\b/i, ["luxury goods & jewelry"]],
];

const TITLE_MAP: Array<[RegExp, string]> = [
  [/\bceos?\b|\bchief executive/i, "CEO"],
  [/\bcfos?\b|\bchief financial/i, "CFO"],
  [/\bctos?\b|\bchief technology/i, "CTO"],
  [/\bcoos?\b|\bchief operating/i, "COO"],
  [/\bcios?\b|\bchief investment/i, "CIO"],
  [/\bfounders?\b/i, "Founder"],
  [/\bco-founders?\b/i, "Co-Founder"],
  [/\bmanaging directors?\b|\bmds?\b/i, "Managing Director"],
  [/\bmanaging partners?\b/i, "Managing Partner"],
  [/\bchairm[ae]n\b/i, "Chairman"],
  [/\bvps?\b|\bvice presidents?\b/i, "Vice President"],
  [/\bdirectors?\b/i, "Director"],
];

/**
 * Deterministic fallback parser if Gemini is unavailable or fails.
 * Supports 30+ Indian & global cities, "in <Location>" extraction, 16+ industry mappings, and role detection.
 */
export function fallbackParseQuery(rawQuery: string): ApolloSearchFilters {
  const { text: cleaned, codes } = splitLevels(rawQuery);

  const locations = new Set<string>();
  for (const [pattern, locs] of CITY_MAP) {
    if (pattern.test(cleaned)) {
      locs.forEach((l) => locations.add(l));
    }
  }

  // Generic "in <City>" extraction if no known city matched
  if (locations.size === 0) {
    const inMatch = cleaned.match(/\bin\s+([A-Za-z][A-Za-z\s]{2,24})$/i);
    if (inMatch && inMatch[1]) {
      locations.add(inMatch[1].trim());
    }
  }

  const tags = new Set<string>();
  for (const [pattern, indTags] of INDUSTRY_MAP) {
    if (pattern.test(cleaned)) {
      indTags.forEach((t) => tags.add(t));
    }
  }

  const titles: string[] = [];
  for (const [pattern, titleLabel] of TITLE_MAP) {
    if (pattern.test(cleaned) && !titles.includes(titleLabel)) {
      titles.push(titleLabel);
    }
  }

  const locArr = Array.from(locations);
  const tagArr = Array.from(tags);

  return {
    rawQuery: cleaned,
    q_organization_keyword_tags: tagArr,
    person_locations: locArr,
    organization_locations: locArr,
    person_seniorities: codes.length ? codes : DEFAULT_LEVEL_CODES,
    person_titles: titles,
    q_keywords: tagArr.length === 0 ? cleaned : undefined,
  };
}

/**
 * Uses Gemini to convert a free-form target description (e.g. "tech industries in Delhi")
 * into structured Apollo.io /mixed_people/api_search parameters, with rich deterministic fallback.
 */
export async function parseTargetQueryWithGemini(rawQuery: string): Promise<ApolloSearchFilters> {
  const { text: cleaned, codes } = splitLevels(rawQuery);
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    return fallbackParseQuery(rawQuery);
  }

  try {
    const response = await generateWithRetry(apiKey, {
      contents: `Convert this B2B/HNI real-estate prospect search prompt into Apollo.io People Search API filters.

Target prompt: "${cleaned}"

Guidelines:
- q_organization_keyword_tags: 2 to 6 concise industry/sector keywords (e.g. for "tech industries", use ["information technology", "software", "saas", "internet", "technology"]).
- person_locations & organization_locations: Expand city/region names into Apollo-friendly "City, Country" strings (e.g. "Delhi" -> ["Delhi, India", "New Delhi, India", "Gurugram, India", "Noida, India"]). If no location is mentioned, return [].
- person_seniorities: Choose from ["owner", "founder", "c_suite", "partner", "vp", "head", "director", "manager"]. For real-estate/wealth outreach, default to ["founder", "owner", "c_suite", "partner", "vp", "director"] unless the user specifically asked for other levels.
- person_titles: Only populate if the user named specific titles (e.g. "CTOs", "CFOs", "HR Heads"); otherwise return [].
- q_keywords: Optional general keyword string if industry tags alone are too narrow, otherwise empty string.`,
      config: {
        temperature: 0.1,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            q_organization_keyword_tags: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            person_locations: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            organization_locations: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            person_seniorities: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            person_titles: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            q_keywords: { type: Type.STRING },
          },
          required: [
            "q_organization_keyword_tags",
            "person_locations",
            "organization_locations",
            "person_seniorities",
            "person_titles",
          ],
        },
      },
    });

    const text = response.text?.trim();
    if (!text) return fallbackParseQuery(rawQuery);

    const parsed = JSON.parse(text) as Partial<ApolloSearchFilters>;
    return {
      rawQuery: cleaned,
      q_organization_keyword_tags: Array.isArray(parsed.q_organization_keyword_tags)
        ? parsed.q_organization_keyword_tags.filter(Boolean)
        : [],
      person_locations: Array.isArray(parsed.person_locations)
        ? parsed.person_locations.filter(Boolean)
        : [],
      organization_locations: Array.isArray(parsed.organization_locations)
        ? parsed.organization_locations.filter(Boolean)
        : [],
      // Levels picked on the dashboard are exact: they override Gemini's guess.
      person_seniorities: codes.length
        ? codes
        : Array.isArray(parsed.person_seniorities) && parsed.person_seniorities.length > 0
        ? parsed.person_seniorities.filter(Boolean)
        : DEFAULT_LEVEL_CODES,
      person_titles: Array.isArray(parsed.person_titles)
        ? parsed.person_titles.filter(Boolean)
        : [],
      q_keywords: parsed.q_keywords?.trim() || undefined,
    };
  } catch (err) {
    console.warn("[queryParser] Gemini parse failed, using fallback:", err);
    return fallbackParseQuery(rawQuery);
  }
}
