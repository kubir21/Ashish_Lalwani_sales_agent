import { randomUUID } from "node:crypto";
import { searchApolloPeople, unlockApolloEmails } from "./apollo";
import { draftIntroEmailWithGemini } from "./drafter";
import {
  buildSheetLeadRow,
  claimEmailInSheet,
  fetchSheetState,
  getGoogleSheetMode,
  pushConfigToSheet,
  rotateGoogleSheetThirtyDays,
  syncRowsToGoogleSheet,
} from "./gsheet";
import { sendEmailViaProvider } from "./mailer";
import { parseTargetQueryWithGemini } from "./queryParser";
import {
  getISTParts,
  getSendsDueByNow,
  getThirtyDayCycleInfo,
  getTodaysSendTarget,
  isSundayQueueSlotIST,
  isWithinSendWindowIST,
  type ThirtyDayCycleInfo,
} from "./schedule";
import {
  getOrCreateDailyStats,
  isAlreadySentEmail,
  isEmailQueued,
  loadOutreachConfig,
  loadOutreachHistory,
  loadSendQueue,
  recordDiscoveredCompanyAndLead,
  rotateLocalThirtyDayCycle,
  saveOutreachConfig,
  saveOutreachHistory,
  saveSendQueue,
} from "./storage";
import type {
  CampaignLeadResult,
  CampaignRunSummary,
  OutreachRunOptions,
  SheetLeadRow,
  SheetRotationMode,
  SheetSyncState,
} from "./types";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Sunday-queued mails go out on top of the daily target, so they do not count against it.
function freshSentCount(state: SheetSyncState): number {
  return state.sentTodayCount - (state.sentFromQueueTodayCount ?? 0);
}

export function resolveTodaysTarget(dateKey: string = getISTParts().dateKey): number {
  const config = loadOutreachConfig();
  return getTodaysSendTarget(dateKey, config.dailyTargetMin, config.dailyTargetMax);
}

export interface CycleRotationCheckResult {
  rotated: boolean;
  mode: SheetRotationMode;
  cycle: ThirtyDayCycleInfo;
  sheetRotated: boolean;
  archivedCount: number;
  error?: string;
}

/**
 * Checks whether 30 days have elapsed in the current Google Sheet cycle (or forces rotation)
 * and rotates both local storage and the Google Sheet (`Active_Outreach` -> `Suppression_Archive`).
 */
export async function checkAndRotateThirtyDayCycle(options?: {
  force?: boolean;
  mode?: SheetRotationMode;
  now?: Date;
}): Promise<CycleRotationCheckResult> {
  const now = options?.now ?? new Date();
  const config = loadOutreachConfig();
  const effectiveMode: SheetRotationMode = options?.mode ?? config.rotationMode ?? "archive_and_clear";
  const cycle = getThirtyDayCycleInfo(config.cycleStartedAt, now);

  if (!options?.force && !cycle.shouldRotate) {
    return {
      rotated: false,
      mode: effectiveMode,
      cycle,
      sheetRotated: false,
      archivedCount: 0,
    };
  }

  const localRes = rotateLocalThirtyDayCycle(effectiveMode, now);
  const sheetRes = await rotateGoogleSheetThirtyDays(effectiveMode, now);
  const refreshedCycle = getThirtyDayCycleInfo(localRes.newCycleStartedAt, now);

  return {
    rotated: true,
    mode: effectiveMode,
    cycle: refreshedCycle,
    sheetRotated: sheetRes.rotated,
    archivedCount: Math.max(localRes.archivedOrClearedEmails, sheetRes.archivedCount),
    error: sheetRes.error,
  };
}

/**
 * Executes the outreach pipeline:
 * Query -> Gemini Filter Parsing -> Google Sheet Pre-Dedupe -> Paid Apollo Search & Bulk Unlock
 * -> Gemini / Backup Intro Drafting (From: Alina) ->
 * Sends immediately if inside 12:00 PM - 5:00 PM IST and under today's target
 * (or forceSendNow / testEmailOverride), otherwise queues in data/send_queue.json + Google Sheets.
 */
