import { dataDir } from "./isolate";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { classifyCompanySize, emailMatchesName, selectBestEmail } from "../src/lib/outreach/apollo";
import { isAuthorized } from "../src/lib/outreach/auth";
import {
  buildEmailHtml,
  buildRelevantBackupEmail,
  OPT_OUT_LINE,
  classifyProspect,
  cleanFirstName,
  validateDraftQuality,
} from "../src/lib/outreach/backupTemplates";
import { buildDailySummaryEmail, sendDailySummaryReport } from "../src/lib/outreach/dailySummary";
import { draftIntroEmailWithGemini } from "../src/lib/outreach/drafter";
import {
  buildSheetLeadRow,
  fetchSheetState,
  invalidateSheetCache,
  rotateGoogleSheetThirtyDays,
  syncDailyMetricsToGoogleSheet,
  syncRowsToGoogleSheet,
} from "../src/lib/outreach/gsheet";
import { processQueuedEmails } from "../src/lib/outreach/pipeline";
import { fallbackParseQuery } from "../src/lib/outreach/queryParser";
import { splitLevels, toLevelCode, withLevels } from "../src/lib/outreach/seniority";
import {
  getHumanSendDelayMs,
  getISTParts,
  getThirtyDayCycleInfo,
  getTodaysSendTarget,
  isSummaryTimeIST,
  isSundayQueueSlotIST,
  isWithinSendWindowIST,
  isWithinSlidingWindowDays,
  parseISTDateString,
} from "../src/lib/outreach/schedule";
import {
  isAlreadySentEmail,
  isJunkOrInvalidEmail,
  loadOutreachHistory,
  pruneExpiredSentEmails,
  saveOutreachHistory,
  type OutreachHistoryStore,
} from "../src/lib/outreach/storage";
import type { OutreachContact, SheetLeadRow } from "../src/lib/outreach/types";

function makeContact(overrides: Partial<OutreachContact>): OutreachContact {
  return {
    personId: "p1",
    firstName: "Ankit",
    lastName: "Sharma",
    fullName: "Ankit Sharma",
    title: "Director",
    seniority: "director",
    email: "ankit@example.com",
    emailType: "corporate",
    emailStatus: "verified",
    linkedinUrl: null,
    city: "New Delhi",
    country: "India",
    companyName: "TechCorp India Pvt. Ltd.",
    companyDomain: "techcorp.in",
    industry: "information technology & services",
    companyDescription: null,
    ...overrides,
  };
}

const founderContact = makeContact({
  firstName: "Amit",
  fullName: "Amit Verma",
  title: "Co-Founder & CEO",
  seniority: "founder",
  companyName: "Zomato India Pvt. Ltd.",
  city: "Gurugram",
  country: "India",
});
const founderMail = buildRelevantBackupEmail(founderContact, "Alina");

test("expanded query parser fallback", async () => {
  const parsedDelhi = fallbackParseQuery("tech industries in Delhi");
  assert.ok(parsedDelhi.q_organization_keyword_tags.includes("information technology"));
  assert.ok(parsedDelhi.person_locations.includes("Delhi, India"));
  assert.ok(parsedDelhi.person_seniorities.includes("founder"));

  const parsedPune = fallbackParseQuery("manufacturing founders in Pune");
  assert.ok(parsedPune.q_organization_keyword_tags.includes("manufacturing"));
  assert.ok(parsedPune.person_locations.includes("Pune, India"));
  assert.ok(parsedPune.person_titles.includes("Founder"));

  const parsedHyd = fallbackParseQuery("pharma CFOs in Hyderabad");
  assert.ok(parsedHyd.q_organization_keyword_tags.includes("pharmaceuticals"));
  assert.ok(parsedHyd.person_locations.includes("Hyderabad, India"));
  assert.ok(parsedHyd.person_titles.includes("CFO"));
});

