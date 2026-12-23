import crypto from "node:crypto";
import { getISTParts, getThirtyDayCycleInfo, isWithinSlidingWindowDays } from "./schedule";
import { loadOutreachConfig, loadOutreachHistory, saveOutreachConfig } from "./storage";
import type {
  DraftedIntroEmail,
  OutreachContact,
  SheetDailyMetricRow,
  SheetLeadRow,
  SheetRotationMode,
  SheetSyncState,
  OutreachTargetsConfig,
} from "./types";

export const ACTIVE_TAB_NAME = "Active_Outreach";
export const ARCHIVE_TAB_NAME = "Suppression_Archive";
export const METRICS_TAB_NAME = "Daily_Metrics";

export const ACTIVE_HEADERS = [
  "Sent Date (IST)",
  "Status",
  "Campaign Query",
  "Contact Name",
  "Title",
  "Company",
  "Location",
  "Email",
  "Email Type",
  "Archetype / Source",
  "Subject Line",
  "Sender",
  "Apollo Person ID",
];

export const ARCHIVE_HEADERS = [
  "Email",
  "Apollo Person ID",
  "Company",
  "First Contacted IST",
  "Cycle Archived At",
];

export const METRICS_HEADERS = [
  "Date IST",
  "Target",
  "Companies Found",
  "Leads Emailed",
  "Sheet Cleared?",
];

let cachedSheetState: { state: SheetSyncState; expiresAt: number } | null = null;
const CACHE_TTL_MS = 45_000;

let cachedServiceToken: { accessToken: string; expiresAt: number } | null = null;

export function invalidateSheetCache(): void {
  cachedSheetState = null;
}

export function getGoogleSheetMode(): "webhook" | "service_account" | "none" {
  const webhookUrl = process.env.GSHEET_WEBHOOK_URL?.trim();
  if (webhookUrl) return "webhook";

  const spreadsheetId = process.env.GSHEET_SPREADSHEET_ID?.trim();
  const clientEmail = process.env.GSHEET_CLIENT_EMAIL?.trim();
  const privateKey = process.env.GSHEET_PRIVATE_KEY?.trim();
  if (spreadsheetId && clientEmail && privateKey) {
    return "service_account";
  }

  return "none";
}

export function isGoogleSheetConfigured(): boolean {
  return getGoogleSheetMode() !== "none";
}

export function getGoogleSheetPublicUrl(): string | null {
  const explicitUrl = process.env.GSHEET_PUBLIC_URL?.trim();
  if (explicitUrl) return explicitUrl;

  const spreadsheetId = process.env.GSHEET_SPREADSHEET_ID?.trim();
  if (spreadsheetId) {
    return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
  }

  return null;
}

export function buildSheetLeadRow(params: {
  contact: OutreachContact;
  draft?: DraftedIntroEmail;
  status: "SENT" | "QUEUED" | "FAILED";
  recipientEmail: string;
  campaignQuery: string;
  senderName: string;
  senderEmail: string;
  now?: Date;
}): SheetLeadRow {
  const ist = getISTParts(params.now ?? new Date());
  const locationParts = [params.contact.city, params.contact.country].filter(Boolean);
  const archetypeSource = params.draft
    ? `${params.draft.angle} (${params.draft.draftSource ?? "gemini"})`
    : "n/a";

  return {
    sentDateIst: `${ist.dateKey} ${ist.formattedTime}`,
    status: params.status,
    campaignQuery: params.campaignQuery,
    contactName: params.contact.fullName || params.contact.firstName || "Executive",
    title: params.contact.title || "",
    company: params.contact.companyName || "",
    location: locationParts.join(", "),
    email: params.recipientEmail.trim().toLowerCase(),
    emailType: params.contact.emailType || "corporate",
    archetypeSource,
    subjectLine: params.draft?.subject || "",
    sender: `${params.senderName} <${params.senderEmail}>`,
    apolloPersonId: params.contact.personId || "",
  };
}

function leadRowToCells(row: SheetLeadRow): string[] {
  return [
    row.sentDateIst,
    row.status,
    row.campaignQuery,
    row.contactName,
    row.title,
    row.company,
    row.location,
    row.email.trim().toLowerCase(),
    row.emailType,
    row.archetypeSource,
    row.subjectLine,
    row.sender,
    row.apolloPersonId,
    row.draft ?? "",
  ];
}

