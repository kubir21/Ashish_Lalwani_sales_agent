import { NextRequest, NextResponse } from "next/server";
import { isAuthorized, UNAUTHORIZED_BODY } from "@/lib/outreach/auth";
import { getDailySummaryMetrics, getSummaryRecipients } from "@/lib/outreach/dailySummary";
import {
  fetchSheetState,
  getGoogleSheetMode,
  getGoogleSheetPublicUrl,
  isGoogleSheetConfigured,
} from "@/lib/outreach/gsheet";
import { resolveTodaysTarget } from "@/lib/outreach/pipeline";
import {
  getISTParts,
  getThirtyDayCycleInfo,
  isWithinSendWindowIST,
} from "@/lib/outreach/schedule";
import {
  loadOutreachConfig,
  loadOutreachHistory,
  loadSendQueue,
} from "@/lib/outreach/storage";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json(UNAUTHORIZED_BODY, { status: 401 });
  }

  const history = loadOutreachHistory();
  const queue = loadSendQueue();
  const pendingQueued = queue.filter((q) => q.status === "queued").length;
  const ist = getISTParts();
  const sheetState = await fetchSheetState();
  const config = loadOutreachConfig();
  const localTodayStats = getDailySummaryMetrics();
  const todaysTarget = resolveTodaysTarget(ist.dateKey);
  const cycle = getThirtyDayCycleInfo(sheetState.cycleStartedAt || config.cycleStartedAt);

  const todayStats = {
    ...localTodayStats,
    todaysTarget,
    leadsEmailed: Math.max(localTodayStats.leadsEmailed, sheetState.sentTodayCount),
    sheetUrl: sheetState.sheetUrl || getGoogleSheetPublicUrl(),
  };

  return NextResponse.json({
    totalSentEmails: Math.max(
      Object.keys(history.sentEmails).length,
      sheetState.knownEmails.length
    ),
    queuedCount: Math.max(pendingQueued, sheetState.queuedCount ?? 0),
    inSendWindow: isWithinSendWindowIST(),
    istTime: ist.formattedTime,
    istDate: ist.formattedDate,
    todaysTarget,
    todayStats,
    cycle,
    config,
    gsheet: {
      configured: isGoogleSheetConfigured(),
      connected: sheetState.connected,
      mode: getGoogleSheetMode(),
      sheetUrl: sheetState.sheetUrl || getGoogleSheetPublicUrl(),
      activeRowCount: sheetState.activeRowCount,
      archivedRowCount: sheetState.archivedRowCount,
      sentTodayCount: sheetState.sentTodayCount,
      daysUntilClear: cycle.daysRemaining,
      error: sheetState.error,
    },
    summaryRecipients: getSummaryRecipients(),
    campaigns: history.campaigns,
    sentEmails: history.sentEmails,
  });
}
