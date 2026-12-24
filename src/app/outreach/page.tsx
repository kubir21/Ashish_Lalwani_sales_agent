"use client";

import Link from "next/link";
import { FormEvent, useEffect, useRef, useState } from "react";
import type {
  ApolloSearchFilters,
  CampaignLeadResult,
  CampaignRunSummary,
  OutreachStreamEvent,
  SheetRotationMode,
} from "@/lib/outreach/types";
import {
  DEFAULT_LEVEL_CODES,
  LEVEL_LABELS,
  levelLabel,
  splitLevels,
  toLevelCode,
  withLevels,
} from "@/lib/outreach/seniority";
import TagPicker from "./TagPicker";

const INDUSTRY_OPTIONS = [
  "real estate",
  "software",
  "fintech",
  "private equity",
  "healthcare",
  "pharmaceutical",
  "manufacturing",
  "automotive",
  "retail",
  "consulting",
  "logistics",
  "hospitality",
  "media",
  "education",
  "energy",
  "jewellery",
];

const PLACE_OPTIONS = [
  "Delhi",
  "Gurugram",
  "Noida",
  "Mumbai",
  "Bangalore",
  "Pune",
  "Hyderabad",
  "Chennai",
  "Kolkata",
  "Ahmedabad",
  "Jaipur",
  "Chandigarh",
  "Dubai",
  "Abu Dhabi",
  "London",
  "Singapore",
];

const KEY_STORAGE = "outreach_access_key";

function readStoredKey(): string {
  try {
    return window.localStorage.getItem(KEY_STORAGE) || "";
  } catch {
    return "";
  }
}

/** fetch() wrapper that sends the dashboard access key (x-outreach-key). */
function apiFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      "x-outreach-key": readStoredKey(),
    },
  });
}

interface TodayStats {
  companiesFound: number;
  leadsFound: number;
  leadsEmailed: number;
  todaysTarget?: number;
  sheetUrl?: string | null;
  summarySentAt?: string;
}

interface GSheetInfo {
  configured: boolean;
  connected: boolean;
  mode: "webhook" | "service_account" | "none";
  sheetUrl: string | null;
  activeRowCount: number;
  archivedRowCount: number;
  sentTodayCount: number;
  daysUntilClear: number;
  error?: string;
}