function buildFallbackLocalState(error?: string, now: Date = new Date()): SheetSyncState {
  const config = loadOutreachConfig();
  const history = loadOutreachHistory();
  const todayKey = getISTParts(now).dateKey;
  const cycle = getThirtyDayCycleInfo(config.cycleStartedAt, now);
  const recentEntries = Object.entries(history.sentEmails).filter(([, v]) =>
    isWithinSlidingWindowDays(v.sentAt, now, 30)
  );
  const knownEmails = recentEntries.map(([e]) => e.trim().toLowerCase());
  const knownPersonIds = recentEntries
    .map(([, v]) => v.personId)
    .filter(Boolean);

  return {
    connected: false,
    mode: getGoogleSheetMode(),
    sheetUrl: getGoogleSheetPublicUrl(),
    knownEmails,
    knownPersonIds,
    activeRowCount: knownEmails.length,
    archivedRowCount: 0,
    sentTodayCount: history.dailyStats[todayKey]?.leadsEmailed ?? 0,
    cycleStartedAt: cycle.cycleStartedAt,
    daysUntilClear: cycle.daysRemaining,
    error,
  };
}

// ---------------------------------------------------------------------------
// Google Service Account JWT + Sheets v4 REST Client (Zero extra npm deps)
// ---------------------------------------------------------------------------

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf-8") : input;
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function getServiceAccountAccessToken(): Promise<string> {
  if (cachedServiceToken && Date.now() < cachedServiceToken.expiresAt - 60_000) {
    return cachedServiceToken.accessToken;
  }

  const clientEmail = process.env.GSHEET_CLIENT_EMAIL?.trim();
  const rawKey = process.env.GSHEET_PRIVATE_KEY?.trim();
  if (!clientEmail || !rawKey) {
    throw new Error("Missing GSHEET_CLIENT_EMAIL or GSHEET_PRIVATE_KEY");
  }

  const privateKey = rawKey.replace(/\\n/g, "\n");
  const nowSec = Math.floor(Date.now() / 1000);

  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      iss: clientEmail,
      scope: "https://www.googleapis.com/auth/spreadsheets",
      aud: "https://oauth2.googleapis.com/token",
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );

  const unsigned = `${header}.${payload}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(unsigned);
  const signature = base64UrlEncode(signer.sign(privateKey));
  const assertion = `${unsigned}.${signature}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Google OAuth token exchange failed (${res.status}): ${txt.slice(0, 200)}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in?: number };
  cachedServiceToken = {
    accessToken: data.access_token,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
  return data.access_token;
}

async function ensureServiceAccountTabs(token: string, spreadsheetId: string): Promise<void> {
  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties.title`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!metaRes.ok) {
    const txt = await metaRes.text();
    throw new Error(`Failed to inspect Google Sheet (${metaRes.status}): ${txt.slice(0, 200)}`);
  }

  const meta = (await metaRes.json()) as {
    sheets?: Array<{ properties?: { title?: string } }>;
  };
  const existing = new Set(
    (meta.sheets || []).map((s) => s.properties?.title || "").filter(Boolean)
  );

  const requiredTabs: Array<{ title: string; headers: string[] }> = [
    { title: ACTIVE_TAB_NAME, headers: ACTIVE_HEADERS },
    { title: ARCHIVE_TAB_NAME, headers: ARCHIVE_HEADERS },
    { title: METRICS_TAB_NAME, headers: METRICS_HEADERS },
  ];

  const addSheetRequests = requiredTabs
    .filter((t) => !existing.has(t.title))
    .map((t) => ({
      addSheet: {
        properties: {
          title: t.title,
          gridProperties: { frozenRowCount: 1 },
        },
      },
    }));

  if (addSheetRequests.length > 0) {
    await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ requests: addSheetRequests }),
    });
  }

  for (const tab of requiredTabs) {
    if (!existing.has(tab.title)) {
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
          `${tab.title}!A1`
        )}?valueInputOption=USER_ENTERED`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ values: [tab.headers] }),
        }
      );
    }
  }
}

async function readSheetTabValues(
  token: string,
  spreadsheetId: string,
  range: string
): Promise<string[][]> {
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
      range
    )}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) return [];
  const data = (await res.json()) as { values?: string[][] };
  return Array.isArray(data.values) ? data.values : [];
}