export async function runOneStepOutreach(
  options: OutreachRunOptions
): Promise<CampaignRunSummary> {
  const startedAt = new Date().toISOString();
  const runId = randomUUID().slice(0, 8);
  const query = options.query.trim();
  const limit = Math.min(150, Math.max(1, options.limit ?? 10));
  const rawSenderName = (
    options.senderName ||
    process.env.OUTREACH_SENDER_NAME ||
    "Alina"
  ).trim();
  const senderName = /^ranbir$/i.test(rawSenderName) ? "Alina" : rawSenderName;
  const senderEmail = (
    options.senderEmail ||
    process.env.GMAIL_USER ||
    process.env.BREVO_SENDER_EMAIL ||
    process.env.SENDER_EMAIL ||
    "alina@vibgyorrealestate.com"
  ).trim();
  const replyToEmail = (
    options.replyToEmail ||
    process.env.OUTREACH_REPLY_TO_EMAIL ||
    senderEmail
  ).trim();
  const testEmailOverride = options.testEmailOverride?.trim() || undefined;
  const dryRun = Boolean(options.dryRun);
  const forceSendNow = Boolean(options.forceSendNow);
  const sundayQueue = Boolean(options.sundayQueue);
  const queueOnly = sundayQueue || Boolean(options.queueOnly);
  const revealPersonalEmails = options.revealPersonalEmails ?? true;
  const emit = options.onEvent ?? (() => {});

  const apolloKey = process.env.APOLLO_API_KEY?.trim();
  if (!apolloKey) {
    throw new Error("APOLLO_API_KEY is not configured in .env.local.");
  }

  // 0. Auto-check 30-day Google Sheet rotation & fetch live sheet deduplication state
  if (!dryRun) {
    await checkAndRotateThirtyDayCycle();
  }
  const sheetState = await fetchSheetState();
  const sheetKnownEmails = new Set(sheetState.knownEmails.map((e) => e.toLowerCase()));
  const sheetKnownPersonIds = new Set(sheetState.knownPersonIds);

  // 1. Parse target prompt into Apollo filters
  emit({
    type: "status",
    stage: "parsing",
    message: `Parsing target segment "${query}" with Gemini...`,
  });
  const filters = await parseTargetQueryWithGemini(query);
  emit({ type: "filters", filters });

  // 2. Discover prospects via Apollo (0 credits, pre-deduped against Google Sheet)
  emit({
    type: "status",
    stage: "apollo_search",
    message: "Searching Apollo.io database (excluding leads already in Google Sheet)...",
  });
  const externalKnown = testEmailOverride
    ? undefined
    : { emails: sheetKnownEmails, personIds: sheetKnownPersonIds };

  const stubs = await searchApolloPeople(filters, limit, apolloKey, externalKnown);
  emit({ type: "discovered", count: stubs.length });

  // 3. Unlock verified corporate & personal emails via Apollo bulk_match
  emit({
    type: "status",
    stage: "apollo_unlock",
    message: `Unlocking emails for up to ${limit} prospects (corporate first, personal fallback)...`,
  });
  const contacts = await unlockApolloEmails(
    stubs,
    limit,
    apolloKey,
    revealPersonalEmails,
    externalKnown
  );

  const history = loadOutreachHistory();
  const queue = loadSendQueue();
  const todayIST = getISTParts();
  const dailyStats = getOrCreateDailyStats(history, todayIST.dateKey);
  dailyStats.leadsEmailed = Math.max(dailyStats.leadsEmailed, freshSentCount(sheetState));
  const todaysTarget = resolveTodaysTarget(todayIST.dateKey);

  // Record all discovered companies & prospects for today's 9 PM Daily Report
  for (const s of stubs) {
    recordDiscoveredCompanyAndLead(history, s.organization?.name, s.id, todayIST.dateKey);
  }
  for (const c of contacts) {
    recordDiscoveredCompanyAndLead(history, c.companyName, c.personId, todayIST.dateKey);
  }

  const results: CampaignLeadResult[] = [];
  const sheetRowsToSync: SheetLeadRow[] = [];
  let sentCount = 0;
  let queuedCount = 0;
  let skippedDuplicateCount = 0;
  let skippedNoEmailCount = 0;
  let failedCount = 0;

  for (const contact of contacts) {
    if (!contact.email) {
      skippedNoEmailCount++;
      const res: CampaignLeadResult = {
        contact,
        status: "skipped_no_email",
        timestamp: new Date().toISOString(),
      };
      results.push(res);
      emit({ type: "lead_result", result: res });
      continue;
    }

    const lowerEmail = contact.email.toLowerCase();
    const targetEmail = testEmailOverride || contact.email;

    if (
      !testEmailOverride &&
      (isAlreadySentEmail(lowerEmail, history) ||
        isEmailQueued(lowerEmail, queue) ||
        sheetKnownEmails.has(lowerEmail))
    ) {
      skippedDuplicateCount++;
      const res: CampaignLeadResult = {
        contact,
        status: "skipped_duplicate",
        recipientEmail: contact.email,
        timestamp: new Date().toISOString(),
      };
      results.push(res);
      emit({ type: "lead_result", result: res });
      continue;
    }

    // 4. Draft tailored intro email with Gemini (or relevant backup template fallback)
    emit({
      type: "status",
      stage: "drafting",
      message: `Drafting intro email for ${contact.fullName} (${contact.companyName})...`,
    });
    const draft = await draftIntroEmailWithGemini(contact, senderName);

    if (dryRun) {
      const res: CampaignLeadResult = {
        contact,
        draft,
        status: "dry_run",
        recipientEmail: targetEmail,
        timestamp: new Date().toISOString(),
      };
      results.push(res);
      emit({ type: "lead_result", result: res });
      continue;
    }

    const inWindow = isWithinSendWindowIST();
    const underCap = dailyStats.leadsEmailed < todaysTarget;
    const canSendImmediately =
      !queueOnly &&
      (Boolean(testEmailOverride) || forceSendNow || (inWindow && underCap));

    if (!canSendImmediately) {
      const queueReason = queueOnly
        ? `Queued for paced 12–5 PM IST sending (${todaysTarget}/day target)`
        : !underCap
        ? `Today's target (${todaysTarget}) reached — queuing for tomorrow's 12:00 PM IST window`
        : "Outside 12–5 PM IST window — queuing for 12:00 PM IST";

      emit({
        type: "status",
        stage: "queuing",
        message: `${queueReason}: ${contact.fullName} <${targetEmail}>...`,
      });
      // With the sheet webhook, the row and its draft are the queue: local files do not survive
      // on Vercel, and a second copy would be counted twice.
      const sheetQueue = !testEmailOverride && getGoogleSheetMode() === "webhook";
      if (!sundayQueue && !sheetQueue) queue.push({
        id: randomUUID().slice(0, 10),
        runId,
        query,
        contact,
        draft,
        recipientEmail: targetEmail,
        senderName,
        senderEmail,
        replyToEmail,
        queuedAt: new Date().toISOString(),
        status: "queued",
      });
      queuedCount++;
      sheetKnownEmails.add(lowerEmail);

      if (!testEmailOverride) {
        const row = buildSheetLeadRow({
          contact,
          draft,
          status: "QUEUED",
          recipientEmail: targetEmail,
          campaignQuery: query,
          senderName,
          senderEmail,
        });
        // The tag sends Sunday mails on top of the next day's target; others count toward it.
        if (sundayQueue) row.archetypeSource += " [sunday-queue]";
        if (sundayQueue || sheetQueue) {
          row.draft = JSON.stringify({ t: draft.bodyText, h: draft.bodyHtml });
        }
        sheetRowsToSync.push(row);
      }

      const res: CampaignLeadResult = {
        contact,
        draft,
        status: "queued",
        recipientEmail: targetEmail,
        timestamp: new Date().toISOString(),
      };
      results.push(res);
      emit({ type: "lead_result", result: res });
      continue;
    }

    // 5a. Atomically claim this address in the sheet so no other tick can email it too
    if (!testEmailOverride) {
      const claim = await claimEmailInSheet(
        buildSheetLeadRow({
          contact,
          draft,
          status: "QUEUED",
          recipientEmail: targetEmail,
          campaignQuery: query,
          senderName,
          senderEmail,
        })
      );
      if (!claim.claimed) {
        skippedDuplicateCount++;
        sheetKnownEmails.add(lowerEmail);
        const res: CampaignLeadResult = {
          contact,
          draft,
          status: "skipped_duplicate",
          recipientEmail: targetEmail,
          error: claim.reason ? `not claimed: ${claim.reason}` : undefined,
          timestamp: new Date().toISOString(),
        };
        results.push(res);
        emit({ type: "lead_result", result: res });
        continue;
      }
    }

    // 5b. Send immediately via configured provider (Gmail / Brevo)
    emit({
      type: "status",
      stage: "sending",
      message: `Sending email to ${contact.fullName} <${targetEmail}>...`,
    });
    try {
      const sendRes = await sendEmailViaProvider({
        toEmail: targetEmail,
        toName: contact.fullName,
        subject: draft.subject,
        bodyText: draft.bodyText,
        bodyHtml: draft.bodyHtml,
        senderName,
        senderEmail,
        replyToEmail,
      });

      sentCount++;
      dailyStats.leadsEmailed += 1;
      sheetKnownEmails.add(lowerEmail);

      if (!testEmailOverride) {
        history.sentEmails[lowerEmail] = {
          personId: contact.personId,
          fullName: contact.fullName,
          companyName: contact.companyName,
          subject: draft.subject,
          sentAt: new Date().toISOString(),
          runId,
        };
        sheetRowsToSync.push(
          buildSheetLeadRow({
            contact,
            draft,
            status: "SENT",
            recipientEmail: targetEmail,
            campaignQuery: query,
            senderName,
            senderEmail,
          })
        );
      }

      const res: CampaignLeadResult = {
        contact,
        draft,
        status: "sent",
        recipientEmail: targetEmail,
        messageId: sendRes.messageId,
        timestamp: new Date().toISOString(),
      };
      results.push(res);
      emit({ type: "lead_result", result: res });

      if (contact !== contacts[contacts.length - 1]) await sleep(1200);
    } catch (err) {
      failedCount++;
      const errMsg =
        err instanceof Error
          ? err.message || (err as { code?: string }).code || String(err)
          : String(err);

      if (!testEmailOverride) {
        sheetRowsToSync.push(
          buildSheetLeadRow({
            contact,
            draft,
            status: "FAILED",
            recipientEmail: targetEmail,
            campaignQuery: query,
            senderName,
            senderEmail,
          })
        );
      }

      const res: CampaignLeadResult = {
        contact,
        draft,
        status: "failed",
        recipientEmail: targetEmail,
        error: errMsg,
        timestamp: new Date().toISOString(),
      };
      results.push(res);
      emit({ type: "lead_result", result: res });
    }
  }

  const summary: CampaignRunSummary = {
    runId,
    query,
    filters,
    senderName,
    senderEmail,
    dryRun,
    testEmailOverride,
    discoveredCount: stubs.length,
    unlockedCount: contacts.length,
    sentCount,
    queuedCount,
    skippedDuplicateCount,
    skippedNoEmailCount,
    failedCount,
    results,
    startedAt,
    completedAt: new Date().toISOString(),
  };

  history.campaigns.unshift(summary);
  saveSendQueue(queue);
  saveOutreachHistory(history);

  if (sheetRowsToSync.length > 0) {
    await syncRowsToGoogleSheet(sheetRowsToSync);
  }

  emit({ type: "complete", summary });
  return summary;
}