test("junk email rejection", async () => {
  assert.equal(isJunkOrInvalidEmail("info@company.com"), true);
  assert.equal(isJunkOrInvalidEmail("careers@company.in"), true);
  assert.equal(isJunkOrInvalidEmail("ankit.sharma@techcorp.in"), false);
});

test("corporate-first -> personal-email fallback", async () => {
  assert.deepEqual(selectBestEmail("ankit@techcorp.in", ["ankit.personal@gmail.com"]), {
    email: "ankit@techcorp.in",
    emailType: "corporate",
  });
  assert.deepEqual(selectBestEmail(null, ["amit.founder@gmail.com"]), {
    email: "amit.founder@gmail.com",
    emailType: "personal",
  });
  assert.deepEqual(selectBestEmail("info@techcorp.in", ["founder@gmail.com"]), {
    email: "founder@gmail.com",
    emailType: "personal",
  });
  assert.deepEqual(selectBestEmail(null, []), { email: null, emailType: null });
});

test("HTML email rendering & Alina signature", async () => {
  const html = buildEmailHtml(
    "Hi Ankit,\n\nI'm Alina, from Ashish Lalwani's team.\n\nSee ashishlalwani.com for briefs.",
    "Alina"
  );
  assert.ok(html.includes("Alina"));
  assert.ok(html.includes("Office of Ashish Lalwani"));
  assert.ok(html.includes('href="https://ashishlalwani.com/"'));
});

test("deterministic classification & backup email relevance across all 4 archetypes + 3 geo segments", async () => {
  const hniContact = makeContact({
    firstName: "Syed",
    fullName: "Syed Ali",
    title: "Chairman & Managing Partner",
    companyName: "Al Noor Holdings LLC",
    city: "Mumbai",
    country: "India",
  });
  assert.equal(classifyProspect(hniContact).archetype, "discreet_hni");
  const hniMail = buildRelevantBackupEmail(hniContact, "Alina");
  assert.equal(hniMail.angle, "discreet_hni");
  assert.equal(hniMail.draftSource, "backup_template");
  assert.ok(hniMail.subject.includes("Al Noor Holdings"));
  assert.ok(hniMail.bodyText.includes("Emaar, Nakheel, Sobha"));

  const founderClass = classifyProspect(founderContact);
  assert.equal(founderClass.archetype, "founder_ceo");
  assert.equal(founderClass.geoSegment, "india_nri");
  assert.equal(founderClass.cleanCompanyName, "Zomato");
  assert.ok(founderMail.subject.includes("Zomato"));
  assert.ok(
    founderMail.bodyText.includes("NRIs, in Gurugram") || founderMail.bodyText.includes("NRIs")
  );

  const cfoContact = makeContact({
    firstName: "Priya",
    fullName: "Priya Nair",
    title: "Chief Financial Officer",
    city: "Mumbai",
    country: "India",
  });
  const cfoMail = buildRelevantBackupEmail(cfoContact, "Alina");
  assert.equal(cfoMail.angle, "finance_investment");
  assert.ok(cfoMail.bodyText.includes("net yields after service charges"));

  const uaeContact = makeContact({
    firstName: "Tariq",
    fullName: "Tariq Al Mansoori",
    title: "VP Engineering",
    city: "Dubai",
    country: "United Arab Emirates",
  });
  const uaeClass = classifyProspect(uaeContact);
  assert.equal(uaeClass.archetype, "corporate_leader");
  assert.equal(uaeClass.geoSegment, "uae_local");
  const uaeMail = buildRelevantBackupEmail(uaeContact, "Alina");
  assert.ok(!uaeMail.bodyText.includes("NRI"));
  assert.ok(uaeMail.bodyText.includes("Dubai-based executives"));
});

