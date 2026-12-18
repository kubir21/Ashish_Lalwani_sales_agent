import fs from "node:fs";
import path from "node:path";
import { runOneStepOutreach } from "../src/lib/outreach/pipeline";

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

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

async function main() {
  loadEnvLocal();

  const query = getArg("--query") || getArg("-q");
  if (!query) {
    console.error(
      'Usage: npm run outreach -- --query "real estate companies in Delhi" [--limit 10] [--from "Alina"] [--test-email you@example.com] [--dry-run]'
    );
    process.exit(1);
  }

  const limit = Number(getArg("--limit") || "10");
  const senderName = getArg("--from") || process.env.OUTREACH_SENDER_NAME || "Alina";
  const senderEmail = getArg("--from-email");
  const testEmailOverride = getArg("--test-email");
  const dryRun = hasFlag("--dry-run");
  const forceSendNow = hasFlag("--force-send");

  console.log(`\n=== Ashish Lalwani Office — One-Step Outreach Agent ===`);
  console.log(`Target: "${query}" | Limit: ${limit} | From: ${senderName} | Mode: ${dryRun ? "DRY RUN" : forceSendNow ? "FORCE SEND NOW" : "12–5 PM IST WINDOW"}\n`);

  const summary = await runOneStepOutreach({
    query,
    limit,
    senderName,
    senderEmail,
    testEmailOverride,
    dryRun,
    forceSendNow,
    onEvent: (ev) => {
      if (ev.type === "status") {
        console.log(`[${ev.stage}] ${ev.message}`);
      } else if (ev.type === "discovered") {
        console.log(`Discovered ${ev.count} candidate prospects from Apollo.`);
      } else if (ev.type === "lead_result") {
        const r = ev.result;
        const emailBadge = r.contact.emailType ? ` (${r.contact.emailType})` : "";
        console.log(
          ` -> [${r.status.toUpperCase()}] ${r.contact.fullName} (${r.contact.title} @ ${r.contact.companyName}) <${r.recipientEmail || "no email"}${emailBadge}>${r.error ? " — " + r.error : ""}`
        );
      }
    },
  });

  console.log(`\n=== Run ${summary.runId} Complete ===`);
  console.log(
    `Discovered: ${summary.discoveredCount} | Unlocked: ${summary.unlockedCount} | Sent: ${summary.sentCount} | Queued (12–5 PM IST): ${summary.queuedCount ?? 0} | Duplicates: ${summary.skippedDuplicateCount} | No Email: ${summary.skippedNoEmailCount} | Failed: ${summary.failedCount}\n`
  );
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