export interface ProcessQueueResult {
  inWindow: boolean;
  sent: number;
  failed: number;
  transientBlocked?: boolean;
  transientError?: string;
  remainingQueued: number;
  todaysTarget: number;
  sentToday: number;
}

function isTransientNetworkMailError(err: unknown): boolean {
  const code = String((err as { code?: string })?.code || "").toUpperCase();
  const orig = String((err as { originalCode?: string })?.originalCode || "").toUpperCase();
  const msg = (err instanceof Error ? err.message : String(err)).toUpperCase();
  const transientTokens = [
    "ESOCKET",
    "ETIMEDOUT",
    "ENETUNREACH",
    "EHOSTUNREACH",
    "ECONNRESET",
    "ECONNREFUSED",
    "EAI_AGAIN",
    "ENOTFOUND",
    "CONNECTION TIMEOUT",
    "GREETING NEVER RECEIVED",
  ];
  return transientTokens.some(
    (tok) => code.includes(tok) || orig.includes(tok) || msg.includes(tok)
  );
}

/**
 * Drains queued outreach emails during the 12:00 PM – 5:00 PM IST send window,
 * stopping cleanly once today's target is reached so overflow carries to tomorrow.
 */
export async function processQueuedEmails(
  maxBatch = 10,
  forceWindow = false,
  now: Date = new Date()
): Promise<ProcessQueueResult> {
  const inWindow = forceWindow || isWithinSendWindowIST(now);
  const queue = loadSendQueue();
  const pending = queue.filter((q) => q.status === "queued");
  const todayKey = getISTParts(now).dateKey;
  const todaysTarget = resolveTodaysTarget(todayKey);
  const history = loadOutreachHistory();
  const dailyStats = getOrCreateDailyStats(history, todayKey);
  const sheetState = await fetchSheetState({ now });
  dailyStats.leadsEmailed = Math.max(dailyStats.leadsEmailed, freshSentCount(sheetState));

  if (!inWindow || pending.length === 0 || dailyStats.leadsEmailed >= todaysTarget) {
    saveOutreachHistory(history);
    return {
      inWindow,
      sent: 0,
      failed: 0,
      remainingQueued: pending.length,
      todaysTarget,
      sentToday: dailyStats.leadsEmailed,
    };
  }

  let sent = 0;
  let failed = 0;
  let processedAttempts = 0;
  let transientBlocked = false;
  let transientError: string | undefined;
  const sheetUpdates: SheetLeadRow[] = [];

  for (const item of pending) {
    if (processedAttempts >= maxBatch || sent >= maxBatch || dailyStats.leadsEmailed >= todaysTarget) {
      break;
    }
    if (!forceWindow && !isWithinSendWindowIST()) break;

    if (isAlreadySentEmail(item.recipientEmail, history)) {
      item.status = "sent";
      item.sentAt = new Date().toISOString();
      continue;
    }

    processedAttempts += 1;

    const claim = await claimEmailInSheet(
      buildSheetLeadRow({
        contact: item.contact,
        draft: item.draft,
        status: "QUEUED",
        recipientEmail: item.recipientEmail,
        campaignQuery: item.query,
        senderName: item.senderName,
        senderEmail: item.senderEmail,
      })
    );
    if (!claim.claimed) {
      // Another process already owns (or already sent) this address: drop it from the local queue.
      item.status = "failed";
      item.error = `not claimed: ${claim.reason ?? "already contacted"}`;
      continue;
    }

    try {
      await sendEmailViaProvider({
        toEmail: item.recipientEmail,
        toName: item.contact.fullName,
        subject: item.draft.subject,
        bodyText: item.draft.bodyText,
        bodyHtml: item.draft.bodyHtml,
        senderName: item.senderName,
        senderEmail: item.senderEmail,
        replyToEmail: item.replyToEmail,
      });

      item.status = "sent";
      item.sentAt = new Date().toISOString();
      item.error = undefined;
      sent++;
      dailyStats.leadsEmailed += 1;

      history.sentEmails[item.recipientEmail.toLowerCase()] = {
        personId: item.contact.personId,
        fullName: item.contact.fullName,
        companyName: item.contact.companyName,
        subject: item.draft.subject,
        sentAt: item.sentAt,
        runId: item.runId,
      };

      sheetUpdates.push(
        buildSheetLeadRow({
          contact: item.contact,
          draft: item.draft,
          status: "SENT",
          recipientEmail: item.recipientEmail,
          campaignQuery: item.query,
          senderName: item.senderName,
          senderEmail: item.senderEmail,
        })
      );

      if (maxBatch > 1) {
        await sleep(1500);
      }
    } catch (err) {
      const errMsg =
        err instanceof Error
          ? err.message || (err as { code?: string }).code || String(err)
          : String(err);

      // Keep lead QUEUED (do NOT fail or burn the queue) if SMTP port 587/465 is blocked by Wi-Fi/ISP
      if (isTransientNetworkMailError(err)) {
        transientBlocked = true;
        transientError = errMsg;
        item.status = "queued";
        item.error = `SMTP network unreachable (${errMsg}) — kept queued for retry`;
        break;
      }

      failed++;
      item.status = "failed";
      item.error = errMsg;

      sheetUpdates.push(
        buildSheetLeadRow({
          contact: item.contact,
          draft: item.draft,
          status: "FAILED",
          recipientEmail: item.recipientEmail,
          campaignQuery: item.query,
          senderName: item.senderName,
          senderEmail: item.senderEmail,
        })
      );
    }
  }

  saveSendQueue(queue);
  saveOutreachHistory(history);

  if (sheetUpdates.length > 0) {
    await syncRowsToGoogleSheet(sheetUpdates);
  }

  const remainingQueued = queue.filter((q) => q.status === "queued").length;
  return {
    inWindow,
    sent,
    failed,
    transientBlocked,
    transientError,
    remainingQueued,
    todaysTarget,
    sentToday: dailyStats.leadsEmailed,
  };
}