test("Apollo name normalization & quality validator (exact person addressing, zero Ranbir/placeholders)", async () => {
  assert.equal(cleanFirstName("Dr.", "Dr. Vikram Mehta"), "Vikram");
  assert.equal(cleanFirstName("K.", "K. Siddharth"), "Siddharth");
  assert.equal(cleanFirstName("SANDEEP", "SANDEEP GAUR"), "Sandeep");
  assert.equal(cleanFirstName("tarandeep", "tarandeep singh"), "Tarandeep");
  assert.equal(cleanFirstName("Executive", "Executive"), "there");
  assert.equal(cleanFirstName("There", ""), "there");

  assert.equal(
    validateDraftQuality(
      {
        subject: "Quick intro",
        bodyText:
          "Hi [Name],\n\nThis is a test body with enough words to pass length checks if not for the placeholder inside the greeting line right here and now.",
      },
      founderContact
    ),
    false
  );
  assert.equal(
    validateDraftQuality(
      {
        subject: founderMail.subject,
        bodyText: founderMail.bodyText.replace(/Alina/g, "Ranbir"),
      },
      founderContact
    ),
    false,
    "Validator must reject any legacy Ranbir sender text"
  );
  assert.equal(
    validateDraftQuality(
      { subject: founderMail.subject, bodyText: founderMail.bodyText },
      founderContact
    ),
    true
  );
});

test("offline drafter falls back cleanly when GEMINI_API_KEY is absent", async () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevGoogle = process.env.GOOGLE_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  const offlineMail = await draftIntroEmailWithGemini(founderContact, "Alina");
  assert.equal(offlineMail.draftSource, "backup_template");
  assert.equal(offlineMail.angle, "founder_ceo");
  if (prevGemini) process.env.GEMINI_API_KEY = prevGemini;
  if (prevGoogle) process.env.GOOGLE_API_KEY = prevGoogle;
});

test("IST 12:00 PM – 5:00 PM send window & 9:00 PM summary boundaries", async () => {
  // Sunday 13 Dec 2026, 13:00 IST queues; Monday, Sunday 17:00 and Sunday 11:59 do not.
  assert.equal(isSundayQueueSlotIST(new Date("2026-12-13T07:30:00Z")), true);
  assert.equal(isSundayQueueSlotIST(new Date("2026-12-14T07:30:00Z")), false);
  assert.equal(isSundayQueueSlotIST(new Date("2026-12-13T11:30:00Z")), false);
  assert.equal(isSundayQueueSlotIST(new Date("2026-12-13T06:29:00Z")), false);
  assert.equal(isWithinSendWindowIST(new Date("2026-12-09T06:29:00Z"), true), false);
  assert.equal(isWithinSendWindowIST(new Date("2026-12-09T06:30:00Z"), true), true);
  assert.equal(isWithinSendWindowIST(new Date("2026-12-09T11:29:00Z"), true), true);
  assert.equal(isWithinSendWindowIST(new Date("2026-12-09T11:30:00Z"), true), false);
  assert.equal(isWithinSendWindowIST(new Date("2026-12-13T08:30:00Z"), true), false);
  assert.equal(isWithinSendWindowIST(new Date("2026-12-13T08:30:00Z"), false), true);
  assert.equal(isSummaryTimeIST(new Date("2026-12-09T15:29:00Z")), false);
  assert.equal(isSummaryTimeIST(new Date("2026-12-09T15:30:00Z")), true);
  // 9:15 PM, 1:30 AM and 3:00 AM IST must never send
  for (const odd of ["2026-12-09T15:45:00Z", "2026-12-09T20:00:00Z", "2026-12-09T21:30:00Z"]) {
    assert.equal(isSummaryTimeIST(new Date(odd)), false, odd);
  }
  assert.equal(getISTParts(new Date("2026-12-09T15:30:00Z")).dateKey, "2026-12-09");
});

test("50–60 daily target band & human send delay jitter", async () => {
  for (let day = 1; day <= 31; day++) {
    const key = `2026-12-${String(day).padStart(2, "0")}`;
    const t1 = getTodaysSendTarget(key, 50, 60);
    const t2 = getTodaysSendTarget(key, 50, 60);
    assert.equal(t1, t2, "Same IST date must produce deterministic target");
    assert.ok(t1 >= 50 && t1 <= 60, `Target ${t1} out of [50, 60] range`);
  }
  const jitter = getHumanSendDelayMs();
  assert.ok(jitter >= 210_000 && jitter <= 330_000);
});

