/**
 * ============================================================================
 * ASHISH LALWANI OUTREACH AGENT — GOOGLE SHEETS 30-DAY LEDGER WEBHOOK
 * ============================================================================
 *
 * 60-SECOND SETUP:
 * 1. Create a new blank Google Sheet (e.g. "Ashish Lalwani — 30-Day Outreach Ledger").
 * 2. In the Google Sheet menu, click: Extensions -> Apps Script.
 * 3. Delete any default `myFunction()` code and paste this ENTIRE file.
 * 4. Click "Deploy" (top right) -> "New deployment":
 *      - Select type (gear icon): "Web app"
 *      - Execute as: "Me"
 *      - Who has access: "Anyone"
 *    Click "Deploy", authorize access once, and copy the Web App URL (`https://script.google.com/macros/s/.../exec`).
 * 5. Add to `.env.local` in your project:
 *      GSHEET_WEBHOOK_URL=https://script.google.com/macros/s/.../exec
 *      GSHEET_PUBLIC_URL=<paste your Google Sheet browser URL here>
 *
 * Tabs auto-created & styled on first sync:
 *   - Active_Outreach     (cleared/rotated every 30 days)
 *   - Suppression_Archive (keeps prior 30-day emails so nobody is double-emailed)
 *   - Daily_Metrics       (1 summary row per day: Target 50-60, Companies Found, Leads Emailed)
 *   - Suppression_Manual  (opt-outs: add one email per row under "Email"; they are never contacted)
 *
 * Script Properties (Project Settings -> Script Properties):
 *   CRON_SECRET = same value as CRON_SECRET in Vercel. REQUIRED: it is sent with each 5-min ping,
 *   and this web app refuses every request that does not carry it.
 */

var ACTIVE_TAB = "Active_Outreach";
var ARCHIVE_TAB = "Suppression_Archive";
var METRICS_TAB = "Daily_Metrics";
var SUPPRESS_TAB = "Suppression_Manual";

var ACTIVE_HEADERS = [
  "Sent Date (IST)",
  "Status",
  "Campaign Query",
  "Contact Name",
  "Title",
  "Company",
  "Location",
  "Email",
  "Email Type",
  "Archetype / Source",
  "Subject Line",
  "Sender",
  "Apollo Person ID",
  "Draft"
];

var ARCHIVE_HEADERS = [
  "Email",
  "Apollo Person ID",
  "Company",
  "First Contacted IST",
  "Cycle Archived At"
];

var METRICS_HEADERS = [
  "Date IST",
  "Target",
  "Companies Found",
  "Leads Emailed",
  "Sheet Cleared?"
];

var SUPPRESS_HEADERS = ["Email"];

function ensureTab_(ss, name, headers) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    var headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange
      .setFontWeight("bold")
      .setBackground("#111622")
      .setFontColor("#E5C375");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function initWorkbook_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var active = ensureTab_(ss, ACTIVE_TAB, ACTIVE_HEADERS);
  var archive = ensureTab_(ss, ARCHIVE_TAB, ARCHIVE_HEADERS);
  var metrics = ensureTab_(ss, METRICS_TAB, METRICS_HEADERS);
  var suppress = ensureTab_(ss, SUPPRESS_TAB, SUPPRESS_HEADERS);

  // Sheets created before Sunday queuing lack the Draft header.
  if (!active.getRange(1, ACTIVE_HEADERS.length).getValue()) {
    active.getRange(1, ACTIVE_HEADERS.length).setValue("Draft");
  }

  // Remove untouched default "Sheet1" if our 3 tabs exist
  var defaultSheet = ss.getSheetByName("Sheet1");
  if (defaultSheet && defaultSheet.getLastRow() === 0 && ss.getSheets().length > 1) {
    ss.deleteSheet(defaultSheet);
  }

  var props = PropertiesService.getDocumentProperties();
  if (!props.getProperty("CYCLE_STARTED_AT")) {
    props.setProperty("CYCLE_STARTED_AT", new Date().toISOString());
  }

  return { ss: ss, active: active, archive: archive, metrics: metrics, suppress: suppress, props: props };
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function isWithinLast30Days_(dateStr, nowMs) {
  if (!dateStr) return false;
  var s = String(dateStr).trim();
  if (!s) return false;
  var m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:\s+(\d{2}):(\d{2})(?:\s*IST)?)?/i);
  var ms;
  if (m) {
    var istOffsetMs = (5 * 60 + 30) * 60 * 1000;
    ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), m[4] ? Number(m[4]) : 0, m[5] ? Number(m[5]) : 0) - istOffsetMs;
  } else {
    ms = Date.parse(s);
  }
  if (!isFinite(ms)) return false;
  return (nowMs - ms) < 30 * 86400000;
}

