import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDailyTargetBounds, getISTParts, isWithinSlidingWindowDays } from "./schedule";
import type {
  CampaignRunSummary,
  DailyStatsEntry,
  OutreachContact,
  OutreachTargetsConfig,
  QueuedOutreachItem,
  SheetRotationMode,
} from "./types";

function resolveWritableDataDir(): string {
  const tmpFallback = path.join(os.tmpdir(), "ashish_outreach_data");
  if (process.env.VERCEL) {
    return tmpFallback;
  }
  const localDataDir = path.join(process.cwd(), "data");
  try {
    if (!fs.existsSync(localDataDir)) {
      fs.mkdirSync(localDataDir, { recursive: true });
    }
    fs.accessSync(localDataDir, fs.constants.W_OK);
    return localDataDir;
  } catch {
    return tmpFallback;
  }
}

const DATA_DIR = resolveWritableDataDir();
const APOLLO_CACHE_PATH = path.join(DATA_DIR, "apollo_people_cache.json");
const OUTREACH_HISTORY_PATH = path.join(DATA_DIR, "outreach_history.json");
const SEND_QUEUE_PATH = path.join(DATA_DIR, "send_queue.json");
const OUTREACH_CONFIG_PATH = path.join(DATA_DIR, "outreach_config.json");

const JUNK_EMAIL_LOCAL_PARTS = new Set([
  "jobs",
  "careers",
  "career",
  "recruitment",
  "recruiting",
  "hiring",
  "hr",
  "humanresources",
  "talent",
  "noreply",
  "no-reply",
  "no_reply",
  "hello",
  "hi",
  "hey",
  "info",
  "information",
  "contact",
  "contactus",
  "enquiry",
  "enquiries",
  "inquiry",
  "support",
  "help",
  "helpdesk",
  "admin",
  "administrator",
  "press",
  "media",
  "pr",
  "sales",
  "marketing",
  "legal",
  "compliance",
  "privacy",
  "gdpr",
  "webmaster",
  "postmaster",
]);

/**
 * Returns true if the email looks like a role/department alias or is malformed.
 */
