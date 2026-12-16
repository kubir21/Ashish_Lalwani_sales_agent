import {
  isAlreadySentEmail,
  isJunkOrInvalidEmail,
  loadApolloPeopleCache,
  loadOutreachHistory,
  saveApolloPeopleCache,
} from "./storage";
import type { ApolloSearchFilters, CompanySizeTier, EmailType, OutreachContact } from "./types";

export function classifyCompanySize(size: number | null | undefined): CompanySizeTier {
  if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) return "unknown";
  if (size <= 50) return "boutique";
  if (size <= 250) return "mid_market";
  return "enterprise";
}

const APOLLO_SEARCH_URL = "https://api.apollo.io/api/v1/mixed_people/api_search";
const APOLLO_BULK_MATCH_URL = "https://api.apollo.io/api/v1/people/bulk_match";

export interface ApolloPersonStub {
  id: string;
  first_name?: string;
  last_name?: string;
  name?: string;
  title?: string;
  has_email?: boolean;
  organization?: {
    name?: string;
    primary_domain?: string;
    website_url?: string;
  };
}

interface ApolloBulkMatchPerson {
  id?: string;
  first_name?: string;
  last_name?: string;
  name?: string;
  title?: string;
  seniority?: string;
  email?: string | null;
  email_status?: string | null;
  personal_emails?: string[];
  linkedin_url?: string | null;
  city?: string | null;
  country?: string | null;
  organization?: {
    name?: string;
    primary_domain?: string;
    website_url?: string;
    industry?: string;
    short_description?: string;
    estimated_num_employees?: number;
  };
}

/**
 * Selects the best deliverable email from an Apollo person record:
 * corporate email first, then falling back to personal_emails[] if corporate is unavailable.
 */
export function selectBestEmail(
  corporateEmail: string | null | undefined,
  personalEmails: string[] | null | undefined
): { email: string | null; emailType: EmailType | null } {
  if (corporateEmail && !isJunkOrInvalidEmail(corporateEmail)) {
    return { email: corporateEmail.trim().toLowerCase(), emailType: "corporate" };
  }
  if (Array.isArray(personalEmails)) {
    for (const candidate of personalEmails) {
      if (candidate && !isJunkOrInvalidEmail(candidate)) {
        return { email: candidate.trim().toLowerCase(), emailType: "personal" };
      }
    }
  }
  return { email: null, emailType: null };
}

function buildSearchPayload(filters: ApolloSearchFilters, page: number, perPage: number, relaxed: boolean) {
  const payload: Record<string, unknown> = {
    page,
    per_page: perPage,
  };

  if (filters.person_seniorities.length > 0) {
    payload.person_seniorities = filters.person_seniorities;
  }
  if (filters.person_titles.length > 0) {
    payload.person_titles = filters.person_titles;
  }

  if (!relaxed) {
    if (filters.person_locations.length > 0) {
      payload.person_locations = filters.person_locations;
    } else if (filters.organization_locations.length > 0) {
      payload.organization_locations = filters.organization_locations;
    }
    if (filters.q_organization_keyword_tags.length > 0) {
      payload.q_organization_keyword_tags = filters.q_organization_keyword_tags;
    }
    if (filters.q_keywords) {
      payload.q_keywords = filters.q_keywords;
    }
  } else {
    // Relaxed mode: broaden to organization_locations + q_keywords when strict tags return too few
    if (filters.organization_locations.length > 0) {
      payload.organization_locations = filters.organization_locations;
    }
    const kw = [filters.q_keywords, ...filters.q_organization_keyword_tags.slice(0, 2)]
      .filter(Boolean)
      .join(" ");
    if (kw) payload.q_keywords = kw;
  }

  return payload;
}

export interface ExternalKnownDedupe {
  emails?: Set<string>;
  personIds?: Set<string>;
}

/**
 * Queries Apollo /mixed_people/api_search (0 enrichment credits) to discover matching people.
 * Filters out prospects already contacted in local history or Google Sheets before spending credits.
 */
export async function searchApolloPeople(
  filters: ApolloSearchFilters,
  limit: number,
  apiKey: string,
  externalKnown?: ExternalKnownDedupe
): Promise<ApolloPersonStub[]> {
  const perPage = Math.min(100, Math.max(25, limit * 2));
  const collected: ApolloPersonStub[] = [];
  const seenIds = new Set<string>();
  const cache = loadApolloPeopleCache();
  const history = loadOutreachHistory();

  async function runPass(relaxed: boolean, maxPages: number) {
    for (let page = 1; page <= maxPages && collected.length < limit * 2; page++) {
      const payload = buildSearchPayload(filters, page, perPage, relaxed);
      const res = await fetch(APOLLO_SEARCH_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-cache",
          "x-api-key": apiKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`Apollo search failed (${res.status}): ${errText.slice(0, 250)}`);
      }

      const data = await res.json();
      const people: ApolloPersonStub[] = Array.isArray(data?.people) ? data.people : [];
      if (people.length === 0) break;

      for (const p of people) {
        if (!p.id || seenIds.has(p.id)) continue;
        if (externalKnown?.personIds?.has(p.id)) continue;
        // Prefer records that Apollo flags as having an email
        if (p.has_email === false) continue;

        const cached = cache[p.id];
        if (cached?.email) {
          const lower = cached.email.trim().toLowerCase();
          if (isAlreadySentEmail(lower, history) || externalKnown?.emails?.has(lower)) {
            continue;
          }
        }

        seenIds.add(p.id);
        collected.push(p);
      }

      if (people.length < perPage) break;
    }
  }

  await runPass(false, 4);
  if (collected.length < limit) {
    await runPass(true, 3);
  }

  return collected.slice(0, Math.max(limit * 2, limit));
}

