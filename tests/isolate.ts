// Import first. The app picks its data folder at load time; this keeps tests out of the real one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

for (const key of Object.keys(process.env)) {
  if (/^(APOLLO|GEMINI|GOOGLE|GMAIL|BREVO|SMTP|GSHEET|OUTREACH|CRON|SENDER|SUMMARY|EMAIL_)/.test(key)) {
    delete process.env[key];
  }
}
export const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "outreach-test-"));
Object.assign(process.env, { TEMP: tmp, TMP: tmp, TMPDIR: tmp, VERCEL: "1" });
export const dataDir = path.join(tmp, "ashish_outreach_data");
