import { NextRequest, NextResponse } from "next/server";
import { isAuthorized, UNAUTHORIZED_BODY } from "@/lib/outreach/auth";
import { sendDailySummaryReport } from "@/lib/outreach/dailySummary";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json(UNAUTHORIZED_BODY, { status: 401 });
  }

  try {
    const result = await sendDailySummaryReport();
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