function mapApolloRecord(raw: ApolloBulkMatchPerson, fallbackStub?: ApolloPersonStub): OutreachContact {
  const { email, emailType } = selectBestEmail(raw.email, raw.personal_emails);
  const rawFirst = (raw.first_name || fallbackStub?.first_name || "").trim();
  const lastName = (raw.last_name || fallbackStub?.last_name || "").trim();
  const combinedName = (raw.name || fallbackStub?.name || `${rawFirst} ${lastName}`).trim();
  const fullName = combinedName || "Executive";
  const firstName = rawFirst || (combinedName ? combinedName.split(/\s+/)[0] : "");

  const org = raw.organization || fallbackStub?.organization;
  const companySize =
    typeof raw.organization?.estimated_num_employees === "number" &&
    Number.isFinite(raw.organization.estimated_num_employees)
      ? raw.organization.estimated_num_employees
      : null;

  return {
    personId: String(raw.id || fallbackStub?.id || ""),
    firstName,
    lastName,
    fullName,
    title: (raw.title || fallbackStub?.title || "Executive").trim(),
    seniority: (raw.seniority || "").trim(),
    email,
    emailType,
    emailStatus: raw.email_status ?? null,
    linkedinUrl: raw.linkedin_url ?? null,
    city: raw.city ?? null,
    country: raw.country ?? null,
    companyName: (org?.name || "Unknown Company").trim(),
    companyDomain: org?.primary_domain ?? null,
    industry: raw.organization?.industry ?? null,
    companyDescription: raw.organization?.short_description ?? null,
    companySize,
    companySizeTier: classifyCompanySize(companySize),
  };
}

/**
 * Unlocks verified corporate & personal emails via Apollo /people/bulk_match in batches of 10.
 * Uses local apollo_people_cache.json to avoid spending duplicate credits on cached contacts.
 */
export async function unlockApolloEmails(
  stubs: ApolloPersonStub[],
  limit: number,
  apiKey: string,
  revealPersonalEmails = true,
  externalKnown?: ExternalKnownDedupe
): Promise<OutreachContact[]> {
  const cache = loadApolloPeopleCache();
  const contacts: OutreachContact[] = [];
  const toUnlock: ApolloPersonStub[] = [];

  for (const stub of stubs) {
    if (externalKnown?.personIds?.has(stub.id)) continue;
    const cached = cache[stub.id];
    if (cached) {
      if (cached.email) {
        const lower = cached.email.trim().toLowerCase();
        if (externalKnown?.emails?.has(lower)) continue;
        contacts.push(cached);
      }
    } else {
      toUnlock.push(stub);
    }
  }

  // Unlock in batches of 10 until we reach `limit` deliverable emails or exhaust candidates
  for (let i = 0; i < toUnlock.length && contacts.length < limit; i += 10) {
    const remainingNeeded = limit - contacts.length;
    const batchSize = Math.min(10, Math.max(remainingNeeded, Math.min(10, remainingNeeded + 3)));
    const batch = toUnlock.slice(i, i + batchSize);
    const res = await fetch(APOLLO_BULK_MATCH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-cache",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        reveal_personal_emails: revealPersonalEmails,
        reveal_phone_number: false,
        details: batch.map((s) => ({ id: s.id })),
      }),
      signal: AbortSignal.timeout(25_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Apollo bulk_match failed (${res.status}): ${errText.slice(0, 250)}`);
    }

    const data = await res.json();
    const matches: ApolloBulkMatchPerson[] = Array.isArray(data?.matches) ? data.matches : [];

    for (let idx = 0; idx < matches.length; idx++) {
      const match = matches[idx];
      if (!match) continue;
      const stub = batch[idx];
      const mapped = mapApolloRecord(match, stub);
      if (mapped.personId) {
        cache[mapped.personId] = mapped;
      }
      if (mapped.email && contacts.length < limit) {
        contacts.push(mapped);
      }
    }
  }

  saveApolloPeopleCache(cache);
  return contacts.slice(0, limit);
}
