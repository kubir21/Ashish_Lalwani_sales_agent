import { NextRequest, NextResponse } from "next/server";
import { isAuthorized } from "@/lib/outreach/auth";
import { fetchSheetState, pushConfigToSheet } from "@/lib/outreach/gsheet";
import { ensureDailyTargetQueued, resolveTodaysTarget } from "@/lib/outreach/pipeline";
import { getISTParts, getThirtyDayCycleInfo } from "@/lib/outreach/schedule";
import { loadOutreachConfig, saveOutreachConfig } from "@/lib/outreach/storage";
import type { SheetRotationMode } from "@/lib/outreach/types";

export const runtime = "nodejs";
export const maxDuration = 300;

const checkAccess = (req: NextRequest) => isAuthorized(req);

export async function GET(req: NextRequest) {
  if (!checkAccess(req)) {
    return NextResponse.json({ error: "Unauthorized outreach access." }, { status: 401 });
  }

  const config = loadOutreachConfig();
  const todayKey = getISTParts().dateKey;
  const todaysTarget = resolveTodaysTarget(todayKey);
  const cycle = getThirtyDayCycleInfo(config.cycleStartedAt);

  return NextResponse.json({
    config,
    todaysTarget,
    cycle,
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
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  if (body.action === "top_up_now") {
    const topUp = await ensureDailyTargetQueued();
    return NextResponse.json({ ok: true, topUp });
  }

  await fetchSheetState({ forceRefresh: true });
  const current = loadOutreachConfig();
  const targetQueries = Array.isArray(body.targetQueries)
    ? body.targetQueries
        .map((q) => (typeof q === "string" ? q.trim() : ""))
        .filter(Boolean)
    : current.targetQueries;

  const dailyTargetMin =
    typeof body.dailyTargetMin === "number" ? body.dailyTargetMin : current.dailyTargetMin;
  const dailyTargetMax =
    typeof body.dailyTargetMax === "number" ? body.dailyTargetMax : current.dailyTargetMax;

  const rotationMode: SheetRotationMode =
    body.rotationMode === "hard_clear"
      ? "hard_clear"
      : body.rotationMode === "archive_and_clear"
      ? "archive_and_clear"
      : current.rotationMode;

  const saved = saveOutreachConfig({
    ...current,
    targetQueries,
    dailyTargetMin,
    dailyTargetMax,
    rotationMode,
  });

  await pushConfigToSheet(saved);

  const todaysTarget = resolveTodaysTarget(getISTParts().dateKey);
  const cycle = getThirtyDayCycleInfo(saved.cycleStartedAt);

  return NextResponse.json({
    ok: true,
    config: saved,
    todaysTarget,
    cycle,
  });
}