test("30-day Google Sheet rotation boundary (29 days vs 30 days)", async () => {
  const startIso = "2026-11-09T00:00:00.000Z";
  const day29 = getThirtyDayCycleInfo(startIso, new Date("2026-12-08T12:00:00.000Z"));
  assert.equal(day29.elapsedDays, 29);
  assert.equal(day29.daysRemaining, 1);
  assert.equal(day29.shouldRotate, false);

  const day30 = getThirtyDayCycleInfo(startIso, new Date("2026-12-09T00:01:00.000Z"));
  assert.equal(day30.elapsedDays, 30);
  assert.equal(day30.daysRemaining, 0);
  assert.equal(day30.shouldRotate, true);
});

test("9 PM Daily Report HTML layout (with daily target & sheet link)", async () => {
  const summaryMail = buildDailySummaryEmail({
    dateKey: "2026-12-09",
    formattedDate: "Wednesday, 09 December 2026",
    todaysTarget: 56,
    companiesFound: 70,
    leadsFound: 85,
    leadsEmailed: 56,
    sheetUrl: "https://docs.google.com/spreadsheets/d/mock123/edit",
    sheetRotated: false,
  });
  assert.equal(summaryMail.subject, "Daily Report — Wednesday, 09 December 2026");
  assert.ok(summaryMail.bodyHtml.includes("Companies Found"));
  assert.ok(summaryMail.bodyHtml.includes("70"));
  assert.ok(summaryMail.bodyHtml.includes("Leads Emailed"));
  assert.ok(summaryMail.bodyHtml.includes("Daily Target: 56"));
  assert.ok(summaryMail.bodyHtml.includes("docs.google.com/spreadsheets/d/mock123"));
});

