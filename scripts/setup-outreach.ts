import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const ENV_PATH = path.join(process.cwd(), ".env.local");

function parseEnvFile(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    map.set(key, val);
  }
  return map;
}

async function main() {
  const existing = fs.existsSync(ENV_PATH) ? fs.readFileSync(ENV_PATH, "utf-8") : "";
  const envMap = parseEnvFile(existing);

  const rl = readline.createInterface({ input, output });

  try {
    console.log("\n=== Ashish Lalwani Outreach Agent — API Key Setup ===\n");

    const apolloKey = (await rl.question("Paste your APOLLO_API_KEY: ")).trim();
    const brevoKey = (await rl.question("Paste your BREVO_API_KEY: ")).trim();

    const defaultSender = envMap.get("GMAIL_USER") || envMap.get("BREVO_SENDER_EMAIL") || "alina@vibgyorrealestate.com";
    const senderInput = (
      await rl.question(`Sender email [${defaultSender}]: `)
    ).trim();
    const senderEmail = senderInput || defaultSender;

    const defaultName = envMap.get("OUTREACH_SENDER_NAME") || "Alina";
    const nameInput = (
      await rl.question(`Sender display name [${defaultName}]: `)
    ).trim();
    const senderName = nameInput || defaultName;

    if (apolloKey) envMap.set("APOLLO_API_KEY", apolloKey);
    if (brevoKey) envMap.set("BREVO_API_KEY", brevoKey);
    envMap.set("BREVO_SENDER_EMAIL", senderEmail);
    envMap.set("OUTREACH_SENDER_NAME", senderName);

    const lines = Array.from(envMap.entries()).map(([k, v]) => `${k}=${v}`);
    fs.writeFileSync(ENV_PATH, lines.join("\n") + "\n", "utf-8");

    console.log(`\nSaved configuration to .env.local:`);
    console.log(`- APOLLO_API_KEY: ${envMap.get("APOLLO_API_KEY") ? "configured" : "missing"}`);
    console.log(`- BREVO_API_KEY: ${envMap.get("BREVO_API_KEY") ? "configured" : "missing"}`);
    console.log(`- BREVO_SENDER_EMAIL: ${senderEmail}`);
    console.log(`- OUTREACH_SENDER_NAME: ${senderName}`);
    console.log(`\nNext:`);
    console.log(`  1. Run dev server:   npm run dev`);
    console.log(`  2. Open Web Console: http://localhost:3000/outreach`);
    console.log(`  3. Or run via CLI:   npm run outreach -- --query "real estate companies in Delhi" --limit 5\n`);
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error("Setup failed:", err);
  process.exit(1);
});
