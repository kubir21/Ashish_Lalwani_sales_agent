import fs from "node:fs";
import path from "node:path";
import { sendDailySummaryReport } from "../src/lib/outreach/dailySummary";

function loadEnvLocal() {
  for (const filename of [".env.local", ".env"]) {
    const filePath = path.join(process.cwd(), filename);
    if (!fs.existsSync(filePath)) continue;
    const lines = fs.readFileSync(filePath, "utf-8").split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

async function main() {
  loadEnvLocal();
  const toRaw = getArg("--to");
  const recipients = toRaw
    ? toRaw
        .split(/[,;\s]+/)
        .map((e) => e.trim())
        .filter((e) => e.includes("@"))
    : undefined;

  console.log("\n=== Sending Daily Summary Report (IST) ===");
  const res = await sendDailySummaryReport({ recipients });
  if (!res.sent) {
    console.log(res.tooEarly ? "Not sent: outside the 9:00-9:15 PM IST slot." : "Not sent: today's report already went out.");
    return;
  }
  console.log(`Date:            ${res.metrics.formattedDate}`);
  console.log(`Companies Found: ${res.metrics.companiesFound}`);
  console.log(`Leads Emailed:   ${res.metrics.leadsEmailed}`);
  console.log(`Delivered To:    ${res.recipients.join(", ")}\n`);
}

main().catch((err) => {
  console.error("Failed to send daily summary:", err);
  process.exit(1);
});