export interface AutoTopUpResult {
  toppedUp: boolean;
  reason?: string;
  queryUsed?: string;
  queuedAdded: number;
  todaysTarget: number;
  sentToday: number;
  pendingQueued: number;
}

/**
 * Ensures the queue + today's sent count covers today's target by pulling
 * fresh leads from the next saved Auto-Pilot Target Segment when needed.
 */
export async function ensureDailyTargetQueued(options?: {
  now?: Date;
  dryRun?: boolean;
}): Promise<AutoTopUpResult> {
  const now = options?.now ?? new Date();
  const todayKey = getISTParts(now).dateKey;
  const history = loadOutreachHistory();
  const dailyStats = getOrCreateDailyStats(history, todayKey);
  const sheetState = await fetchSheetState({ now });
  const config = loadOutreachConfig();
  const sentToday = Math.max(dailyStats.leadsEmailed, freshSentCount(sheetState));
  const queue = loadSendQueue();
  const pendingQueued = Math.max(
    queue.filter((q) => q.status === "queued").length,
    sheetState.queuedCount ?? 0
  );

  const todaysTarget = getTodaysSendTarget(
    todayKey,
    config.dailyTargetMin,
    config.dailyTargetMax
  );
  const deficit = todaysTarget - (sentToday + pendingQueued);
  if (deficit <= 0) {
    return {
      toppedUp: false,
      reason: "target_already_covered",
      queuedAdded: 0,
      todaysTarget,
      sentToday,
      pendingQueued,
    };
  }

  if (!config.targetQueries || config.targetQueries.length === 0) {
    return {
      toppedUp: false,
      reason: "no_target_queries",
      queuedAdded: 0,
      todaysTarget,
      sentToday,
      pendingQueued,
    };
  }

  if (!process.env.APOLLO_API_KEY?.trim()) {
    return {
      toppedUp: false,
      reason: "missing_apollo_api_key",
      queuedAdded: 0,
      todaysTarget,
      sentToday,
      pendingQueued,
    };
  }

  const idx = config.nextQueryIndex % config.targetQueries.length;
  const queryToRun = config.targetQueries[idx];
  config.nextQueryIndex = (idx + 1) % config.targetQueries.length;
  saveOutreachConfig(config);
  await pushConfigToSheet(config);

  const summary = await runOneStepOutreach({
    query: queryToRun,
    limit: deficit,
    queueOnly: true,
    dryRun: options?.dryRun,
  });

  return {
    toppedUp: true,
    queryUsed: queryToRun,
    queuedAdded: summary.queuedCount ?? 0,
    todaysTarget,
    sentToday,
    pendingQueued: pendingQueued + (summary.queuedCount ?? 0),
  };
}

