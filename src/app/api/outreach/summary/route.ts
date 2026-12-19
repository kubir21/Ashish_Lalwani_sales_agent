import { NextRequest, NextResponse } from "next/server";
import { isAuthorized, UNAUTHORIZED_BODY } from "@/lib/outreach/auth";
import { sendDailySummaryReport } from "@/lib/outreach/dailySummary";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json(UNAUTHORIZED_BODY, { status: 401 });
  }

  let recipients: string[] | undefined;
  let force = true;
  try {
    const body = await req.json();
    if (Array.isArray(body?.recipients)) {
      recipients = body.recipients.map(String).map((s: string) => s.trim()).filter(Boolean);
    } else if (typeof body?.recipients === "string" && body.recipients.trim()) {
      recipients = body.recipients
        .split(/[,;\s]+/)
        .map((s: string) => s.trim())
        .filter((s: string) => s.includes("@"));
    }
    if (body?.force !== undefined) {
      force = Boolean(body.force);
    }
  } catch {
    // allow empty body
  }

  try {
    const result = await sendDailySummaryReport({ recipients, force });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to send daily summary.",
      },
      { status: 500 }
    );
  }
}
