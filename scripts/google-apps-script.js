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
 */

var ACTIVE_TAB = "Active_Outreach";
var ARCHIVE_TAB = "Suppression_Archive";
var METRICS_TAB = "Daily_Metrics";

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
  "Apollo Person ID"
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

  // Remove untouched default "Sheet1" if our 3 tabs exist
  var defaultSheet = ss.getSheetByName("Sheet1");
  if (defaultSheet && defaultSheet.getLastRow() === 0 && ss.getSheets().length > 1) {
    ss.deleteSheet(defaultSheet);
  }

  var props = PropertiesService.getDocumentProperties();
  if (!props.getProperty("CYCLE_STARTED_AT")) {
    props.setProperty("CYCLE_STARTED_AT", new Date().toISOString());
  }

  return { ss: ss, active: active, archive: archive, metrics: metrics, props: props };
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

function doGet(e) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(15000);
  try {
    var wb = initWorkbook_();
    var dateKey = (e && e.parameter && e.parameter.dateKey) ? String(e.parameter.dateKey) : "";

    var knownEmailsMap = {};
    var knownPersonIdsMap = {};
    var sentTodayCount = 0;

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
        if (email && status !== "FAILED") knownEmailsMap[email] = true;
        if (pid && status !== "FAILED") knownPersonIdsMap[pid] = true;
        if (status === "SENT" && dateKey && sentDate.indexOf(dateKey) === 0) {
          sentTodayCount++;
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

    var summaryLoggedToday = false;
    var metricsLastRow = wb.metrics.getLastRow();
    if (metricsLastRow > 1 && dateKey) {
      var metricDates = wb.metrics.getRange(2, 1, metricsLastRow - 1, 1).getValues();
      for (var m = 0; m < metricDates.length; m++) {
        if (String(metricDates[m][0] || "").trim() === dateKey) {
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
      summaryLoggedToday: summaryLoggedToday,
      cycleStartedAt: wb.props.getProperty("CYCLE_STARTED_AT")
    });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  var lock = LockService.getDocumentLock();
  lock.waitLock(20000);
  try {
    var wb = initWorkbook_();
    var body = JSON.parse((e && e.postData && e.postData.contents) ? e.postData.contents : "{}");
    var action = body.action || "";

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
        var cells = [
          item.sentDateIst || "",
          item.status || "QUEUED",
          item.campaignQuery || "",
          item.contactName || "",
          item.title || "",
          item.company || "",
          item.location || "",
          normalizedEmail,
          item.emailType || "corporate",
          item.archetypeSource || "",
          item.subjectLine || "",
          item.sender || "",
          item.apolloPersonId || ""
        ];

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
          if (String(dates[d][0] || "").trim() === String(m.dateIst).trim()) {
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

      if (mode === "archive_and_clear" && activeRowsCount > 0) {
        var activeData = wb.active.getRange(2, 1, activeRowsCount, ACTIVE_HEADERS.length).getValues();
        var archiveBatch = [];
        for (var a = 0; a < activeData.length; a++) {
          var rowData = activeData[a];
          var rowEmail = String(rowData[7] || "").trim().toLowerCase();
          if (rowEmail) {
            archiveBatch.push([
              rowEmail,
              String(rowData[12] || "").trim(),
              String(rowData[5] || "").trim(),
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
var VERCEL_PRODUCTION_URL = "https://ashish-portfolio-pi-liart.vercel.app";

function pingVercelOutreachCron() {
  var now = new Date();
  var istMs = now.getTime() + (5 * 60 + 30) * 60 * 1000;
  var ist = new Date(istMs);
  var day = ist.getUTCDay(); // 0 = Sunday
  var hour = ist.getUTCHours();
  var min = ist.getUTCMinutes();

  var inSendWindow = day !== 0 && hour >= 12 && hour < 17;
  var inSummarySlot = hour === 21 && min < 10;
  if (!inSendWindow && !inSummarySlot) return;

  var url = VERCEL_PRODUCTION_URL + "/api/outreach/cron" + (inSummarySlot ? "?summary=1" : "");
  UrlFetchApp.fetch(url, { muteHttpExceptions: true });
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