test("Google Sheet Webhook Two-Way Sync, 30-Day Rotation & Daily Target Cap Stop", async () => {
  const prevWebhook = process.env.GSHEET_WEBHOOK_URL;
  const origFetch = globalThis.fetch;

    const historyPath = path.join(dataDir, "outreach_history.json");
  const queuePath = path.join(dataDir, "send_queue.json");
  const configPath = path.join(dataDir, "outreach_config.json");

  const savedHistory = fs.existsSync(historyPath) ? fs.readFileSync(historyPath, "utf-8") : null;
  const savedQueue = fs.existsSync(queuePath) ? fs.readFileSync(queuePath, "utf-8") : null;
  const savedConfig = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf-8") : null;

  try {
    process.env.GSHEET_WEBHOOK_URL = "https://script.google.com/macros/s/mock/exec";
    invalidateSheetCache();

    const mockActive = new Map<string, SheetLeadRow>();
    const mockArchive = new Map<string, { email: string; personId: string }>();
    const mockMetrics: Array<Record<string, unknown>> = [];
    let mockCycleStart = "2026-11-01T00:00:00.000Z";

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method || "GET").toUpperCase();

      if (method === "GET" && url.includes("action=state")) {
        const u = new URL(url);
        const dateKey = u.searchParams.get("dateKey") || "";
        const knownEmails = new Set<string>();
        const knownPersonIds = new Set<string>();
        let sentTodayCount = 0;

        for (const r of mockActive.values()) {
          if (r.status !== "FAILED") {
            knownEmails.add(r.email.toLowerCase());
            if (r.apolloPersonId) knownPersonIds.add(r.apolloPersonId);
          }
          if (r.status === "SENT" && dateKey && r.sentDateIst.startsWith(dateKey)) {
            sentTodayCount += 1;
          }
        }
        for (const a of mockArchive.values()) {
          knownEmails.add(a.email.toLowerCase());
          if (a.personId) knownPersonIds.add(a.personId);
        }

        return new Response(
          JSON.stringify({
            ok: true,
            sheetUrl: "https://docs.google.com/spreadsheets/d/mock_sheet/edit",
            knownEmails: Array.from(knownEmails),
            knownPersonIds: Array.from(knownPersonIds),
            activeRowCount: mockActive.size,
            archivedRowCount: mockArchive.size,
            sentTodayCount,
            cycleStartedAt: mockCycleStart,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (method === "POST") {
        const payload = JSON.parse(String(init?.body || "{}"));
        if (payload.action === "upsert_rows") {
          for (const row of (payload.rows || []) as SheetLeadRow[]) {
            mockActive.set(row.email.toLowerCase(), row);
          }
          return new Response(JSON.stringify({ ok: true, count: (payload.rows || []).length }), {
            status: 200,
          });
        }
        if (payload.action === "log_daily_metrics") {
          mockMetrics.push(payload.metric);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (payload.action === "rotate_30_days") {
          let archivedCount = 0;
          if (payload.mode === "archive_and_clear") {
            for (const r of mockActive.values()) {
              mockArchive.set(r.email.toLowerCase(), {
                email: r.email.toLowerCase(),
                personId: r.apolloPersonId,
              });
              archivedCount++;
            }
          } else if (payload.mode === "hard_clear") {
            mockArchive.clear();
          }
          mockActive.clear();
          mockCycleStart = payload.newCycleStartedAt || new Date().toISOString();
          return new Response(
            JSON.stringify({ ok: true, archivedCount, newCycleStartedAt: mockCycleStart }),
            { status: 200 }
          );
        }
      }

      throw new Error(`Unexpected fetch in unit test: ${method} ${url}`);
    }) as typeof fetch;

    const testDate = new Date("2026-12-09T08:00:00.000Z"); // 13:30 IST (inside 12-5 PM window)
    const testDateKey = getISTParts(testDate).dateKey;

    // Upsert a QUEUED row and then upgrade it to SENT
    const rowQueued = buildSheetLeadRow({
      contact: founderContact,
      draft: founderMail,
      status: "QUEUED",
      recipientEmail: "amit@zomato.com",
      campaignQuery: "tech industries in Delhi",
      senderName: "Alina",
      senderEmail: "alina@vibgyorrealestate.com",
      now: testDate,
    });
    const sync1 = await syncRowsToGoogleSheet([rowQueued]);
    assert.equal(sync1.synced, true);
    assert.equal(mockActive.size, 1);
    assert.equal(mockActive.get("amit@zomato.com")?.status, "QUEUED");

    const rowSent: SheetLeadRow = { ...rowQueued, status: "SENT" };
    await syncRowsToGoogleSheet([rowSent]);
    assert.equal(mockActive.size, 1, "Upsert must update existing row instead of duplicating");
    assert.equal(mockActive.get("amit@zomato.com")?.status, "SENT");

    const stateBeforeRotate = await fetchSheetState({ forceRefresh: true, now: testDate });
    assert.equal(stateBeforeRotate.connected, true);
    assert.equal(stateBeforeRotate.activeRowCount, 1);
    assert.equal(stateBeforeRotate.sentTodayCount, 1);
    assert.ok(stateBeforeRotate.knownEmails.includes("amit@zomato.com"));

    // Rotate 30-day sheet with archive_and_clear: Active_Outreach clears to 0, but amit@zomato.com stays suppressed!
    const rot1 = await rotateGoogleSheetThirtyDays("archive_and_clear", testDate);
    assert.equal(rot1.rotated, true);
    assert.equal(rot1.archivedCount, 1);

    const stateAfterArchive = await fetchSheetState({ forceRefresh: true, now: testDate });
    assert.equal(stateAfterArchive.activeRowCount, 0);
    assert.equal(stateAfterArchive.archivedRowCount, 1);
    assert.ok(
      stateAfterArchive.knownEmails.includes("amit@zomato.com"),
      "Archived leads must stay suppressed in archive_and_clear mode"
    );

    // Log daily metrics
    const mRes = await syncDailyMetricsToGoogleSheet({
      dateIst: testDateKey,
      target: 55,
      companiesFound: 42,
      leadsEmailed: 55,
      sheetCleared: "YES",
    });
    assert.equal(mRes.synced, true);
    assert.equal(mockMetrics.length, 1);

    // Test queue cap enforcement: when sentTodayCount already equals today's target, processQueuedEmails sends 0 and keeps overflow queued
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    const targetForTestDay = getTodaysSendTarget(testDateKey, 50, 60);
    for (let i = 0; i < targetForTestDay; i++) {
      mockActive.set(`lead${i}@corp.com`, {
        ...rowSent,
        email: `lead${i}@corp.com`,
        apolloPersonId: `pid_${i}`,
      });
    }
    invalidateSheetCache();

    fs.writeFileSync(
      configPath,
      JSON.stringify({
        targetQueries: ["tech industries in Delhi"],
        nextQueryIndex: 0,
        dailyTargetMin: 50,
        dailyTargetMax: 60,
        cycleStartedAt: testDate.toISOString(),
        rotationMode: "archive_and_clear",
      }),
      "utf-8"
    );
    fs.writeFileSync(
      historyPath,
      JSON.stringify({ sentEmails: {}, campaigns: [], dailyStats: {} }),
      "utf-8"
    );
    fs.writeFileSync(
      queuePath,
      JSON.stringify([
        {
          id: "q_overflow_1",
          runId: "r1",
          query: "tech industries in Delhi",
          contact: founderContact,
          draft: founderMail,
          recipientEmail: "overflow_for_tomorrow@zomato.com",
          senderName: "Alina",
          senderEmail: "alina@vibgyorrealestate.com",
          queuedAt: testDate.toISOString(),
          status: "queued",
        },
      ]),
      "utf-8"
    );

    const drainRes = await processQueuedEmails(5, true, testDate);
    assert.equal(drainRes.todaysTarget, targetForTestDay);
    assert.equal(drainRes.sent, 0, "Must stop sending once today's 50-60 target is reached");
    assert.equal(drainRes.remainingQueued, 1, "Overflow lead must stay queued for tomorrow");

    // Hard clear wipes both active and archive
    await rotateGoogleSheetThirtyDays("hard_clear", testDate);
    assert.equal(mockActive.size, 0);
    assert.equal(mockArchive.size, 0);
  } finally {
    globalThis.fetch = origFetch;
    if (prevWebhook !== undefined) {
      process.env.GSHEET_WEBHOOK_URL = prevWebhook;
    } else {
      delete process.env.GSHEET_WEBHOOK_URL;
    }
    invalidateSheetCache();

    if (savedHistory !== null) fs.writeFileSync(historyPath, savedHistory, "utf-8");
    else if (fs.existsSync(historyPath)) fs.unlinkSync(historyPath);

    if (savedQueue !== null) fs.writeFileSync(queuePath, savedQueue, "utf-8");
    else if (fs.existsSync(queuePath)) fs.unlinkSync(queuePath);

    if (savedConfig !== null) fs.writeFileSync(configPath, savedConfig, "utf-8");
    else if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
  }
});

test("30-day sliding window deduplication (Day 29 -> Day 32 still suppressed; Day 31+ eligible)", async () => {
  const day32Now = new Date("2026-12-31T08:00:00.000Z");
  const day29SentAt = new Date(day32Now.getTime() - 3 * 86_400_000).toISOString(); // 3 days ago
  const day0ExpiredSentAt = new Date(day32Now.getTime() - 31 * 86_400_000).toISOString(); // 31 days ago

  assert.equal(isWithinSlidingWindowDays(day29SentAt, day32Now, 30), true);
  assert.equal(isWithinSlidingWindowDays(day0ExpiredSentAt, day32Now, 30), false);
  assert.ok(parseISTDateString("2026-12-10 14:05 IST") !== null);
  assert.equal(isWithinSlidingWindowDays("2026-12-28 14:05 IST", day32Now, 30), true);
  assert.equal(isWithinSlidingWindowDays("2026-11-25 14:05 IST", day32Now, 30), false);

  const slidingHistory: OutreachHistoryStore = {
    sentEmails: {
      "day29@example.com": {
        personId: "p29",
        fullName: "Day 29 Lead",
        companyName: "Recent Co",
        subject: "Hi",
        sentAt: day29SentAt,
        runId: "r1",
      },
      "expired@example.com": {
        personId: "p0",
        fullName: "Expired Lead",
        companyName: "Old Co",
        subject: "Hi",
        sentAt: day0ExpiredSentAt,
        runId: "r0",
      },
    },
    campaigns: [],
    dailyStats: {},
  };

  assert.equal(isAlreadySentEmail("day29@example.com", slidingHistory, day32Now), true);
  assert.equal(isAlreadySentEmail("expired@example.com", slidingHistory, day32Now), false);
  const prunedCount = pruneExpiredSentEmails(slidingHistory, day32Now, 30);
  assert.equal(prunedCount, 1);
  assert.ok(slidingHistory.sentEmails["day29@example.com"]);
  assert.equal(slidingHistory.sentEmails["expired@example.com"], undefined);
});

test("real estate queries (Delhi, Mumbai, Bangalore) & companySizeTier classification", async () => {
  const parsedBlr = fallbackParseQuery("real estate companies in Bangalore");
  assert.ok(parsedBlr.q_organization_keyword_tags.includes("real estate"));
  assert.ok(parsedBlr.person_locations.includes("Bengaluru, India"));
  assert.equal(classifyCompanySize(25), "boutique");
  assert.equal(classifyCompanySize(120), "mid_market");
  assert.equal(classifyCompanySize(500), "enterprise");
  assert.equal(classifyCompanySize(null), "unknown");
});

test("Fail-closed API auth", async () => {
  const env = process.env as Record<string, string | undefined>;
  const savedEnv = { n: env.NODE_ENV, c: env.CRON_SECRET, k: env.OUTREACH_ACCESS_KEY };
  const req = (h: Record<string, string>) => ({ headers: new Headers(h) });
  env.NODE_ENV = "production";
  delete env.CRON_SECRET;
  delete env.OUTREACH_ACCESS_KEY;
  assert.equal(isAuthorized(req({})), false, "no secrets in production must deny");
  env.NODE_ENV = "development";
  assert.equal(isAuthorized(req({})), true, "no secrets in dev allows");
  env.NODE_ENV = "production";
  env.CRON_SECRET = "cron-s";
  env.OUTREACH_ACCESS_KEY = "key-s";
  assert.equal(isAuthorized(req({})), false);
  assert.equal(isAuthorized(req({ authorization: "Bearer cron-s" })), true);
  assert.equal(isAuthorized(req({ authorization: "Bearer wrong" })), false);
  assert.equal(isAuthorized(req({ "x-outreach-key": "key-s" })), true);
  assert.equal(isAuthorized(req({ "x-outreach-key": "nope" })), false);
  env.NODE_ENV = savedEnv.n;
  if (savedEnv.c === undefined) delete env.CRON_SECRET; else env.CRON_SECRET = savedEnv.c;
  if (savedEnv.k === undefined) delete env.OUTREACH_ACCESS_KEY; else env.OUTREACH_ACCESS_KEY = savedEnv.k;
});

test("Opt-out footer in text and HTML for backup drafts", async () => {
  const optContact = makeContact({ firstName: "Asha", fullName: "Asha Rao", companyName: "Acme Realty" });
  const optDraft = buildRelevantBackupEmail(optContact, "Alina");
  assert.ok(optDraft.bodyText.includes(OPT_OUT_LINE));
  assert.equal(optDraft.bodyText.split(OPT_OUT_LINE).length - 1, 1, "footer appears once in text");
  assert.ok(optDraft.bodyHtml.includes("unsubscribe"));
});

test("Daily summary is sent exactly once, even when ticks race", async () => {
  {
    const keep = {
      g: process.env.GSHEET_WEBHOOK_URL,
      m: process.env.GMAIL_WEBHOOK_URL,
      r: process.env.SUMMARY_RECIPIENT_EMAILS,
    };
    const realFetch = globalThis.fetch;
    let summaryTestDateKey = "";
    let claims = 0;
    let relaySends = 0;
    process.env.GSHEET_WEBHOOK_URL = "https://script.google.com/macros/s/summary-mock/exec";
    process.env.GMAIL_WEBHOOK_URL = "https://script.google.com/macros/s/relay-mock/exec";
    process.env.SUMMARY_RECIPIENT_EMAILS = "a@example.com,b@example.com";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
      if (url.includes("relay-mock")) {
        relaySends++;
        return json({ ok: true });
      }
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (body.action === "claim_summary") return json({ ok: true, claimed: claims++ === 0 });
        return json({ ok: true });
      }
      // state read: always "not logged yet" to simulate two ticks reading before either claims
      return json({ ok: true, knownEmails: [], knownPersonIds: [], summaryLoggedToday: false, sentTodayCount: 0 });
    }) as typeof fetch;
    try {
      // Unique past date per run: summary state is persisted locally, so a fixed date would
      // look "already sent" on the second run. Removed again in finally.
      const when = new Date(Date.UTC(2000, 0, 1 + Math.floor(Math.random() * 6000), 15, 30));
      summaryTestDateKey = getISTParts(when).dateKey;
      const results = await Promise.all([
        sendDailySummaryReport({ now: when }),
        sendDailySummaryReport({ now: when }),
        sendDailySummaryReport({ now: when }),
      ]);
      assert.equal(results.filter((r) => r.sent).length, 1, "exactly one tick sends");
      assert.equal(results.filter((r) => r.alreadySent).length, 2);
      assert.equal(relaySends, 2, "fixed recipients once each, env recipients ignored");
      const early = await sendDailySummaryReport({ now: new Date(when.getTime() - 60_000) });
      assert.equal(early.tooEarly, true, "nothing before 9 PM IST");
      assert.equal(relaySends, 2);
    } finally {
      globalThis.fetch = realFetch;
      if (summaryTestDateKey) {
        const h = loadOutreachHistory();
        delete h.dailyStats[summaryTestDateKey];
        saveOutreachHistory(h);
      }
      for (const [k, v] of [
        ["GSHEET_WEBHOOK_URL", keep.g],
        ["GMAIL_WEBHOOK_URL", keep.m],
        ["SUMMARY_RECIPIENT_EMAILS", keep.r],
      ] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  }
});

test("Wrong-person addresses are rejected, normal corporate patterns pass", async () => {
  for (const [email, name] of [["anuj.kr@x.com","Anuj Kr"],["rkalyan@x.com","Rajesh Kalyan"],["yasin@x.net","Ozair Yasin"],["rk@x.com","Rajesh Kalyan"]]) {
    assert.equal(emailMatchesName(email, name), true, email);
  }
  assert.equal(emailMatchesName("katy.scheepers@eskom.co.za", "Govind Sadnani"), false);
  assert.equal(emailMatchesName("sudarsan@aratt.in", "CA Shanmugam"), false);
});

test("Employee levels map to Apollo's values and survive inside the target text", async () => {
  for (const word of ["cxo", "C-Level", "CXO / C-suite", "CEO"]) assert.equal(toLevelCode(word), "c_suite", word);
  assert.equal(toLevelCode("Directors"), "director");
  assert.equal(toLevelCode("wizard"), null);
  const saved = withLevels("real estate companies in Delhi", ["c_suite", "founder"]);
  assert.deepEqual(splitLevels(saved), { text: "real estate companies in Delhi", codes: ["c_suite", "founder"] });
  assert.deepEqual(fallbackParseQuery(saved).person_seniorities, ["c_suite", "founder"]);
  assert.equal(fallbackParseQuery(saved).rawQuery, "real estate companies in Delhi");
  assert.equal(fallbackParseQuery("real estate companies in Delhi").person_seniorities.length, 6);
});