export interface StatelessCloudTickResult {
  executed: boolean;
  reason?: string;
  queryUsed?: string;
  sent: number;
  failed: number;
  sentToday: number;
  todaysTarget: number;
  /** More is due by now than has gone out, so another round should follow. */
  behind: boolean;
}

/** Sends one Sunday-queued mail from the sheet. Returns 1 if it went out. */
async function sendNextSheetQueued(row: SheetLeadRow, now: Date): Promise<number> {
  const ist = getISTParts(now);
  const stamped: SheetLeadRow = {
    ...row,
    sentDateIst: `${ist.dateKey} ${ist.formattedTime}`,
    status: "QUEUED",
  };
  const claim = await claimEmailInSheet(stamped);
  if (!claim.claimed) return 0;

  try {
    const { t, h } = JSON.parse(row.draft ?? "") as { t: string; h: string };
    const [, senderName, senderEmail] = row.sender.match(/^(.*?)\s*<(.+)>$/) ?? [];
    if (!senderEmail) throw new Error("Queued row has no sender.");
    await sendEmailViaProvider({
      toEmail: row.email,
      toName: row.contactName,
      subject: row.subjectLine,
      bodyText: t,
      bodyHtml: h,
      senderName,
      senderEmail,
      replyToEmail: process.env.OUTREACH_REPLY_TO_EMAIL?.trim() || senderEmail,
    });
  } catch (err) {
    console.error("Queued send failed:", err instanceof Error ? err.message : err);
    await syncRowsToGoogleSheet([{ ...stamped, status: "FAILED" }]);
    return 0;
  }
  await syncRowsToGoogleSheet([{ ...stamped, status: "SENT" }]);
  return 1;
}

