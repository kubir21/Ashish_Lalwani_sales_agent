/**
 * ============================================================================
 * ALINA GMAIL HTTPS (PORT 443) RELAY — BYPASSES WI-FI / ISP SMTP 587 BLOCKS
 * ============================================================================
 *
 * IMPORTANT: Open https://script.google.com while signed in as:
 *   alina@vibgyorrealestate.com
 *
 * 60-SECOND SETUP:
 * 1. Logged in as alina@vibgyorrealestate.com, go to https://script.google.com -> "New project".
 * 2. Remove `function myFunction() {}` and paste this ENTIRE file.
 * 3. Click "Deploy" -> "New deployment" -> gear icon -> "Web app":
 *      - Execute as: "Me (alina@vibgyorrealestate.com)"
 *      - Who has access: "Anyone"
 * 4. Project Settings -> Script Properties -> add RELAY_SECRET (any long random string;
 *    use the same value as GMAIL_WEBHOOK_SECRET in Vercel / .env.local). Requests without it are refused.
 * 5. Authorize once and copy the Web App URL (`https://script.google.com/macros/s/.../exec`).
 * 6. Add to `.env.local`:
 *      GMAIL_WEBHOOK_URL=https://script.google.com/macros/s/.../exec
 *
 * Sends over HTTPS port 443 so campus/office/hotel Wi-Fi SMTP blocks never stop Alina!
 */

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    var payload = JSON.parse((e && e.postData && e.postData.contents) ? e.postData.contents : "{}");
    // Shared-secret check: set Script Property RELAY_SECRET (= GMAIL_WEBHOOK_SECRET in Vercel).
    var relaySecret = PropertiesService.getScriptProperties().getProperty("RELAY_SECRET");
    if (!relaySecret || String(payload.secret || "") !== relaySecret) {
      return jsonOut_({ ok: false, error: "Unauthorized relay request" });
    }

    var activeEmail = String(Session.getActiveUser().getEmail() || "").trim().toLowerCase();
    var expected = String(payload.expectedSender || "").trim().toLowerCase();

    // Safety guard: refuse to send if deployed under the wrong Google account
    if (expected && activeEmail && activeEmail !== expected) {
      return jsonOut_({
        ok: false,
        error: "Wrong Google account (" + activeEmail + "). Please deploy while signed in as " + expected
      });
    }

    if (!payload.toEmail || !payload.subject) {
      return jsonOut_({ ok: false, error: "Missing toEmail or subject" });
    }

    GmailApp.sendEmail(payload.toEmail, payload.subject, payload.bodyText || "", {
      name: payload.senderName || "Alina",
      htmlBody: payload.bodyHtml || undefined,
      replyTo: payload.replyTo || activeEmail || undefined
    });

    return jsonOut_({
      ok: true,
      sentFrom: activeEmail || expected
    });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}
