import {
  claimDailySummary,
  fetchSheetState,
  releaseDailySummary,
  getGoogleSheetPublicUrl,
} from "./gsheet";
import { sendEmailViaProvider } from "./mailer";
import { getISTParts, getTodaysSendTarget, isSummaryTimeIST } from "./schedule";
import {
  getOrCreateDailyStats,
  loadOutreachConfig,
  loadOutreachHistory,
  saveOutreachHistory,
} from "./storage";

const DEFAULT_SUMMARY_RECIPIENTS = [
  "paawanpurdhani@gmail.com",
  "rk26.ftw@gmail.com",
];

export function getSummaryRecipients(): string[] {
  const raw = process.env.SUMMARY_RECIPIENT_EMAILS?.trim();
  if (!raw) return DEFAULT_SUMMARY_RECIPIENTS;
  const parsed = raw
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter((e) => e.includes("@"));
  return parsed.length > 0 ? parsed : DEFAULT_SUMMARY_RECIPIENTS;
}

export interface DailySummaryMetrics {
  dateKey: string;
  formattedDate: string;
  todaysTarget: number;
  companiesFound: number;
  leadsFound: number;
  leadsEmailed: number;
  sheetUrl: string | null;
  sheetRotated: boolean;
  summarySentAt?: string;
}

/**
 * Computes today's (or a specified IST date's) Companies Found, Leads Emailed, and Daily Target,
 * combining `dailyStats` with any campaign records recorded on that IST date.
 */
export function getDailySummaryMetrics(now: Date = new Date()): DailySummaryMetrics {
  const ist = getISTParts(now);
  const history = loadOutreachHistory();
  const config = loadOutreachConfig();
  const entry = history.dailyStats[ist.dateKey];
  const todaysTarget = getTodaysSendTarget(
    ist.dateKey,
    config.dailyTargetMin,
    config.dailyTargetMax
  );

  const companies = new Set<string>(entry?.companiesFound ?? []);
  const leads = new Set<string>(entry?.leadsFound ?? []);
  let emailedFromCampaigns = 0;

  for (const camp of history.campaigns) {
    if (!camp.startedAt) continue;
    const campIST = getISTParts(new Date(camp.startedAt));
    if (campIST.dateKey !== ist.dateKey) continue;

    if (!camp.dryRun) {
      emailedFromCampaigns += camp.sentCount || 0;
    }

    for (const r of camp.results || []) {
      const cName = (r.contact?.companyName || "").trim().toLowerCase();
      if (cName && cName !== "unknown company") {
        companies.add(cName);
      }
      if (r.contact?.personId) {
        leads.add(r.contact.personId);
      }
    }
  }

  const leadsEmailed = Math.max(entry?.leadsEmailed ?? 0, emailedFromCampaigns);

  return {
    dateKey: ist.dateKey,
    formattedDate: ist.formattedDate,
    todaysTarget,
    companiesFound: companies.size,
    leadsFound: leads.size,
    leadsEmailed,
    sheetUrl: getGoogleSheetPublicUrl(),
    sheetRotated: Boolean(entry?.sheetRotated),
    summarySentAt: entry?.summarySentAt,
  };
}

/**
 * Builds the Daily Report subject, plain-text, and HTML card matching the Anthem Daily Report design.
 */
export function buildDailySummaryEmail(metrics: DailySummaryMetrics): {
  subject: string;
  bodyText: string;
  bodyHtml: string;
} {
  const subject = `Daily Report — ${metrics.formattedDate}`;

  const textLines = [
    `Daily Report — ${metrics.formattedDate}`,
    "",
    `Companies Found: ${metrics.companiesFound}`,
    `Leads Emailed:   ${metrics.leadsEmailed} (Daily Target: ${metrics.todaysTarget})`,
  ];
  if (metrics.sheetUrl) {
    textLines.push(`30-Day Google Sheet: ${metrics.sheetUrl}`);
  }
  textLines.push("", "Ashish Lalwani Outreach Agent · Automated Daily Report");
  const bodyText = textLines.join("\n");

  const sheetLinkHtml = metrics.sheetUrl
    ? `<p style="margin-top: 20px; text-align: center; font-size: 13px;">
        <a href="${metrics.sheetUrl}" style="color: #3498db; text-decoration: none; font-weight: bold;">
            View Live 30-Day Google Sheet Ledger &rarr;
        </a>
    </p>`
    : "";

  const bodyHtml = `<!DOCTYPE html>
<html>
<body style="font-family: Arial, sans-serif; font-size: 15px; color: #333; max-width: 480px; margin: 40px auto; padding: 0 12px;">
    <h2 style="color: #2c3e50; border-bottom: 2px solid #3498db; padding-bottom: 10px; margin-bottom: 24px;">
        Daily Report — ${metrics.formattedDate}
    </h2>

    <table style="width: 100%; border-collapse: collapse; font-size: 16px;">
        <tr style="background: #f0f4f8;">
            <td style="padding: 18px 20px; border-radius: 6px 0 0 6px;">
                <span style="color: #555;">Companies Found</span>
            </td>
            <td style="padding: 18px 20px; text-align: right; font-size: 28px; font-weight: bold; color: #3498db; border-radius: 0 6px 6px 0;">
                ${metrics.companiesFound}
            </td>
        </tr>
        <tr>
            <td colspan="2" style="height: 8px;"></td>
        </tr>
        <tr style="background: #f0f4f8;">
            <td style="padding: 18px 20px; border-radius: 6px 0 0 6px;">
                <span style="color: #555;">Leads Emailed</span>
                <div style="font-size: 12px; color: #888; margin-top: 3px;">Daily Target: ${metrics.todaysTarget}</div>
            </td>
            <td style="padding: 18px 20px; text-align: right; font-size: 28px; font-weight: bold; color: #27ae60; border-radius: 0 6px 6px 0;">
                ${metrics.leadsEmailed}
            </td>
        </tr>
    </table>

    ${sheetLinkHtml}

    <hr style="margin-top: 30px; border: none; border-top: 1px solid #ddd;" />
    <p style="font-size: 12px; color: #aaa; text-align: center;">
        Ashish Lalwani Outreach Agent · Automated Daily Report
    </p>
</body>
</html>`;

  return { subject, bodyText, bodyHtml };
}

