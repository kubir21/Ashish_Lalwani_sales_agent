import { NextRequest, NextResponse } from "next/server";
import { isAuthorized } from "@/lib/outreach/auth";
import {
  fetchSheetState,
  getGoogleSheetMode,
  getGoogleSheetPublicUrl,
  isGoogleSheetConfigured,
  syncRowsToGoogleSheet,
} from "@/lib/outreach/gsheet";
import { checkAndRotateThirtyDayCycle } from "@/lib/outreach/pipeline";
import { getISTParts, getThirtyDayCycleInfo } from "@/lib/outreach/schedule";
import {
  loadOutreachConfig,
  loadOutreachHistory,
  loadSendQueue,
} from "@/lib/outreach/storage";
import type { SheetLeadRow, SheetRotationMode } from "@/lib/outreach/types";

export const runtime = "nodejs";

const checkAccess = (req: NextRequest) => isAuthorized(req);

export async function GET(req: NextRequest) {
  if (!checkAccess(req)) {
    return NextResponse.json({ error: "Unauthorized outreach access." }, { status: 401 });
  }

  const config = loadOutreachConfig();
  const state = await fetchSheetState({ forceRefresh: true });
  const cycle = getThirtyDayCycleInfo(state.cycleStartedAt || config.cycleStartedAt);

  return NextResponse.json({
    configured: isGoogleSheetConfigured(),
    mode: getGoogleSheetMode(),
    sheetUrl: state.sheetUrl || getGoogleSheetPublicUrl(),
    state,
    cycle,
    rotationMode: config.rotationMode,
  });
}

export async function POST(req: NextRequest) {
  if (!checkAccess(req)) {
    return NextResponse.json({ error: "Unauthorized outreach access." }, { status: 401 });
  }

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) ?? {};
  } catch {
    // Allow empty body
  }

  const action = typeof body.action === "string" ? body.action : "sync_now";

  if (action === "rotate_now") {
    const mode: SheetRotationMode =
      body.mode === "hard_clear" ? "hard_clear" : "archive_and_clear";
    const result = await checkAndRotateThirtyDayCycle({ force: true, mode });
    const state = await fetchSheetState({ forceRefresh: true });
    return NextResponse.json({
      ok: true,
      action,
      result,
      state,
    });
  }

  if (action === "sync_now") {
    const history = loadOutreachHistory();
    const queue = loadSendQueue();
    const rows: SheetLeadRow[] = [];

    // Backfill sent leads from local history
    for (const [email, info] of Object.entries(history.sentEmails)) {
      const sentIst = info.sentAt ? getISTParts(new Date(info.sentAt)) : getISTParts();
      rows.push({
        sentDateIst: `${sentIst.dateKey} ${sentIst.formattedTime}`,
        status: "SENT",
        campaignQuery: "historical_sync",
        contactName: info.fullName || "Executive",
        title: "",
        company: info.companyName || "",
        location: "",
        email: email.toLowerCase(),
        emailType: "corporate",
        archetypeSource: "synced",
        subjectLine: info.subject || "",
        sender: `${process.env.OUTREACH_SENDER_NAME || "Alina"} <${
          process.env.GMAIL_USER || "alina@vibgyorrealestate.com"
        }>`,
        apolloPersonId: info.personId || "",
      });
    }

    // Backfill pending queued items
    for (const item of queue) {
      if (item.status !== "queued") continue;
      const qIst = item.queuedAt ? getISTParts(new Date(item.queuedAt)) : getISTParts();
      const loc = [item.contact.city, item.contact.country].filter(Boolean).join(", ");
      rows.push({
        sentDateIst: `${qIst.dateKey} ${qIst.formattedTime}`,
        status: "QUEUED",
        campaignQuery: item.query,
        contactName: item.contact.fullName,
        title: item.contact.title,
        company: item.contact.companyName,
        location: loc,
        email: item.recipientEmail.toLowerCase(),
        emailType: item.contact.emailType || "corporate",
        archetypeSource: `${item.draft.angle} (${item.draft.draftSource ?? "gemini"})`,
        subjectLine: item.draft.subject,
        sender: `${item.senderName} <${item.senderEmail}>`,
        apolloPersonId: item.contact.personId,
      });
    }

    const known = new Set((await fetchSheetState({ forceRefresh: true })).knownEmails);
    const missing = rows.filter((r) => !known.has(r.email));
    // Nothing missing is a success, not "no sheet connected".
    const syncRes = missing.length
      ? await syncRowsToGoogleSheet(missing)
      : { synced: isGoogleSheetConfigured(), count: 0 };
    const state = await fetchSheetState({ forceRefresh: true });
    return NextResponse.json({
      ok: true,
      action,
      syncRes,
      state,
    });
  }

  return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
}