export default function OutreachConsolePage() {
  const [industries, setIndustries] = useState(["real estate"]);
  const [places, setPlaces] = useState(["Delhi", "Mumbai", "Bangalore"]);
  const [levels, setLevels] = useState(() => DEFAULT_LEVEL_CODES.map(levelLabel));
  const pickersLoaded = useRef(false);
  const levelCodes = levels.flatMap((l) => toLevelCode(l) ?? []);
  const query =
    industries.length && places.length && levelCodes.length
      ? withLevels(`${industries.join(", ")} companies in ${places.join(", ")}`, levelCodes)
      : "";
  const [limit, setLimit] = useState(80);
  const [senderName, setSenderName] = useState("Alina");
  const [testEmailOverride, setTestEmailOverride] = useState("");
  const [dryRun, setDryRun] = useState(false);
  const [forceSendNow, setForceSendNow] = useState(false);

  const [running, setRunning] = useState(false);
  const [sendingSummary, setSendingSummary] = useState(false);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [savingTargets, setSavingTargets] = useState(false);
  const [toppingUp, setToppingUp] = useState(false);
  const [showSetupGuide, setShowSetupGuide] = useState(false);
  const [showAutoPilotEditor, setShowAutoPilotEditor] = useState(false);

  // Inline key box instead of window.prompt(), which embedded browsers do not support.
  const [locked, setLocked] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [keyError, setKeyError] = useState("");

  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState("");
  const [filters, setFilters] = useState<ApolloSearchFilters | null>(null);
  const [liveResults, setLiveResults] = useState<CampaignLeadResult[]>([]);
  const [summary, setSummary] = useState<CampaignRunSummary | null>(null);
  const [selectedLead, setSelectedLead] = useState<CampaignLeadResult | null>(null);

  const [historyCampaigns, setHistoryCampaigns] = useState<CampaignRunSummary[]>([]);
  const [totalSentAllTime, setTotalSentAllTime] = useState(0);
  const [queuedCount, setQueuedCount] = useState(0);
  const [inSendWindow, setInSendWindow] = useState(false);
  const [istTime, setIstTime] = useState("");
  const [todaysTarget, setTodaysTarget] = useState(80);
  const [todayStats, setTodayStats] = useState<TodayStats | null>(null);
  const [gsheet, setGsheet] = useState<GSheetInfo | null>(null);

  const [targetQueriesText, setTargetQueriesText] = useState("real estate companies in Delhi");
  const [dailyTargetMin, setDailyTargetMin] = useState(75);
  const [dailyTargetMax, setDailyTargetMax] = useState(85);
  const [rotationMode, setRotationMode] = useState<SheetRotationMode>("archive_and_clear");

  async function loadHistory() {
    try {
      const res = await apiFetch("/api/outreach/history");
      setLocked(res.status === 401);
      if (!res.ok) return;
      setKeyError("");
      const data = await res.json();
      setHistoryCampaigns(Array.isArray(data.campaigns) ? data.campaigns : []);
      setTotalSentAllTime(Number(data.totalSentEmails || 0));
      setQueuedCount(Number(data.queuedCount || 0));
      setInSendWindow(Boolean(data.inSendWindow));
      setIstTime(String(data.istTime || ""));
      if (typeof data.todaysTarget === "number") setTodaysTarget(data.todaysTarget);
      if (data.todayStats) setTodayStats(data.todayStats);
      if (data.gsheet) setGsheet(data.gsheet);
      if (data.config) {
        if (Array.isArray(data.config.targetQueries) && data.config.targetQueries.length > 0) {
          setTargetQueriesText(data.config.targetQueries.join("\n"));
          // Show the saved daily targets in the pickers once, without clobbering later edits.
          const saved = (data.config.targetQueries as string[]).map(splitLevels);
          const savedCodes = [...new Set(saved.flatMap((s) => s.codes))];
          if (!pickersLoaded.current && savedCodes.length) {
            setLevels(savedCodes.map(levelLabel));
          }
          const parsed = saved.map((s) => s.text.match(/^(.+?) companies in (.+)$/i));
          if (!pickersLoaded.current && parsed.every(Boolean)) {
            const unique = (group: number) => [
              ...new Set(parsed.flatMap((m) => m![group].split(",").map((v) => v.trim()))),
            ];
            setIndustries(unique(1));
            setPlaces(unique(2));
          }
          pickersLoaded.current = true;
        }
        if (typeof data.config.dailyTargetMin === "number") {
          setDailyTargetMin(data.config.dailyTargetMin);
        }
        if (typeof data.config.dailyTargetMax === "number") {
          setDailyTargetMax(data.config.dailyTargetMax);
        }
        if (data.config.rotationMode) {
          setRotationMode(data.config.rotationMode);
        }
      }
    } catch {
      // ignore initial history load error
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadHistory();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function handleUnlock(e: FormEvent) {
    e.preventDefault();
    const key = keyInput.trim();
    if (!key) return;
    try {
      window.localStorage.setItem(KEY_STORAGE, key);
    } catch {
      setKeyError("This browser blocks storage, so the key cannot be saved.");
      return;
    }
    const res = await apiFetch("/api/outreach/history").catch(() => null);
    if (res?.status === 401) {
      setKeyError("Wrong key.");
      return;
    }
    setKeyInput("");
    setError("");
    await loadHistory();
  }

  async function handleSendSummaryNow() {
    if (sendingSummary) return;
    setSendingSummary(true);
    setError("");
    setStatusMessage("Sending Daily Summary Report...");
    try {
      const res = await apiFetch("/api/outreach/summary", {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to send summary.");
      setStatusMessage(
        !data.sent
          ? data.tooEarly
            ? "Daily Report goes out once, at 9:00 PM IST. Nothing sent."
            : "Today's Daily Report already went out. Nothing sent."
          : `Daily Report sent to ${(data.recipients || []).join(", ")} (Companies Found: ${data.metrics?.companiesFound ?? 0}, Leads Emailed: ${data.metrics?.leadsEmailed ?? 0}).`
      );
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send daily summary.");
    } finally {
      setSendingSummary(false);
    }
  }

  async function handleSyncSheetNow() {
    if (sheetBusy) return;
    setSheetBusy(true);
    setError("");
    setStatusMessage("Syncing leads & queue with Google Sheet...");
    try {
      const res = await apiFetch("/api/outreach/gsheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_now" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Google Sheet sync failed.");
      if (data.syncRes?.error) throw new Error(data.syncRes.error);
      setStatusMessage(
        data.syncRes?.synced
          ? `Google Sheet synced (${data.syncRes.count} row(s) upserted).`
          : "Local ledger up to date (connect GSHEET_WEBHOOK_URL to push to Google Sheets)."
      );
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google Sheet sync failed.");
    } finally {
      setSheetBusy(false);
    }
  }

  async function handleRotateThirtyDaySheet() {
    if (sheetBusy) return;
    const confirmMsg =
      rotationMode === "archive_and_clear"
        ? "Clear the Active_Outreach tab for a fresh 30-day cycle while moving past emails to Suppression_Archive (so nobody is double-emailed)?"
        : "Hard-clear Active_Outreach AND past email suppression so prior contacts can be emailed again?";
    if (!window.confirm(confirmMsg)) return;

    setSheetBusy(true);
    setError("");
    setStatusMessage("Rotating 30-day Google Sheet ledger...");
    try {
      const res = await apiFetch("/api/outreach/gsheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rotate_now", mode: rotationMode }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "30-day rotation failed.");
      setStatusMessage(
        `30-day sheet reset complete (${data.result?.archivedCount ?? 0} lead(s) archived/cleared). Fresh 30-day cycle started.`
      );
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to rotate 30-day sheet.");
    } finally {
      setSheetBusy(false);
    }
  }

  async function handleSaveTargets(e: FormEvent) {
    e.preventDefault();
    if (savingTargets) return;
    setSavingTargets(true);
    setError("");
    try {
      const queries = targetQueriesText
        .split(/\r?\n|,/)
        .map((q) => q.trim())
        .filter(Boolean);
      const res = await apiFetch("/api/outreach/targets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetQueries: queries,
          dailyTargetMin,
          dailyTargetMax,
          rotationMode,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to save target settings.");
      setStatusMessage(
        `Saved ${queries.length} auto-pilot target segment(s) · Daily target band: ${data.config.dailyTargetMin}–${data.config.dailyTargetMax}/day.`
      );
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save target settings.");
    } finally {
      setSavingTargets(false);
    }
  }

  async function handleSaveDailyTargets() {
    if (savingTargets || !query) return;
    // One target per industry and place pair: the 5-minute pings rotate through them.
    const targetQueries = industries.flatMap((i) =>
      places.map((p) => withLevels(`${i} companies in ${p}`, levelCodes))
    );
    if (!window.confirm(`Use these for daily auto-send?\n\n${targetQueries.join("\n")}`)) return;
    setSavingTargets(true);
    setError("");
    try {
      const res = await apiFetch("/api/outreach/targets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetQueries }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Failed to save daily targets.");
      setStatusMessage(`Daily auto-send now uses ${targetQueries.length} target(s).`);
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save daily targets.");
    } finally {
      setSavingTargets(false);
    }
  }

  async function handleTopUpNow() {
    if (toppingUp) return;
    setToppingUp(true);
    setError("");
    setStatusMessage("Auto-topping up today's lead queue from saved target segments...");
    try {
      const res = await apiFetch("/api/outreach/targets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "top_up_now" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Auto-top-up failed.");
      const topUp = data.topUp;
      if (topUp?.toppedUp) {
        setStatusMessage(
          `Queued ${topUp.queuedAdded} fresh lead(s) from "${topUp.queryUsed}" (Queue: ${topUp.pendingQueued}, Today Target: ${topUp.todaysTarget}).`
        );
      } else {
        setStatusMessage(
          topUp?.reason === "target_already_covered"
            ? `Today's target (${topUp.todaysTarget}) is already covered by sent + queued leads.`
            : `No top-up needed (${topUp?.reason || "check target segments"}).`
        );
      }
      loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Auto-top-up failed.");
    } finally {
      setToppingUp(false);
    }
  }

  async function handleRun(e: FormEvent) {
    e.preventDefault();
    if (!query.trim() || running) return;

    setRunning(true);
    setError("");
    setFilters(null);
    setLiveResults([]);
    setSummary(null);
    setSelectedLead(null);
    setStatusMessage("Initializing outreach agent...");

    try {
      const res = await apiFetch("/api/outreach/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query: query.trim(),
          limit,
          senderName: senderName.trim() || "Alina",
          testEmailOverride: testEmailOverride.trim() || undefined,
          dryRun,
          forceSendNow,
          revealPersonalEmails: true,
        }),
      });

      if (!res.ok || !res.body) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || `Request failed (${res.status})`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.trim()) continue;
          const ev = JSON.parse(line) as OutreachStreamEvent;

          if (ev.type === "status") {
            setStatusMessage(ev.message);
          } else if (ev.type === "filters") {
            setFilters(ev.filters);
          } else if (ev.type === "lead_result") {
            setLiveResults((prev) => [...prev, ev.result]);
            setSelectedLead((curr) => curr ?? ev.result);
          } else if (ev.type === "complete") {
            setSummary(ev.summary);
            const qCount = ev.summary.queuedCount ?? 0;
            setStatusMessage(
              ev.summary.dryRun
                ? `Dry run complete: ${ev.summary.results.length} emails drafted.`
                : qCount > 0
                ? `Campaign complete: ${qCount} email(s) queued for 12:00–5:00 PM IST (${ev.summary.sentCount} sent now).`
                : `Campaign complete: ${ev.summary.sentCount} email(s) sent.`
            );
            loadHistory();
          } else if (ev.type === "error") {
            setError(ev.message);
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Outreach failed.");
    } finally {
      setRunning(false);
    }
  }

  const displayedResults =
    liveResults.length > 0 ? liveResults : historyCampaigns[0]?.results ?? [];

  const sentToday = todayStats?.leadsEmailed ?? 0;
  const progressPct = Math.min(100, Math.round((sentToday / Math.max(1, todaysTarget)) * 100));
  const daysUntilClear = gsheet?.daysUntilClear ?? 30;

  return (
    <div className="outreach-shell">
      <header className="outreach-topbar">
        <div className="wrap outreach-topbar__inner">
          <Link href="/outreach" className="nav__logo">
            A<em>L</em>
          </Link>
          <div className="outreach-topbar__meta">
            <span className="outreach-pill">
              {inSendWindow
                ? `Window Open (12–5 PM IST${istTime ? ` · ${istTime}` : ""})`
                : `Queued Mode (12–5 PM IST${istTime ? ` · ${istTime}` : ""})`}
            </span>
            <span className="outreach-stat">
              Today: <b>{sentToday}/{todaysTarget}</b> · Queued: <b>{queuedCount}</b> · 30-Day Reset: <b>{daysUntilClear}d</b>
            </span>
            <button
              type="button"
              className="btn btn--sm btn--ghost"
              onClick={handleSendSummaryNow}
              disabled={sendingSummary}
            >
              <span>{sendingSummary ? "Sending Report…" : "Send 9 PM Report Now"}</span>
            </button>
            <a
              href="https://ashishlalwani.com"
              target="_blank"
              rel="noreferrer"
              className="btn btn--sm btn--ghost"
            >
              <span>Website ↗</span>
            </a>
          </div>
        </div>
      </header>

      <main className="wrap outreach-main">
        <div className="outreach-header">
          <p className="eyebrow">Outbound Advisory Agent · 30-Day Google Sheet Ledger</p>
          <h1 className="outreach-title">
            Extract, draft &amp; <em>send.</em>
          </h1>
          <p className="lead outreach-lead">
            Every lead is tracked in your <b>Google Sheet</b> (automatically cleared every <b>30 days</b> with zero duplicate sends), paced across <b>12:00 PM – 5:00 PM IST</b> at <b>{dailyTargetMin}–{dailyTargetMax} emails/day</b>, with a <b>9:00 PM IST Daily Report</b>.
          </p>
        </div>

        {locked && (
          <form className="outreach-form" onSubmit={handleUnlock}>
            <label className="outreach-field outreach-field--wide">
              <span>Dashboard access key (numbers below stay 0 until entered)</span>
              <input
                type="password"
                autoComplete="current-password"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
              />
            </label>
            <div className="outreach-form__actions" style={{ marginTop: "12px" }}>
              <button type="submit" className="btn btn--gold" disabled={!keyInput.trim()}>
                <span>Unlock</span>
              </button>
              {keyError && <span className="outreach-error">{keyError}</span>}
            </div>
          </form>
        )}

        {/* Daily Target & Google Sheet 30-Day Ledger Card */}
        <section className="outreach-ledger-card">
          <div className="outreach-ledger-card__top">
            <div className="outreach-target-block">
              <div className="outreach-target-block__head">
                <span className="outreach-filters-label">
                  Today&apos;s Daily Target ({dailyTargetMin}–{dailyTargetMax}/day)
                </span>
                <strong className="outreach-target-count">
                  {sentToday} <span>/ {todaysTarget} sent</span>
                </strong>
              </div>
              <div className="outreach-progress">
                <div
                  className="outreach-progress__fill"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div className="outreach-target-meta">
                <span>Queued for 12–5 PM IST: <b>{queuedCount}</b></span>
                <span>Pacing: <b>~1 email / {(300 / Math.max(1, todaysTarget)).toFixed(1)} mins</b></span>
                <span>All-Time Tracked: <b>{totalSentAllTime}</b></span>
              </div>
            </div>

            <div className="outreach-sheet-block">
              <div className="outreach-sheet-block__status">
                <span
                  className={`outreach-sheet-badge ${
                    gsheet?.connected ? "is-connected" : "is-local"
                  }`}
                >
                  {gsheet?.connected
                    ? `Google Sheet Connected (${gsheet.activeRowCount} active · ${gsheet.archivedRowCount} archived)`
                    : "Google Sheet Not Linked Yet (Local Ledger Active)"}
                </span>
                <span className="outreach-cycle-pill">
                  Auto-Clear in <b>{daysUntilClear}</b> day{daysUntilClear === 1 ? "" : "s"}
                </span>
              </div>

              <div className="outreach-sheet-actions">
                {gsheet?.sheetUrl && (
                  <a
                    href={gsheet.sheetUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="btn btn--sm btn--gold"
                  >
                    <span>Open Google Sheet ↗</span>
                  </a>
                )}
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={handleSyncSheetNow}
                  disabled={sheetBusy}
                >
                  <span>{sheetBusy ? "Working…" : "Sync Sheet"}</span>
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={handleRotateThirtyDaySheet}
                  disabled={sheetBusy}
                >
                  <span>Clear 30-Day Sheet</span>
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={() => setShowAutoPilotEditor((v) => !v)}
                >
                  <span>{showAutoPilotEditor ? "Hide Auto-Pilot" : "Auto-Pilot Targets"}</span>
                </button>
                {!gsheet?.connected && (
                  <button
                    type="button"
                    className="btn btn--sm btn--ghost"
                    onClick={() => setShowSetupGuide((v) => !v)}
                  >
                    <span>{showSetupGuide ? "Hide Setup" : "Connect Google Sheet (60s)"}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {showSetupGuide && (
            <div className="outreach-subpanel">
              <h4>Connect Your Google Sheet in 60 Seconds</h4>
              <ol className="outreach-setup-steps">
                <li>
                  Create a blank Google Sheet and click <b>Extensions &rarr; Apps Script</b>.
                </li>
                <li>
                  Paste the entire contents of <code>scripts/google-apps-script.js</code> and click{" "}
                  <b>Deploy &rarr; New deployment &rarr; Web app</b> (<i>Execute as: Me</i>,{" "}
                  <i>Who has access: Anyone</i>).
                </li>
                <li>
                  Add <code>GSHEET_WEBHOOK_URL=&lt;your-web-app-url&gt;</code> and{" "}
                  <code>GSHEET_PUBLIC_URL=&lt;your-sheet-url&gt;</code> to <code>.env.local</code>, then click{" "}
                  <b>Sync Sheet</b>.
                </li>
              </ol>
            </div>
          )}

          {showAutoPilotEditor && (
            <form className="outreach-subpanel" onSubmit={handleSaveTargets}>
              <div className="outreach-autopilot-grid">
                <label className="outreach-field outreach-field--wide">
                  <span>Saved Auto-Pilot Target Segments (1 per line — auto-tops up daily queue)</span>
                  <textarea
                    rows={3}
                    value={targetQueriesText}
                    onChange={(e) => setTargetQueriesText(e.target.value)}
                    placeholder={"real estate companies in Delhi\nreal estate companies in Mumbai\nreal estate companies in Bangalore"}
                  />
                </label>

                <label className="outreach-field">
                  <span>Daily Min / Max Target</span>
                  <div className="outreach-minmax">
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={dailyTargetMin}
                      onChange={(e) => setDailyTargetMin(Number(e.target.value))}
                    />
                    <span>to</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={dailyTargetMax}
                      onChange={(e) => setDailyTargetMax(Number(e.target.value))}
                    />
                  </div>
                </label>

                <label className="outreach-field">
                  <span>30-Day Sheet Clear Mode</span>
                  <select
                    value={rotationMode}
                    onChange={(e) => setRotationMode(e.target.value as SheetRotationMode)}
                  >
                    <option value="archive_and_clear">
                      Clear Active Tab + Keep Archive (Never Double-Email)
                    </option>
                    <option value="hard_clear">
                      Hard Wipe Every 30 Days (Re-eligible After 30d)
                    </option>
                  </select>
                </label>
              </div>

              <div className="outreach-form__actions" style={{ marginTop: "12px" }}>
                <button type="submit" className="btn btn--sm btn--gold" disabled={savingTargets}>
                  <span>{savingTargets ? "Saving…" : "Save Auto-Pilot Settings"}</span>
                </button>
                <button
                  type="button"
                  className="btn btn--sm btn--ghost"
                  onClick={handleTopUpNow}
                  disabled={toppingUp}
                >
                  <span>{toppingUp ? "Topping Up…" : "Top Up Today's Queue Now"}</span>
                </button>
              </div>
            </form>
          )}
        </section>

        <form className="outreach-form" onSubmit={handleRun}>
          <div className="outreach-form__grid">
            <TagPicker
              label="Industry"
              options={INDUSTRY_OPTIONS}
              values={industries}
              onChange={setIndustries}
            />

            <TagPicker
              label="Place"
              options={PLACE_OPTIONS}
              values={places}
              onChange={setPlaces}
            />

            <TagPicker
              label="Employee Level"
              options={LEVEL_LABELS}
              values={levels}
              onChange={setLevels}
              resolve={(raw) => {
                const code = toLevelCode(raw);
                return code ? levelLabel(code) : null;
              }}
            />

            <label className="outreach-field">
              <span>From Name</span>
              <input
                type="text"
                placeholder="Alina"
                value={senderName}
                onChange={(e) => setSenderName(e.target.value)}
              />
            </label>

            <label className="outreach-field">
              <span>Max Contacts</span>
              <select value={limit} onChange={(e) => setLimit(Number(e.target.value))}>
                <option value={3}>3 contacts (Quick test)</option>
                <option value={10}>10 contacts</option>
                <option value={25}>25 contacts</option>
                <option value={80}>80 contacts (Full 1-Day Target)</option>
                <option value={150}>150 contacts (2-Day Queue)</option>
              </select>
            </label>

            <label className="outreach-field outreach-field--wide">
              <span>Test Email Override (Optional — redirects all sends immediately to your inbox)</span>
              <input
                type="email"
                placeholder="Leave blank to send/queue directly to extracted Apollo prospects"
                value={testEmailOverride}
                onChange={(e) => setTestEmailOverride(e.target.value)}
              />
            </label>

            <label className="outreach-checkbox">
              <input
                type="checkbox"
                checked={dryRun}
                onChange={(e) => setDryRun(e.target.checked)}
              />
              <span>Dry run only (extract &amp; draft without sending or queuing)</span>
            </label>

            <label className="outreach-checkbox">
              <input
                type="checkbox"
                checked={forceSendNow}
                onChange={(e) => setForceSendNow(e.target.checked)}
              />
              <span>Bypass 12–5 PM IST window (send immediately now)</span>
            </label>
          </div>

          <div className="outreach-form__actions">
            <button type="submit" className="btn btn--gold" disabled={running || !query}>
              <span>
                {running
                  ? "Running Agent…"
                  : dryRun
                  ? "Extract & Draft Preview →"
                  : inSendWindow || forceSendNow || testEmailOverride.trim()
                  ? "Extract & Send Emails Now →"
                  : "Extract & Queue for 12–5 PM IST →"}
              </span>
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={handleSaveDailyTargets}
              disabled={savingTargets || !query}
            >
              <span>{savingTargets ? "Saving…" : "Save as Daily Targets"}</span>
            </button>
            {statusMessage && <span className="outreach-status">{statusMessage}</span>}
          </div>

          {error && <p className="outreach-error">{error}</p>}
        </form>

        {filters && (
          <div className="outreach-filters-card">
            <span className="outreach-filters-label">Parsed Apollo Filters:</span>
            <div className="outreach-tags">
              {filters.q_organization_keyword_tags.map((t) => (
                <span key={`tag-${t}`} className="outreach-tag">Industry: {t}</span>
              ))}
              {filters.person_locations.map((loc) => (
                <span key={`loc-${loc}`} className="outreach-tag">Location: {loc}</span>
              ))}
              {filters.person_seniorities.map((s) => (
                <span key={`sen-${s}`} className="outreach-tag">Seniority: {s}</span>
              ))}
            </div>
          </div>
        )}

        {summary && (
          <div className="outreach-summary-bar">
            <div><span>Discovered</span><b>{summary.discoveredCount}</b></div>
            <div><span>Unlocked</span><b>{summary.unlockedCount}</b></div>
            <div><span>Sent Now</span><b>{summary.sentCount}</b></div>
            <div><span>Queued (12–5 PM)</span><b>{summary.queuedCount ?? 0}</b></div>
            <div><span>Skipped Dupes</span><b>{summary.skippedDuplicateCount}</b></div>
          </div>
        )}

        {displayedResults.length > 0 && (
          <div className="outreach-workspace">
            <div className="outreach-results-list">
              <h3>
                {liveResults.length > 0 ? "Current Run Prospects" : "Last Campaign Prospects"} ({displayedResults.length})
              </h3>
              {displayedResults.map((item, idx) => {
                const isSelected = selectedLead?.contact.personId === item.contact.personId;
                return (
                  <button
                    key={`${item.contact.personId}-${idx}`}
                    type="button"
                    className={`outreach-lead-row ${isSelected ? "is-selected" : ""}`}
                    onClick={() => setSelectedLead(item)}
                  >
                    <div className="outreach-lead-row__top">
                      <strong>{item.contact.fullName}</strong>
                      <span className={`outreach-badge outreach-badge--${item.status}`}>
                        {item.status.replace("_", " ")}
                      </span>
                    </div>
                    <p className="outreach-lead-row__sub">
                      {item.contact.title} · {item.contact.companyName}
                    </p>
                    <p className="outreach-lead-row__email">
                      {item.recipientEmail || item.contact.email || "No email unlocked"}
                      {item.contact.emailType ? ` (${item.contact.emailType})` : ""}
                    </p>
                  </button>
                );
              })}
            </div>

            <div className="outreach-preview-pane">
              {selectedLead ? (
                <>
                  <div className="outreach-preview-pane__head">
                    <div>
                      <h4>{selectedLead.contact.fullName}</h4>
                      <p>
                        {selectedLead.contact.title} at <b>{selectedLead.contact.companyName}</b>
                        {selectedLead.contact.city ? ` · ${selectedLead.contact.city}` : ""}
                      </p>
                      <p className="outreach-preview-pane__meta">
                        Email: <code>{selectedLead.recipientEmail || selectedLead.contact.email || "—"}</code>
                        {selectedLead.contact.emailType && (
                          <span className="outreach-tag" style={{ marginLeft: "8px" }}>
                            {selectedLead.contact.emailType}
                          </span>
                        )}
                        {selectedLead.draft?.angle && (
                          <span className="outreach-tag" style={{ marginLeft: "8px" }}>
                            {selectedLead.draft.angle.replace("_", " ")}
                          </span>
                        )}
                        {selectedLead.draft?.draftSource && (
                          <span className="outreach-tag" style={{ marginLeft: "8px" }}>
                            {selectedLead.draft.draftSource === "gemini"
                              ? "Gemini AI"
                              : "Verified Backup"}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  {selectedLead.error && (
                    <p className="outreach-error" style={{ marginBottom: "14px" }}>
                      {selectedLead.error}
                    </p>
                  )}

                  {selectedLead.draft ? (
                    <div className="outreach-email-card">
                      <div className="outreach-email-card__subject">
                        <span>Subject:</span> {selectedLead.draft.subject}
                      </div>
                      <pre className="outreach-email-card__body">{selectedLead.draft.bodyText}</pre>
                    </div>
                  ) : (
                    <p className="outreach-empty">No email drafted for this contact.</p>
                  )}
                </>
              ) : (
                <p className="outreach-empty">Select a prospect on the left to inspect the drafted email.</p>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