/**
 * One round of the stateless cloud pacer. Google Sheets is the ledger, so nothing local has to
 * survive between rounds. Round 0 always sends one waiting mail plus one fresh lead (on Sundays it
 * queues one lead). Later rounds only do the part that is behind the day's pace.
 */
export async function runStatelessCloudSendTick(
  now: Date = new Date(),
  round = 0
): Promise<StatelessCloudTickResult> {
  const inWindow = isWithinSendWindowIST(now);
  const todayKey = getISTParts(now).dateKey;
  const sheetState = await fetchSheetState({ forceRefresh: true, now });
  const config = loadOutreachConfig();
  const todaysTarget = getTodaysSendTarget(
    todayKey,
    config.dailyTargetMin,
    config.dailyTargetMax
  );

  const history = loadOutreachHistory();
  const dailyStats = getOrCreateDailyStats(history, todayKey);
  let sentToday = Math.max(dailyStats.leadsEmailed, sheetState.sentTodayCount);
  let freshSentToday = Math.max(dailyStats.leadsEmailed, freshSentCount(sheetState));
  const sundaySlot = isSundayQueueSlotIST(now);
  const freshDue = getSendsDueByNow(todaysTarget, now);

  let queuedSent = 0;
  let queueBehind = false;
  const stop = (reason: string, behind = false): StatelessCloudTickResult => ({
    executed: false,
    reason,
    sent: queuedSent,
    failed: 0,
    sentToday,
    todaysTarget,
    behind,
  });

  if (!inWindow && !sundaySlot) return stop("outside_12_to_5_ist_window");

  // Without the sheet there is no lock and no memory: spend no Apollo credits.
  if (getGoogleSheetMode() !== "none" && !sheetState.connected) return stop("sheet_unavailable");

  const next = sheetState.nextQueued;
  if (inWindow && next) {
    // Sunday mails go out on top of the target; anything else in the queue counts toward it.
    const onTop = next.archetypeSource.includes("[sunday-queue]");
    const fromQueue = sheetState.sentFromQueueTodayCount ?? 0;
    const waiting = sheetState.queuedCount ?? 1;
    const done = onTop ? fromQueue : freshSentToday;
    const due = onTop
      ? getSendsDueByNow(Math.min(config.dailyTargetMax, fromQueue + waiting), now)
      : freshDue;

    if ((onTop || freshSentToday < todaysTarget) && (round === 0 || done < due)) {
      queuedSent = await sendNextSheetQueued(next, now);
      // A failed or lost claim waits for the next ping instead of being hammered now.
      if (queuedSent === 0) round = MAX_ROUNDS_PER_PING;
      sentToday += queuedSent;
      if (!onTop) freshSentToday += queuedSent;
      queueBehind = queuedSent > 0 && waiting > 1 && done + queuedSent < due;
    }
  }

  const queued = sheetState.queuedCount;
  if (sundaySlot) {
    // An outdated Apps Script cannot store drafts or report the queue size: queue nothing.
    if (queued === undefined) return stop("apps_script_outdated");
    if (queued >= todaysTarget) return stop("sunday_queue_full");
  } else if (freshSentToday >= todaysTarget) {
    return stop("daily_target_reached", queueBehind);
  }

  const freshDone = sundaySlot ? queued ?? 0 : freshSentToday;
  if (round > 0 && freshDone >= freshDue) return stop("on_pace", queueBehind);

  if (!config.targetQueries || config.targetQueries.length === 0) {
    return stop("no_target_queries", queueBehind);
  }

  // Rotate by time, not by send count, so one exhausted query cannot stall the whole day.
  const tick = Math.floor(now.getTime() / 300_000) + round;
  const queryUsed = config.targetQueries[tick % config.targetQueries.length];
  const summary = await runOneStepOutreach({
    query: queryUsed,
    limit: 1,
    forceSendNow: false,
    sundayQueue: sundaySlot,
  });
  const added = (sundaySlot ? summary.queuedCount : summary.sentCount) ?? 0;

  return {
    executed: true,
    queryUsed,
    sent: queuedSent + summary.sentCount,
    failed: summary.failedCount,
    sentToday: sentToday + summary.sentCount,
    todaysTarget,
    // Each failed send has already cost an Apollo credit, so do not try another one right away.
    behind: summary.failedCount === 0 && (queueBehind || freshDone + added < freshDue),
  };
}

const MAX_ROUNDS_PER_PING = 3;
// Start no new round after this long: the function is killed at 300 s, and the next ping is due.
const ROUND_BUDGET_MS = 150_000;

/**
 * Called on every 5-minute ping. The 5-hour window has 60 pings, so one mail per ping cannot reach
 * a target above 60: extra rounds run while the day is behind pace, which also covers missed pings.
 */
export async function runPacedCloudSend(now: Date = new Date()): Promise<StatelessCloudTickResult> {
  const startedMs = performance.now();
  const total = await runStatelessCloudSendTick(now);
  let last = total;
  for (
    let round = 1;
    last.behind && round < MAX_ROUNDS_PER_PING && performance.now() - startedMs < ROUND_BUDGET_MS;
    round++
  ) {
    last = await runStatelessCloudSendTick(new Date(), round);
    total.sent += last.sent;
    total.failed += last.failed;
    total.sentToday = last.sentToday;
    total.behind = last.behind;
  }
  return total;
}