export function isJunkOrInvalidEmail(email: string | null | undefined): boolean {
  if (!email || typeof email !== "string") return true;
  const trimmed = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return true;

  const local = trimmed.split("@")[0];
  const stripped = local.replace(/[-_.]/g, "");
  if (JUNK_EMAIL_LOCAL_PARTS.has(stripped)) return true;

  const segments = local.split(/[._-]/);
  return segments.some((seg) => seg && JUNK_EMAIL_LOCAL_PARTS.has(seg));
}

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function loadApolloPeopleCache(): Record<string, OutreachContact> {
  try {
    if (!fs.existsSync(APOLLO_CACHE_PATH)) return {};
    const raw = fs.readFileSync(APOLLO_CACHE_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveApolloPeopleCache(cache: Record<string, OutreachContact>): void {
  ensureDataDir();
  fs.writeFileSync(APOLLO_CACHE_PATH, JSON.stringify(cache, null, 2), "utf-8");
}

export interface OutreachHistoryStore {
  sentEmails: Record<
    string,
    {
      personId: string;
      fullName: string;
      companyName: string;
      subject: string;
      sentAt: string;
      runId: string;
    }
  >;
  campaigns: CampaignRunSummary[];
  dailyStats: Record<string, DailyStatsEntry>;
}

export function loadOutreachHistory(): OutreachHistoryStore {
  try {
    if (!fs.existsSync(OUTREACH_HISTORY_PATH)) {
      return { sentEmails: {}, campaigns: [], dailyStats: {} };
    }
    const raw = fs.readFileSync(OUTREACH_HISTORY_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return {
      sentEmails:
        parsed?.sentEmails && typeof parsed.sentEmails === "object" ? parsed.sentEmails : {},
      campaigns: Array.isArray(parsed?.campaigns) ? parsed.campaigns : [],
      dailyStats:
        parsed?.dailyStats && typeof parsed.dailyStats === "object" ? parsed.dailyStats : {},
    };
  } catch {
    return { sentEmails: {}, campaigns: [], dailyStats: {} };
  }
}

export function saveOutreachHistory(store: OutreachHistoryStore): void {
  ensureDataDir();
  const trimmed: OutreachHistoryStore = {
    sentEmails: store.sentEmails,
    campaigns: store.campaigns.slice(0, 50),
    dailyStats: store.dailyStats,
  };
  fs.writeFileSync(OUTREACH_HISTORY_PATH, JSON.stringify(trimmed, null, 2), "utf-8");
}

export function getOrCreateDailyStats(
  history: OutreachHistoryStore,
  dateKey: string = getISTParts().dateKey
): DailyStatsEntry {
  if (!history.dailyStats[dateKey]) {
    history.dailyStats[dateKey] = {
      companiesFound: [],
      leadsFound: [],
      leadsEmailed: 0,
    };
  }
  return history.dailyStats[dateKey];
}

export function recordDiscoveredCompanyAndLead(
  history: OutreachHistoryStore,
  companyName: string | undefined | null,
  personId: string | undefined | null,
  dateKey: string = getISTParts().dateKey
): void {
  const entry = getOrCreateDailyStats(history, dateKey);
  const cleanCompany = (companyName || "").trim().toLowerCase();
  if (
    cleanCompany &&
    cleanCompany !== "unknown company" &&
    !entry.companiesFound.includes(cleanCompany)
  ) {
    entry.companiesFound.push(cleanCompany);
  }
  const cleanPerson = (personId || "").trim();
  if (cleanPerson && !entry.leadsFound.includes(cleanPerson)) {
    entry.leadsFound.push(cleanPerson);
  }
}

export function isAlreadySentEmail(
  email: string,
  history?: OutreachHistoryStore,
  now: Date = new Date(),
  windowDays = 30
): boolean {
  const store = history ?? loadOutreachHistory();
  const entry = store.sentEmails[email.trim().toLowerCase()];
  if (!entry) return false;
  return isWithinSlidingWindowDays(entry.sentAt, now, windowDays);
}

export function pruneExpiredSentEmails(
  history: OutreachHistoryStore,
  now: Date = new Date(),
  windowDays = 30
): number {
  let pruned = 0;
  for (const [email, entry] of Object.entries(history.sentEmails)) {
    if (!isWithinSlidingWindowDays(entry?.sentAt, now, windowDays)) {
      delete history.sentEmails[email];
      pruned++;
    }
  }
  return pruned;
}

export function loadSendQueue(): QueuedOutreachItem[] {
  try {
    if (!fs.existsSync(SEND_QUEUE_PATH)) return [];
    const raw = fs.readFileSync(SEND_QUEUE_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveSendQueue(queue: QueuedOutreachItem[]): void {
  ensureDataDir();
  // Keep all pending queued items plus the latest 200 completed/failed items
  const pending = queue.filter((q) => q.status === "queued");
  const done = queue.filter((q) => q.status !== "queued").slice(-200);
  fs.writeFileSync(SEND_QUEUE_PATH, JSON.stringify([...pending, ...done], null, 2), "utf-8");
}

export function isEmailQueued(email: string, queue?: QueuedOutreachItem[]): boolean {
  const items = queue ?? loadSendQueue();
  const target = email.trim().toLowerCase();
  return items.some((q) => q.status === "queued" && q.recipientEmail.toLowerCase() === target);
}

function getDefaultTargetQueries(): string[] {
  const envQueries = process.env.OUTREACH_TARGET_QUERIES?.trim();
  if (envQueries) {
    const parsed = envQueries
      .split(/\r?\n|;|\|/)
      .map((q) => q.trim())
      .filter(Boolean);
    if (parsed.length > 0) return parsed;
  }
  return [
    "real estate companies in Delhi",
    "real estate companies in Mumbai",
    "real estate companies in Bangalore",
  ];
}

export function loadOutreachConfig(): OutreachTargetsConfig {
  const bounds = getDailyTargetBounds();
  const defaultCycleStart = new Date().toISOString();
  const defaultQueries = getDefaultTargetQueries();
  try {
    if (!fs.existsSync(OUTREACH_CONFIG_PATH)) {
      return {
        targetQueries: [...defaultQueries],
        nextQueryIndex: 0,
        dailyTargetMin: bounds.min,
        dailyTargetMax: bounds.max,
        cycleStartedAt: defaultCycleStart,
        rotationMode: "archive_and_clear",
      };
    }
    const raw = fs.readFileSync(OUTREACH_CONFIG_PATH, "utf-8");
    const parsed = JSON.parse(raw);
    const queries = Array.isArray(parsed?.targetQueries)
      ? parsed.targetQueries
          .map((q: unknown) => (typeof q === "string" ? q.trim() : ""))
          .filter(Boolean)
      : [...defaultQueries];

    const customBounds = getDailyTargetBounds(
      typeof parsed?.dailyTargetMin === "number" ? parsed.dailyTargetMin : undefined,
      typeof parsed?.dailyTargetMax === "number" ? parsed.dailyTargetMax : undefined
    );

    const cycleStartedAt =
      typeof parsed?.cycleStartedAt === "string" && Number.isFinite(Date.parse(parsed.cycleStartedAt))
        ? parsed.cycleStartedAt
        : defaultCycleStart;

    const rotationMode: SheetRotationMode =
      parsed?.rotationMode === "hard_clear" ? "hard_clear" : "archive_and_clear";

    return {
      targetQueries: queries,
      nextQueryIndex:
        typeof parsed?.nextQueryIndex === "number" && parsed.nextQueryIndex >= 0
          ? parsed.nextQueryIndex
          : 0,
      dailyTargetMin: customBounds.min,
      dailyTargetMax: customBounds.max,
      cycleStartedAt,
      lastRotatedAt: typeof parsed?.lastRotatedAt === "string" ? parsed.lastRotatedAt : undefined,
      rotationMode,
    };
  } catch {
    return {
      targetQueries: [...defaultQueries],
      nextQueryIndex: 0,
      dailyTargetMin: bounds.min,
      dailyTargetMax: bounds.max,
      cycleStartedAt: defaultCycleStart,
      rotationMode: "archive_and_clear",
    };
  }
}

export function saveOutreachConfig(config: OutreachTargetsConfig): OutreachTargetsConfig {
  ensureDataDir();
  const bounds = getDailyTargetBounds(config.dailyTargetMin, config.dailyTargetMax);
  const cleanedQueries = (config.targetQueries || []).map((q) => q.trim()).filter(Boolean);
  const normalized: OutreachTargetsConfig = {
    targetQueries: cleanedQueries,
    nextQueryIndex:
      cleanedQueries.length > 0 ? Math.max(0, config.nextQueryIndex % cleanedQueries.length) : 0,
    dailyTargetMin: bounds.min,
    dailyTargetMax: bounds.max,
    cycleStartedAt: config.cycleStartedAt || new Date().toISOString(),
    lastRotatedAt: config.lastRotatedAt,
    rotationMode: config.rotationMode === "hard_clear" ? "hard_clear" : "archive_and_clear",
  };
  fs.writeFileSync(OUTREACH_CONFIG_PATH, JSON.stringify(normalized, null, 2), "utf-8");
  return normalized;
}

/**
 * Rotates local 30-day outreach state in lockstep with the Google Sheet 30-day clear.
 * - "archive_and_clear": clears active campaign run list while keeping `sentEmails` suppression
 *   so nobody from previous 30-day cycles gets double-emailed.
 * - "hard_clear": clears both active campaigns and `sentEmails` suppression so past contacts
 *   become re-eligible after 30 days.
 */
export function rotateLocalThirtyDayCycle(
  mode?: SheetRotationMode,
  now: Date = new Date()
): {
  mode: SheetRotationMode;
  archivedOrClearedEmails: number;
  newCycleStartedAt: string;
} {
  const config = loadOutreachConfig();
  const effectiveMode: SheetRotationMode = mode ?? config.rotationMode ?? "archive_and_clear";
  const history = loadOutreachHistory();
  const emailCount = Object.keys(history.sentEmails).length;

  history.campaigns = [];
  if (effectiveMode === "hard_clear") {
    // Preserve any contacts emailed within the last 30 days so a cycle boundary
    // never re-emails someone from Day 29 on Day 32.
    pruneExpiredSentEmails(history, now, 30);
  }

  const todayKey = getISTParts(now).dateKey;
  const todayStats = getOrCreateDailyStats(history, todayKey);
  todayStats.sheetRotated = true;
  saveOutreachHistory(history);

  const isoNow = now.toISOString();
  config.cycleStartedAt = isoNow;
  config.lastRotatedAt = isoNow;
  saveOutreachConfig(config);

  return {
    mode: effectiveMode,
    archivedOrClearedEmails: emailCount,
    newCycleStartedAt: isoNow,
  };
}
