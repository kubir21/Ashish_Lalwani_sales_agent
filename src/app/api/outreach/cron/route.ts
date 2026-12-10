import { NextRequest, NextResponse } from "next/server";
import { sendDailySummaryReport } from "@/lib/outreach/dailySummary";
import {
  checkAndRotateThirtyDayCycle,
  processQueuedEmails,
  runStatelessCloudSendTick,
} from "@/lib/outreach/pipeline";
import { getISTParts, isSummaryTimeIST, isWithinSendWindowIST } from "@/lib/outreach/schedule";

export const runtime = "nodejs";
export const maxDuration = 300;

function isAuthorized(req: NextRequest): boolean {
  const cronSecret = process.env.CRON_SECRET?.trim();
  const accessKey = process.env.OUTREACH_ACCESS_KEY?.trim();
  if (!cronSecret && !accessKey) return true;

  const authHeader = req.headers.get("authorization")?.trim();
  if (cronSecret && authHeader === `Bearer ${cronSecret}`) return true;

  const keyHeader = req.headers.get("x-outreach-key")?.trim();
  if (accessKey && keyHeader === accessKey) return true;

  return false;
}

export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: "Unauthorized cron request." }, { status: 401 });
  }

  const now = new Date();
  const ist = getISTParts(now);
  const inWindow = isWithinSendWindowIST(now);
  const triggerSummaryParam = req.nextUrl.searchParams.get("summary") === "1";

  // 1. Check 30-day Google Sheet clear / rotation
  const rotationResult = await checkAndRotateThirtyDayCycle({ now });

  // 2. Drain 1 locally queued item if present; otherwise run 1 stateless cloud tick (1 lead / 5 mins)
  const queueResult = await processQueuedEmails(1, false, now);
  let cloudTickResult = null;
  if (inWindow && queueResult.sent === 0 && !queueResult.transientBlocked) {
    cloudTickResult = await runStatelessCloudSendTick(now);
  }

  // 3. Send 9:00 PM IST Daily Report (triggered by Vercel 9 PM cron or ?summary=1)
  let summaryResult = null;
  const inNinePmSlot = ist.hour === 21 && ist.minute < 15;
  if (triggerSummaryParam || (isSummaryTimeIST(now) && inNinePmSlot)) {
    summaryResult = await sendDailySummaryReport({ force: false, now });
  }

  return NextResponse.json({
    ok: true,
    istTime: ist.formattedTime,
    istDate: ist.formattedDate,
    inSendWindow: inWindow,
    rotationResult,
    queueResult,
    cloudTickResult,
    summaryResult,
  });
}

export const POST = GET;