// ---------------------------------------------------------------------------
// Public API: Fetch State, Upsert Rows, Log Daily Metrics, Rotate 30-Day Sheet
// ---------------------------------------------------------------------------

export async function fetchSheetState(options?: {
  forceRefresh?: boolean;
  now?: Date;
}): Promise<SheetSyncState> {
  const forceRefresh = options?.forceRefresh ?? false;
  if (!forceRefresh && cachedSheetState && Date.now() < cachedSheetState.expiresAt) {
    return cachedSheetState.state;
  }

  const mode = getGoogleSheetMode();
  if (mode === "none") {
    return buildFallbackLocalState();
  }

  const now = options?.now ?? new Date();
  const todayKey = getISTParts(now).dateKey;
  const config = loadOutreachConfig();

  try {
    if (mode === "webhook") {
      const webhookUrl = process.env.GSHEET_WEBHOOK_URL!.trim();
      const separator = webhookUrl.includes("?") ? "&" : "?";
      const url = `${webhookUrl}${separator}action=state&dateKey=${encodeURIComponent(todayKey)}`;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      let res: Response;
      try {
        res = await fetch(url, {
          method: "GET",
          redirect: "follow",
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (!res.ok) {
        throw new Error(`Webhook HTTP ${res.status}`);
      }

      const payload = (await res.json()) as {
        ok?: boolean;
        sheetUrl?: string;
        knownEmails?: string[];
        knownPersonIds?: string[];
        activeRowCount?: number;
        archivedRowCount?: number;
        sentTodayCount?: number;
        companiesTodayCount?: number;
        summaryLoggedToday?: boolean;
        queuedCount?: number;
        sentFromQueueTodayCount?: number;
        nextQueued?: SheetLeadRow | null;
        cycleStartedAt?: string;
        config?: Partial<OutreachTargetsConfig> | null;
        error?: string;
      };

      if (payload.ok === false) {
        throw new Error(payload.error || "Apps Script returned ok=false");
      }

      const effectiveCycleStart =
        payload.cycleStartedAt && Number.isFinite(Date.parse(payload.cycleStartedAt))
          ? payload.cycleStartedAt
          : config.cycleStartedAt;

      // The sheet is the durable store (Vercel disk is ephemeral): adopt its saved config.
      const remote = payload.config;
      let configChanged = false;
      if (effectiveCycleStart !== config.cycleStartedAt) {
        config.cycleStartedAt = effectiveCycleStart;
        configChanged = true;
      }
      if (remote && Array.isArray(remote.targetQueries) && remote.targetQueries.length > 0) {
        config.targetQueries = remote.targetQueries;
        if (typeof remote.nextQueryIndex === "number") config.nextQueryIndex = remote.nextQueryIndex;
        if (typeof remote.dailyTargetMin === "number") config.dailyTargetMin = remote.dailyTargetMin;
        if (typeof remote.dailyTargetMax === "number") config.dailyTargetMax = remote.dailyTargetMax;
        if (remote.rotationMode) config.rotationMode = remote.rotationMode;
        configChanged = true;
      }
      if (configChanged) {
        saveOutreachConfig(config);
      }

      const cycle = getThirtyDayCycleInfo(effectiveCycleStart, now);
      const localHistory = loadOutreachHistory();
      const recentLocalEntries = Object.entries(localHistory.sentEmails).filter(([, v]) =>
        isWithinSlidingWindowDays(v.sentAt, now, 30)
      );
      const mergedEmails = new Set<string>(
        recentLocalEntries.map(([e]) => e.trim().toLowerCase())
      );
      for (const email of payload.knownEmails || []) {
        if (email) mergedEmails.add(email.trim().toLowerCase());
      }

      const mergedPersonIds = new Set<string>(
        recentLocalEntries
          .map(([, v]) => v.personId)
          .filter(Boolean)
      );
      for (const pid of payload.knownPersonIds || []) {
        if (pid) mergedPersonIds.add(String(pid).trim());
      }

      const state: SheetSyncState = {
        connected: true,
        mode: "webhook",
        sheetUrl: getGoogleSheetPublicUrl() || payload.sheetUrl || null,
        knownEmails: Array.from(mergedEmails),
        knownPersonIds: Array.from(mergedPersonIds),
        activeRowCount: payload.activeRowCount ?? 0,
        archivedRowCount: payload.archivedRowCount ?? 0,
        sentTodayCount: payload.sentTodayCount ?? 0,
        companiesTodayCount: payload.companiesTodayCount,
        summaryLoggedToday: payload.summaryLoggedToday,
        queuedCount: payload.queuedCount,
        sentFromQueueTodayCount: payload.sentFromQueueTodayCount,
        nextQueued: payload.nextQueued,
        cycleStartedAt: cycle.cycleStartedAt,
        daysUntilClear: cycle.daysRemaining,
      };

      cachedSheetState = { state, expiresAt: Date.now() + CACHE_TTL_MS };
      return state;
    }

    // Service Account mode
    const spreadsheetId = process.env.GSHEET_SPREADSHEET_ID!.trim();
    const token = await getServiceAccountAccessToken();
    await ensureServiceAccountTabs(token, spreadsheetId);

    const [activeRows, archiveRows] = await Promise.all([
      readSheetTabValues(token, spreadsheetId, `${ACTIVE_TAB_NAME}!A2:M`),
      readSheetTabValues(token, spreadsheetId, `${ARCHIVE_TAB_NAME}!A2:E`),
    ]);

    const localHistory = loadOutreachHistory();
    const recentLocalEntries = Object.entries(localHistory.sentEmails).filter(([, v]) =>
      isWithinSlidingWindowDays(v.sentAt, now, 30)
    );
    const knownEmails = new Set<string>(
      recentLocalEntries.map(([e]) => e.trim().toLowerCase())
    );
    const knownPersonIds = new Set<string>(
      recentLocalEntries
        .map(([, v]) => v.personId)
        .filter(Boolean)
    );

    let sentTodayCount = 0;
    for (const row of activeRows) {
      const sentDate = (row[0] || "").trim();
      const status = (row[1] || "").trim().toUpperCase();
      const email = (row[7] || "").trim().toLowerCase();
      const personId = (row[12] || "").trim();
      const withinWindow = !sentDate || isWithinSlidingWindowDays(sentDate, now, 30);
      // A failed address sits out the rest of its day, else every tick picks it again.
      const skip = status !== "FAILED" || sentDate.startsWith(todayKey);
      if (email && skip && withinWindow) knownEmails.add(email);
      if (personId && skip && withinWindow) knownPersonIds.add(personId);
      if ((status === "SENT" || status === "SENDING") && sentDate.startsWith(todayKey)) {
        sentTodayCount += 1;
      }
    }

    for (const row of archiveRows) {
      const email = (row[0] || "").trim().toLowerCase();
      const personId = (row[1] || "").trim();
      const firstContacted = (row[3] || "").trim();
      if (!isWithinSlidingWindowDays(firstContacted, now, 30)) continue;
      if (email) knownEmails.add(email);
      if (personId) knownPersonIds.add(personId);
    }

    for (const row of archiveRows) {
      const email = (row[0] || "").trim().toLowerCase();
      const personId = (row[1] || "").trim();
      if (email) knownEmails.add(email);
      if (personId) knownPersonIds.add(personId);
    }

    const cycle = getThirtyDayCycleInfo(config.cycleStartedAt, now);
    const state: SheetSyncState = {
      connected: true,
      mode: "service_account",
      sheetUrl: getGoogleSheetPublicUrl(),
      knownEmails: Array.from(knownEmails),
      knownPersonIds: Array.from(knownPersonIds),
      activeRowCount: activeRows.length,
      archivedRowCount: archiveRows.length,
      sentTodayCount,
      cycleStartedAt: cycle.cycleStartedAt,
      daysUntilClear: cycle.daysRemaining,
    };

    cachedSheetState = { state, expiresAt: Date.now() + CACHE_TTL_MS };
    return state;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return buildFallbackLocalState(message);
  }
}

export async function syncRowsToGoogleSheet(
  rows: SheetLeadRow[]
): Promise<{ synced: boolean; count: number; error?: string }> {
  if (rows.length === 0) {
    return { synced: false, count: 0 };
  }

  const mode = getGoogleSheetMode();
  if (mode === "none") {
    return { synced: false, count: 0 };
  }

  invalidateSheetCache();

  try {
    if (mode === "webhook") {
      const webhookUrl = process.env.GSHEET_WEBHOOK_URL!.trim();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      let res: Response;
      try {
        res = await fetch(webhookUrl, {
          method: "POST",
          redirect: "follow",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({
            action: "upsert_rows",
            rows,
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      if (!res.ok) {
        throw new Error(`Webhook HTTP ${res.status}`);
      }
      return { synced: true, count: rows.length };
    }

    // Service Account mode: upsert by Email (Col H, index 7)
    const spreadsheetId = process.env.GSHEET_SPREADSHEET_ID!.trim();
    const token = await getServiceAccountAccessToken();
    await ensureServiceAccountTabs(token, spreadsheetId);

    const existing = await readSheetTabValues(token, spreadsheetId, `${ACTIVE_TAB_NAME}!A2:M`);
    const emailToRowNumber = new Map<string, number>();
    existing.forEach((r, idx) => {
      const em = (r[7] || "").trim().toLowerCase();
      if (em) emailToRowNumber.set(em, idx + 2);
    });

    const updates: Array<{ range: string; values: string[][] }> = [];
    const appends: string[][] = [];

    for (const row of rows) {
      const key = row.email.trim().toLowerCase();
      const cells = leadRowToCells(row);
      const rowNum = emailToRowNumber.get(key);
      if (rowNum) {
        updates.push({
          range: `${ACTIVE_TAB_NAME}!A${rowNum}:M${rowNum}`,
          values: [cells],
        });
      } else {
        appends.push(cells);
      }
    }

    if (updates.length > 0) {
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            valueInputOption: "USER_ENTERED",
            data: updates,
          }),
        }
      );
    }

    if (appends.length > 0) {
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
          `${ACTIVE_TAB_NAME}!A:M`
        )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ values: appends }),
        }
      );
    }

    return { synced: true, count: rows.length };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { synced: false, count: 0, error: message };
  }
}

