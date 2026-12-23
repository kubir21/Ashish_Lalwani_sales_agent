/**
 * Dashboard on fake Apollo, mail and sheet, for clicking through by hand. Run after `npm run build`:
 *   npx tsx tests/preview-server.ts   (access key: test-key, GET /__fake shows mails and sheet rows)
 */
import { mails, reset, rows, tabs } from "./fakes";
import fs from "node:fs";
import http from "node:http";
import next from "next";

async function main() {
  // Next would load real keys from .env files. A variable that is already set, even empty, wins.
  for (const file of fs.readdirSync(".").filter((f) => f.startsWith(".env"))) {
    for (const [, key] of fs.readFileSync(file, "utf-8").matchAll(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=/gm)) {
      process.env[key] ??= "";
    }
  }
  process.env.OUTREACH_ACCESS_KEY = "test-key";
  process.env.NEXT_TELEMETRY_DISABLED = "1";
  await reset();

  const app = next({ dev: false });
  await app.prepare();
  const handle = app.getRequestHandler();
  http
    .createServer((req, res) => {
      if (req.url === "/__fake") {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({ mails, rows: rows(), suppressed: tabs.Suppression_Manual?.rows }));
      }
      return handle(req, res);
    })
    .listen(3100, "127.0.0.1", () => console.log("fake dashboard on http://127.0.0.1:3100/outreach"));
}
void main();