// Sheets turns "2026-12-19" into a Date cell: convert back before comparing day keys.
function dayKey_(wb, value) {
  if (Object.prototype.toString.call(value) === "[object Date]") {
    return Utilities.formatDate(value, wb.ss.getSpreadsheetTimeZone(), "yyyy-MM-dd");
  }
  return String(value || "").trim().slice(0, 10);
}

function readSuppressed_(wb) {
  var out = [];
  var last = wb.suppress.getLastRow();
  if (last > 1) {
    var vals = wb.suppress.getRange(2, 1, last - 1, 1).getValues();
    for (var i = 0; i < vals.length; i++) {
      var em = String(vals[i][0] || "").trim().toLowerCase();
      if (em) out.push(em);
    }
  }
  return out;
}

function readConfig_(wb) {
  var raw = wb.props.getProperty("OUTREACH_CONFIG");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (err) {
    return null;
  }
}

// Text from Apollo must never run as a formula: a leading apostrophe keeps the cell plain text.
function safe_(value) {
  var s = String(value || "");
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function rowToCells_(item, status) {
  return [
    item.sentDateIst || "",
    status || item.status || "QUEUED",
    safe_(item.campaignQuery),
    safe_(item.contactName),
    safe_(item.title),
    safe_(item.company),
    safe_(item.location),
    String(item.email || "").trim().toLowerCase(),
    item.emailType || "corporate",
    item.archetypeSource || "",
    safe_(item.subjectLine),
    item.sender || "",
    item.apolloPersonId || "",
    item.draft || ""
  ];
}

// The web app URL is not a password: every caller must also know CRON_SECRET.
function allowed_(secret) {
  var expected = String(PropertiesService.getScriptProperties().getProperty("CRON_SECRET") || "").trim();
  return !!expected && String(secret || "") === expected;
}

function doGet() {
  return jsonResponse_({ ok: false, error: "Unauthorized" });
}

function readState_(params) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    var wb = initWorkbook_();
    var dateKey = String(params.dateKey || "");

    var knownEmailsMap = {};
    var knownPersonIdsMap = {};
    var sentTodayCount = 0;
    var companiesToday = {};
    var sentFromQueueTodayCount = 0;
    var queuedRows = [];
    var suppressedEmails = readSuppressed_(wb);

    var activeLastRow = wb.active.getLastRow();
    var activeCount = Math.max(0, activeLastRow - 1);
    if (activeCount > 0) {
      var activeValues = wb.active.getRange(2, 1, activeCount, ACTIVE_HEADERS.length).getValues();
      for (var i = 0; i < activeValues.length; i++) {
        var row = activeValues[i];
        var sentDate = String(row[0] || "").trim();
        var status = String(row[1] || "").trim().toUpperCase();
        var email = String(row[7] || "").trim().toLowerCase();
        var pid = String(row[12] || "").trim();
        // A failed address sits out the rest of its day, else every ping picks it again.
        var skip = status !== "FAILED" || (dateKey && sentDate.indexOf(dateKey) === 0);
        if (email && skip) knownEmailsMap[email] = true;
        if (pid && skip) knownPersonIdsMap[pid] = true;
        // SENDING counts too: the mail may have gone out before the status update failed.
        if ((status === "SENT" || status === "SENDING") && dateKey && sentDate.indexOf(dateKey) === 0) {
          sentTodayCount++;
          var company = String(row[5] || "").trim().toLowerCase();
          if (company) companiesToday[company] = true;
          if (String(row[9] || "").indexOf("[sunday-queue]") !== -1) sentFromQueueTodayCount++;
        }
        // Rows with a saved draft wait to be sent on the next sending day.
        if (status === "QUEUED" && row[13] && suppressedEmails.indexOf(email) === -1) {
          queuedRows.push(row);
        }
      }
    }

    var archiveLastRow = wb.archive.getLastRow();
    var archivedCount = Math.max(0, archiveLastRow - 1);
    var nowMs = Date.now();
    if (archivedCount > 0) {
      var archiveValues = wb.archive.getRange(2, 1, archivedCount, ARCHIVE_HEADERS.length).getValues();
      for (var j = 0; j < archiveValues.length; j++) {
        var archEmail = String(archiveValues[j][0] || "").trim().toLowerCase();
        var archPid = String(archiveValues[j][1] || "").trim();
        var firstContacted = String(archiveValues[j][3] || "").trim();
        if (!isWithinLast30Days_(firstContacted, nowMs)) continue;
        if (archEmail) knownEmailsMap[archEmail] = true;
        if (archPid) knownPersonIdsMap[archPid] = true;
      }
    }

    for (var sIdx = 0; sIdx < suppressedEmails.length; sIdx++) {
      knownEmailsMap[suppressedEmails[sIdx]] = true;
    }

    var summaryLoggedToday = false;
    var metricsLastRow = wb.metrics.getLastRow();
    if (metricsLastRow > 1 && dateKey) {
      var metricDates = wb.metrics.getRange(2, 1, metricsLastRow - 1, 1).getValues();
      for (var m = 0; m < metricDates.length; m++) {
        if (dayKey_(wb, metricDates[m][0]) === dateKey) {
          summaryLoggedToday = true;
          break;
        }
      }
    }

    return jsonResponse_({
      ok: true,
      sheetUrl: wb.ss.getUrl(),
      knownEmails: Object.keys(knownEmailsMap),
      knownPersonIds: Object.keys(knownPersonIdsMap),
      activeRowCount: activeCount,
      archivedRowCount: archivedCount,
      sentTodayCount: sentTodayCount,
      companiesTodayCount: Object.keys(companiesToday).length,
      summaryLoggedToday: summaryLoggedToday,
      queuedCount: queuedRows.length,
      sentFromQueueTodayCount: sentFromQueueTodayCount,
      nextQueued: queuedRows.length ? {
        campaignQuery: String(queuedRows[0][2]),
        contactName: String(queuedRows[0][3]),
        title: String(queuedRows[0][4]),
        company: String(queuedRows[0][5]),
        location: String(queuedRows[0][6]),
        email: String(queuedRows[0][7]),
        emailType: String(queuedRows[0][8]),
        archetypeSource: String(queuedRows[0][9]),
        subjectLine: String(queuedRows[0][10]),
        sender: String(queuedRows[0][11]),
        apolloPersonId: String(queuedRows[0][12]),
        draft: String(queuedRows[0][13])
      } : null,
      cycleStartedAt: wb.props.getProperty("CYCLE_STARTED_AT"),
      config: readConfig_(wb)
    });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) ? e.postData.contents : "{}");
  } catch (err) {
    return jsonResponse_({ ok: false, error: "Invalid JSON" });
  }
  if (!allowed_(body.secret)) {
    return jsonResponse_({ ok: false, error: "Unauthorized" });
  }
  if (body.action === "state") return readState_(body);

  var lock = LockService.getDocumentLock();
  lock.waitLock(20000);
  try {
    var wb = initWorkbook_();
    var action = body.action || "";

    if (action === "claim_email") {
      // Atomic send claim (document lock held): only one caller may send to an address.
      var claimItem = body.row || {};
      var claimEmail = String(claimItem.email || "").trim().toLowerCase();
      if (!claimEmail) {
        return jsonResponse_({ ok: false, error: "claim_email requires row.email" });
      }

      if (readSuppressed_(wb).indexOf(claimEmail) !== -1) {
        return jsonResponse_({ ok: true, claimed: false, reason: "suppressed" });
      }

      var claimNow = Date.now();
      var archLast = wb.archive.getLastRow();
      if (archLast > 1) {
        var archRows = wb.archive.getRange(2, 1, archLast - 1, ARCHIVE_HEADERS.length).getValues();
        for (var ar = 0; ar < archRows.length; ar++) {
          if (String(archRows[ar][0] || "").trim().toLowerCase() === claimEmail &&
              isWithinLast30Days_(String(archRows[ar][3] || "").trim(), claimNow)) {
            return jsonResponse_({ ok: true, claimed: false, reason: "archived_within_30_days" });
          }
        }
      }

      var claimLast = wb.active.getLastRow();
      var claimRowNum = 0;
      if (claimLast > 1) {
        var claimVals = wb.active.getRange(2, 1, claimLast - 1, ACTIVE_HEADERS.length).getValues();
        for (var cr = 0; cr < claimVals.length; cr++) {
          if (String(claimVals[cr][7] || "").trim().toLowerCase() !== claimEmail) continue;
          var existingStatus = String(claimVals[cr][1] || "").trim().toUpperCase();
          // SENT / SENDING = someone already owns it. QUEUED / FAILED rows may be claimed.
          if (existingStatus !== "QUEUED" && existingStatus !== "FAILED") {
            return jsonResponse_({ ok: true, claimed: false, reason: "already_" + existingStatus.toLowerCase() });
          }
          claimRowNum = cr + 2;
          break;
        }
      }

      var claimCells = rowToCells_(claimItem, "SENDING");
      if (claimRowNum) {
        wb.active.getRange(claimRowNum, 1, 1, ACTIVE_HEADERS.length).setValues([claimCells]);
      } else {
        wb.active.getRange(wb.active.getLastRow() + 1, 1, 1, ACTIVE_HEADERS.length).setValues([claimCells]);
      }
      return jsonResponse_({ ok: true, claimed: true });
    }

    if (action === "claim_summary") {
      // Atomic once-per-day summary claim (document lock held). First caller wins.
      var sm = body.metric || {};
      var smDate = String(sm.dateIst || "").trim();
      if (!smDate) {
        return jsonResponse_({ ok: false, error: "claim_summary requires metric.dateIst" });
      }
      var smLast = wb.metrics.getLastRow();
      if (smLast > 1) {
        var smDates = wb.metrics.getRange(2, 1, smLast - 1, 1).getValues();
        for (var sd = 0; sd < smDates.length; sd++) {
          if (dayKey_(wb, smDates[sd][0]) === smDate) {
            return jsonResponse_({ ok: true, claimed: false });
          }
        }
      }
      wb.metrics.appendRow([
        smDate,
        Number(sm.target || 0),
        Number(sm.companiesFound || 0),
        Number(sm.leadsEmailed || 0),
        sm.sheetCleared || "NO"
      ]);
      return jsonResponse_({ ok: true, claimed: true });
    }

    if (action === "release_summary") {
      // Undo a claim when the report email failed before anything was sent, so the next ping retries.
      var relDate = String((body.metric && body.metric.dateIst) || "").trim();
      var relLast = wb.metrics.getLastRow();
      if (relDate && relLast > 1) {
        var relDates = wb.metrics.getRange(2, 1, relLast - 1, 1).getValues();
        for (var rd = relDates.length - 1; rd >= 0; rd--) {
          if (dayKey_(wb, relDates[rd][0]) === relDate) {
            wb.metrics.deleteRow(rd + 2);
          }
        }
      }
      return jsonResponse_({ ok: true });
    }

    if (action === "set_config") {
      var cfg = body.config || {};
      wb.props.setProperty("OUTREACH_CONFIG", JSON.stringify({
        targetQueries: cfg.targetQueries || [],
        nextQueryIndex: Number(cfg.nextQueryIndex || 0),
        dailyTargetMin: Number(cfg.dailyTargetMin || 50),
        dailyTargetMax: Number(cfg.dailyTargetMax || 60),
        rotationMode: cfg.rotationMode === "hard_clear" ? "hard_clear" : "archive_and_clear"
      }));
      return jsonResponse_({ ok: true });
    }

    if (action === "upsert_rows") {
      var rows = body.rows || [];
      var lastRow = wb.active.getLastRow();
      var emailToRowIndex = {};
      if (lastRow > 1) {
        var existingEmails = wb.active.getRange(2, 8, lastRow - 1, 1).getValues();
        for (var i = 0; i < existingEmails.length; i++) {
          var em = String(existingEmails[i][0] || "").trim().toLowerCase();
          if (em) emailToRowIndex[em] = i + 2;
        }
      }

      var toAppend = [];
      for (var r = 0; r < rows.length; r++) {
        var item = rows[r];
        var normalizedEmail = String(item.email || "").trim().toLowerCase();
        var cells = rowToCells_(item);

        var existingRowNum = emailToRowIndex[normalizedEmail];
        if (existingRowNum) {
          wb.active.getRange(existingRowNum, 1, 1, ACTIVE_HEADERS.length).setValues([cells]);
        } else {
          toAppend.push(cells);
        }
      }

      if (toAppend.length > 0) {
        var startRow = wb.active.getLastRow() + 1;
        wb.active.getRange(startRow, 1, toAppend.length, ACTIVE_HEADERS.length).setValues(toAppend);
      }

      return jsonResponse_({ ok: true, count: rows.length });
    }

    if (action === "log_daily_metrics") {
      var m = body.metric || {};
      var metricCells = [
        m.dateIst || "",
        Number(m.target || 0),
        Number(m.companiesFound || 0),
        Number(m.leadsEmailed || 0),
        m.sheetCleared || "NO"
      ];

      var mLast = wb.metrics.getLastRow();
      var updated = false;
      if (mLast > 1 && m.dateIst) {
        var dates = wb.metrics.getRange(2, 1, mLast - 1, 1).getValues();
        for (var d = 0; d < dates.length; d++) {
          if (dayKey_(wb, dates[d][0]) === String(m.dateIst).trim()) {
            wb.metrics.getRange(d + 2, 1, 1, METRICS_HEADERS.length).setValues([metricCells]);
            updated = true;
            break;
          }
        }
      }
      if (!updated) {
        wb.metrics.appendRow(metricCells);
      }
      return jsonResponse_({ ok: true });
    }

    if (action === "rotate_30_days") {
      var mode = body.mode === "hard_clear" ? "hard_clear" : "archive_and_clear";
      var newCycle = body.newCycleStartedAt || new Date().toISOString();
      var activeRowsCount = Math.max(0, wb.active.getLastRow() - 1);
      var archived = 0;
      var allRows = activeRowsCount > 0
        ? wb.active.getRange(2, 1, activeRowsCount, ACTIVE_HEADERS.length).getValues()
        : [];
      // Queued rows with a draft are still waiting to be sent: they stay on the active tab.
      var waiting = allRows.filter(function (row) {
        return String(row[1] || "").trim().toUpperCase() === "QUEUED" && row[13];
      });

      if (mode === "archive_and_clear" && activeRowsCount > 0) {
        var activeData = allRows.filter(function (row) { return waiting.indexOf(row) === -1; });
        var archiveBatch = [];
        for (var a = 0; a < activeData.length; a++) {
          var rowData = activeData[a];
          var rowEmail = String(rowData[7] || "").trim().toLowerCase();
          if (rowEmail) {
            archiveBatch.push([
              rowEmail,
              String(rowData[12] || "").trim(),
              safe_(String(rowData[5] || "").trim()),
              String(rowData[0] || "").trim(),
              newCycle
            ]);
          }
        }
        if (archiveBatch.length > 0) {
          var archStart = wb.archive.getLastRow() + 1;
          wb.archive.getRange(archStart, 1, archiveBatch.length, ARCHIVE_HEADERS.length).setValues(archiveBatch);
          archived = archiveBatch.length;
        }
      } else if (mode === "hard_clear") {
        var archCount = Math.max(0, wb.archive.getLastRow() - 1);
        if (archCount > 0) {
          wb.archive.getRange(2, 1, archCount, ARCHIVE_HEADERS.length).clearContent();
        }
      }

      if (activeRowsCount > 0) {
        wb.active.getRange(2, 1, activeRowsCount, ACTIVE_HEADERS.length).clearContent();
      }
      if (waiting.length > 0) {
        wb.active.getRange(2, 1, waiting.length, ACTIVE_HEADERS.length).setValues(waiting);
      }
      wb.props.setProperty("CYCLE_STARTED_AT", newCycle);

      return jsonResponse_({
        ok: true,
        mode: mode,
        archivedCount: archived,
        newCycleStartedAt: newCycle
      });
    }

    return jsonResponse_({ ok: false, error: "Unknown action: " + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

/**
 * OPTIONAL 24/7 GOOGLE CLOUD 5-MINUTE CRON TRIGGER FOR VERCEL:
 * Run `installVercelFiveMinuteTrigger()` once in Apps Script editor to have Google's servers
 * ping your Vercel `/api/outreach/cron` endpoint every 5 minutes (12-5 PM IST & 9 PM IST).
 */
var VERCEL_PRODUCTION_URL = "https://ashishlalwanisalesagent.vercel.app";

function pingVercelOutreachCron() {
  var now = new Date();
  var istMs = now.getTime() + (5 * 60 + 30) * 60 * 1000;
  var ist = new Date(istMs);
  var hour = ist.getUTCHours();
  var min = ist.getUTCMinutes();

  // Sundays ping too: the app only queues then, it does not send.
  var inSendWindow = hour >= 12 && hour < 17;
  var inSummarySlot = hour === 21 && min < 10;
  if (!inSendWindow && !inSummarySlot) return;

  var url = VERCEL_PRODUCTION_URL + "/api/outreach/cron" + (inSummarySlot ? "?summary=1" : "");
  var cronSecret = PropertiesService.getScriptProperties().getProperty("CRON_SECRET");
  var options = { muteHttpExceptions: true };
  if (cronSecret) {
    options.headers = { Authorization: "Bearer " + cronSecret };
  }
  UrlFetchApp.fetch(url, options);
}

function installVercelFiveMinuteTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "pingVercelOutreachCron") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger("pingVercelOutreachCron")
    .timeBased()
    .everyMinutes(5)
    .create();
}