export interface SendDailySummaryResult {
  sent: boolean;
  alreadySent?: boolean;
  tooEarly?: boolean;
  recipients: string[];
  metrics: DailySummaryMetrics;
}

/**
 * Sends today's 9:00 PM IST Daily Report email to configured recipients
 * and logs a daily row into the Google Sheet `Daily_Metrics` tab.
 */
export async function sendDailySummaryReport(options?: {
  recipients?: string[];
  now?: Date;
}): Promise<SendDailySummaryResult> {
  const now = options?.now ?? new Date();
  const recipients =
    options?.recipients && options.recipients.length > 0
      ? options.recipients
      : getSummaryRecipients();

  const localMetrics = getDailySummaryMetrics(now);
  const sheetState = await fetchSheetState({ forceRefresh: true, now });
  const effectiveLeadsEmailed = Math.max(
    localMetrics.leadsEmailed,
    sheetState.sentTodayCount
  );
  // Local disk is partial on Vercel: the sheet count wins when it is larger.
  const effectiveCompaniesFound = Math.max(
    localMetrics.companiesFound,
    sheetState.companiesTodayCount ?? effectiveLeadsEmailed
  );

  const metrics: DailySummaryMetrics = {
    ...localMetrics,
    companiesFound: effectiveCompaniesFound,
    leadsEmailed: effectiveLeadsEmailed,
    sheetUrl: localMetrics.sheetUrl || sheetState.sheetUrl,
  };

  // One report per day, only in the 9 PM IST slot. Holds for every caller: cron, dashboard, CLI.
  if (!isSummaryTimeIST(now)) {
    return { sent: false, tooEarly: true, recipients, metrics };
  }

  if (metrics.summarySentAt || sheetState.summaryLoggedToday) {
    return {
      sent: false,
      alreadySent: true,
      recipients,
      metrics,
    };
  }

  const metricRow = {
    dateIst: metrics.dateKey,
    target: metrics.todaysTarget,
    companiesFound: metrics.companiesFound,
    leadsEmailed: metrics.leadsEmailed,
    sheetCleared: (metrics.sheetRotated ? "YES" : "NO") as "YES" | "NO",
  };

  if (!(await claimDailySummary(metricRow))) {
    // Another tick/scheduler already claimed today's report: never send twice.
    return { sent: false, alreadySent: true, recipients, metrics };
  }

  const { subject, bodyText, bodyHtml } = buildDailySummaryEmail(metrics);
  const senderName = (process.env.OUTREACH_SENDER_NAME || "Alina").trim();
  const senderEmail = (
    process.env.GMAIL_USER ||
    process.env.BREVO_SENDER_EMAIL ||
    "alina@vibgyorrealestate.com"
  ).trim();

  let deliveredCount = 0;
  try {
    for (const recipient of recipients) {
      await sendEmailViaProvider({
        toEmail: recipient,
        toName: recipient.split("@")[0],
        subject,
        bodyText,
        bodyHtml,
        senderName,
        senderEmail,
      });
      deliveredCount++;
    }
  } catch (err) {
    // Nothing went out: free the claim so the next ping retries.
    // If some recipients already got it, keep the claim to avoid duplicate reports.
    if (deliveredCount === 0) {
      await releaseDailySummary(metricRow);
    }
    throw err;
  }

  const history = loadOutreachHistory();
  const entry = getOrCreateDailyStats(history, metrics.dateKey);
  entry.leadsEmailed = Math.max(entry.leadsEmailed, metrics.leadsEmailed);
  entry.summarySentAt = new Date().toISOString();
  saveOutreachHistory(history);

  return {
    sent: true,
    recipients,
    metrics: { ...metrics, summarySentAt: entry.summarySentAt },
  };
}
