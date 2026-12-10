import fs from "node:fs";
import path from "node:path";
import { sendDailySummaryReport } from "../src/lib/outreach/dailySummary";
import {
  checkAndRotateThirtyDayCycle,
  ensureDailyTargetQueued,
  processQueuedEmails,
  resolveTodaysTarget,
} from "../src/lib/outreach/pipeline";
import {
  getHumanSendDelayMs,
  getISTParts,
  isSummaryTimeIST,
  isWithinSendWindowIST,
} from "../src/lib/outreach/schedule";

function loadEnvLocal() {
  for (const filename of [".env.local", ".env"]) {
    const filePath = path.join(process.cwd(), filename);
    if (!fs.existsSync(filePath)) continue;
    const lines = fs.readFileSync(filePath, "utf-8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  loadEnvLocal();
  const once = process.argv.includes("--once");
  const initialIst = getISTParts();
  const initialTarget = resolveTodaysTarget(initialIst.dateKey);

  console.log("==============================================================");
  console.log(" ASHISH LALWANI OUTREACH AGENT — 24/7 IST SCHEDULER DAEMON");
  console.log("  - Outbound Send Window : 12:00 PM – 5:00 PM IST (Mon–Sat)");
  console.log(`  - Daily Send Target    : 50–60/day (Today: ${initialTarget})`);
  console.log("  - Pacing Jitter        : 1 email every 3.5–5.5 mins");
  console.log("  - Google Sheet Cycle   : Auto-rotates every 30 days");
  console.log("  - Daily Summary Report : 9:00 PM IST");
  console.log("==============================================================");

  let lastTopUpCheckMs = 0;

  while (true) {
    const now = new Date();
    const ist = getISTParts(now);
    let nextSleepMs = 60_000;

    try {
      // 1. Check 30-day Google Sheet rotation
      const rotation = await checkAndRotateThirtyDayCycle({ now });
      if (rotation.rotated) {
        console.log(
          `[${ist.formattedTime}] [30-DAY SHEET CLEAR] Rotated active ledger (${rotation.mode}, archived/cleared ${rotation.archivedCount} lead(s)).`
        );
      }

      // 2. Auto-top-up saved target segments at 11:45 AM IST or during window (at most every 30 mins)
      const isPreWindow = ist.weekday !== 0 && ist.hour === 11 && ist.minute >= 45;
      const inWindow = isWithinSendWindowIST(now);
      if ((isPreWindow || inWindow) && Date.now() - lastTopUpCheckMs >= 30 * 60_000) {
        lastTopUpCheckMs = Date.now();
        const topUp = await ensureDailyTargetQueued({ now });
        if (topUp.toppedUp) {
          console.log(
            `[${ist.formattedTime}] [AUTO-TOP-UP] Queued ${topUp.queuedAdded} fresh lead(s) from "${topUp.queryUsed}" toward today's ${topUp.todaysTarget} target.`
          );
        }
      }

      // 3. Paced sending: 1 email per cycle inside 12:00 PM – 5:00 PM IST with 3.5–5.5 min human jitter
      if (inWindow) {
        const res = await processQueuedEmails(1, false, now);
        if (res.transientBlocked) {
          console.warn(
            `[${ist.formattedTime}] [SMTP BLOCKED ON CURRENT NETWORK] Outbound port 587 unreachable (${res.transientError}). Kept all ${res.remainingQueued} lead(s) safely QUEUED to auto-retry.`
          );
        } else if (res.sent > 0 || res.failed > 0) {
          nextSleepMs = getHumanSendDelayMs();
          const mins = (nextSleepMs / 60_000).toFixed(1);
          console.log(
            `[${ist.formattedTime}] [PACED SEND] Sent ${res.sent} (${res.sentToday}/${res.todaysTarget} today), remaining queued: ${res.remainingQueued}. Next send in ~${mins}m.`
          );
        }
      }

      // 4. Send Daily Summary Report at/after 9:00 PM IST once per day (+ Daily_Metrics sheet row)
      if (isSummaryTimeIST(now)) {
        const summary = await sendDailySummaryReport({ force: false, now });
        if (summary.sent) {
          console.log(
            `[${ist.formattedTime}] [DAILY REPORT] Sent 9 PM summary to ${summary.recipients.join(", ")} (Companies Found: ${summary.metrics.companiesFound}, Leads Emailed: ${summary.metrics.leadsEmailed}/${summary.metrics.todaysTarget})`
          );
        }
      }
    } catch (err) {
      console.error(`[${ist.formattedTime}] [DAEMON ERROR]`, err);
    }

    if (once) break;
    await sleep(nextSleepMs);
  }
}

main().catch((err) => {
  console.error("Fatal daemon error:", err);
  process.exit(1);
});