/**
 * Atomically claims an address for sending (Apps Script holds a document lock),
 * so overlapping ticks or schedulers can never email the same person twice.
 * Returns claimed:true when sheet mode is not webhook (no shared lock available)
 * Network or webhook errors return claimed:false (fail closed).
 */
export async function claimEmailInSheet(
  row: SheetLeadRow
): Promise<{ claimed: boolean; reason?: string }> {
  if (getGoogleSheetMode() !== "webhook") {
    return { claimed: true };
  }

  try {
    const res = await fetch(process.env.GSHEET_WEBHOOK_URL!.trim(), {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "claim_email", row }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
    const payload = (await res.json()) as { ok?: boolean; claimed?: boolean; reason?: string; error?: string };
    if (payload.ok === false) throw new Error(payload.error || "claim_email returned ok=false");
    invalidateSheetCache();
    return { claimed: payload.claimed !== false, reason: payload.reason };
  } catch (err) {
    // Fail closed: never send when the lock could not be taken.
    return { claimed: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Persists target queries / query index / daily bounds in the sheet webhook (survives Vercel cold starts). */
export async function pushConfigToSheet(config: OutreachTargetsConfig): Promise<void> {
  if (getGoogleSheetMode() !== "webhook") return;
  try {
    await fetch(process.env.GSHEET_WEBHOOK_URL!.trim(), {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "set_config",
        config: {
          targetQueries: config.targetQueries,
          nextQueryIndex: config.nextQueryIndex,
          dailyTargetMin: config.dailyTargetMin,
          dailyTargetMax: config.dailyTargetMax,
          rotationMode: config.rotationMode,
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    invalidateSheetCache();
  } catch {
    // best effort: local copy still applies for this instance
  }
}

async function postSummaryAction(
  action: "claim_summary" | "release_summary",
  metric: SheetDailyMetricRow
): Promise<{ claimed: boolean }> {
  const res = await fetch(process.env.GSHEET_WEBHOOK_URL!.trim(), {
    method: "POST",
    redirect: "follow",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({ action, metric }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
  const payload = (await res.json()) as { ok?: boolean; claimed?: boolean; error?: string };
  if (payload.ok === false) throw new Error(payload.error || `${action} returned ok=false`);
  invalidateSheetCache();
  return { claimed: payload.claimed !== false };
}

/**
 * Atomically claims today's daily report (first caller wins, under the Apps Script lock).
 * Non-webhook modes have no shared lock and always return claimed:true.
 * Errors propagate so the caller does not send without a claim.
 */
export async function claimDailySummary(metric: SheetDailyMetricRow): Promise<boolean> {
  if (getGoogleSheetMode() !== "webhook") return true;
  return (await postSummaryAction("claim_summary", metric)).claimed;
}

/** Releases a claim so a later ping can retry (only used when nothing was emailed). */
export async function releaseDailySummary(metric: SheetDailyMetricRow): Promise<void> {
  if (getGoogleSheetMode() !== "webhook") return;
  try {
    await postSummaryAction("release_summary", metric);
  } catch {
    // best effort
  }
}

export async function syncDailyMetricsToGoogleSheet(
  metric: SheetDailyMetricRow
): Promise<{ synced: boolean; error?: string }> {
  const mode = getGoogleSheetMode();
  if (mode === "none") return { synced: false };

  invalidateSheetCache();

  try {
    if (mode === "webhook") {
      const webhookUrl = process.env.GSHEET_WEBHOOK_URL!.trim();
      const res = await fetch(webhookUrl, {
        method: "POST",
        redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "log_daily_metrics",
          metric,
        }),
      });
      if (!res.ok) throw new Error(`Webhook HTTP ${res.status}`);
      return { synced: true };
    }

    const spreadsheetId = process.env.GSHEET_SPREADSHEET_ID!.trim();
    const token = await getServiceAccountAccessToken();
    await ensureServiceAccountTabs(token, spreadsheetId);

    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
        `${METRICS_TAB_NAME}!A:E`
      )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          values: [
            [
              metric.dateIst,
              String(metric.target),
              String(metric.companiesFound),
              String(metric.leadsEmailed),
              metric.sheetCleared,
            ],
          ],
        }),
      }
    );
    return { synced: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { synced: false, error: message };
  }
}

export async function rotateGoogleSheetThirtyDays(
  mode: SheetRotationMode = "archive_and_clear",
  now: Date = new Date()
): Promise<{
  rotated: boolean;
  archivedCount: number;
  newCycleStartedAt: string;
  error?: string;
}> {
  const newCycleStartedAt = now.toISOString();
  const sheetMode = getGoogleSheetMode();
  invalidateSheetCache();

  if (sheetMode === "none") {
    return {
      rotated: false,
      archivedCount: 0,
      newCycleStartedAt,
    };
  }

  try {
    if (sheetMode === "webhook") {
      const webhookUrl = process.env.GSHEET_WEBHOOK_URL!.trim();
      const res = await fetch(webhookUrl, {
        method: "POST",
        redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          action: "rotate_30_days",
          mode,
          newCycleStartedAt,
        }),
      });

      if (!res.ok) {
        throw new Error(`Webhook HTTP ${res.status}`);
      }

      const payload = (await res.json()) as {
        ok?: boolean;
        archivedCount?: number;
        error?: string;
      };
      if (payload.ok === false) {
        throw new Error(payload.error || "Apps Script rotation returned ok=false");
      }

      return {
        rotated: true,
        archivedCount: payload.archivedCount ?? 0,
        newCycleStartedAt,
      };
    }

    // Service Account mode
    const spreadsheetId = process.env.GSHEET_SPREADSHEET_ID!.trim();
    const token = await getServiceAccountAccessToken();
    await ensureServiceAccountTabs(token, spreadsheetId);

    const activeRows = await readSheetTabValues(token, spreadsheetId, `${ACTIVE_TAB_NAME}!A2:M`);
    let archivedCount = 0;

    if (mode === "archive_and_clear" && activeRows.length > 0) {
      const istLabel = `${getISTParts(now).dateKey} ${getISTParts(now).formattedTime}`;
      const archiveCells = activeRows
        .filter((r) => (r[7] || "").trim())
        .map((r) => [
          (r[7] || "").trim().toLowerCase(),
          (r[12] || "").trim(),
          (r[5] || "").trim(),
          (r[0] || "").trim(),
          istLabel,
        ]);

      if (archiveCells.length > 0) {
        await fetch(
          `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
            `${ARCHIVE_TAB_NAME}!A:E`
          )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ values: archiveCells }),
          }
        );
        archivedCount = archiveCells.length;
      }
    } else if (mode === "hard_clear") {
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
          `${ARCHIVE_TAB_NAME}!A2:E`
        )}:clear`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
    }

    await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(
        `${ACTIVE_TAB_NAME}!A2:M`
      )}:clear`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }
    );

    return {
      rotated: true,
      archivedCount,
      newCycleStartedAt,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      rotated: false,
      archivedCount: 0,
      newCycleStartedAt,
      error: message,
    };
  }
}
