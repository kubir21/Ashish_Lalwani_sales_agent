/** Every API route, the sheet script, and the bugs found by reading them. */
import { MONDAY_1PM, SUNDAY_1PM, apolloCalls, asApp, coldStart, faults, gas, mails, ping, reset, rows, statuses, tabs } from "./fakes";
import assert from "node:assert/strict";
import { beforeEach, describe, it, mock } from "node:test";
import { NextRequest } from "next/server";

beforeEach(reset);

const ROUTES = {
  cron: ["GET"],
  gsheet: ["GET", "POST"],
  history: ["GET"],
  run: ["POST"],
  summary: ["POST"],
  targets: ["GET", "POST"],
} as const;
const KEY = { "x-outreach-key": "test-key" };

async function call(route: string, method: string, headers: Record<string, string>, body?: string) {
  process.env.OUTREACH_ACCESS_KEY = "test-key";
  const mod = await import(`../src/app/api/outreach/${route}/route`);
  const req = new NextRequest(`https://app.test/api/outreach/${route}`, { method, headers, body });
  return mod[method](req) as Promise<Response>;
}
const post = asApp;
const state = (dateKey: string) => asApp({ action: "state", dateKey });
const row = (email: string, extra: object = {}) => ({ email, sentDateIst: "2026-12-28 13:00", ...extra });

describe("routes", () => {
  it("return 401 with no key and with a wrong key", async () => {
    for (const [route, methods] of Object.entries(ROUTES)) {
      for (const method of methods) {
        assert.equal((await call(route, method, {})).status, 401, `${method} ${route}`);
        assert.equal((await call(route, method, { "x-outreach-key": "wrong" })).status, 401);
      }
    }
    assert.equal(mails.length, 0);
  });

  it("return 400 for bad JSON and a missing query", async () => {
    assert.equal((await call("run", "POST", KEY, "{")).status, 400);
    assert.equal((await call("run", "POST", KEY, "{}")).status, 400);
    assert.equal((await call("targets", "POST", KEY, "{")).status, 400);
    assert.equal((await call("gsheet", "POST", KEY, '{"action":"nope"}')).status, 400);
    assert.equal((await call("run", "POST", KEY, "null")).status, 400);
  });

  it("show the Sunday queue count to the dashboard", async () => {
    await ping(SUNDAY_1PM);
    await coldStart();
    const data = await (await call("history", "GET", KEY)).json();
    assert.equal(data.queuedCount, 1);
  });

  it("Sync Sheet never overwrites a row already on the sheet", async () => {
    await ping(MONDAY_1PM);
    const before = [...rows()[0]];
    const res = await call("gsheet", "POST", KEY, '{"action":"sync_now"}');
    assert.equal((await res.json()).syncRes.synced, true);
    assert.deepEqual(rows(), [before]);
  });

  it("save targets to the sheet", async () => {
    const body = JSON.stringify({ targetQueries: ["hotels in Dubai"], dailyTargetMin: 5, dailyTargetMax: 5 });
    assert.equal((await call("targets", "POST", KEY, body)).status, 200);
    await coldStart();
    const data = await (await call("targets", "GET", KEY)).json();
    assert.deepEqual((state("").config as { targetQueries: string[] }).targetQueries, ["hotels in Dubai"]);
    assert.ok(data.config);
  });

  it("a dry run sends no mail and writes no row", async () => {
    mock.timers.reset();
    const body = JSON.stringify({ query: "real estate companies in Delhi", limit: 2, dryRun: true });
    const res = await call("run", "POST", KEY, body);
    const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(!events.some((e) => e.type === "error"), JSON.stringify(events));
    assert.equal(mails.length, 0);
    assert.equal(rows().length, 0);
  });

  it("sends a lead queued from the dashboard after a cold start", async () => {
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-28T18:00:00+05:30") });
    const body = JSON.stringify({ query: "real estate companies in Delhi", limit: 1 });
    await (await call("run", "POST", KEY, body)).text();
    assert.deepEqual(statuses(), ["QUEUED"]);
    assert.equal(mails.length, 0);
    const queued = rows()[0][7];
    await coldStart();
    await ping("2026-12-29T13:00:00+05:30");
    assert.equal(mails[0].to, queued);
  });

  it("Rotate Now clears the tab and keeps contacted people suppressed", async () => {
    await ping(MONDAY_1PM);
    await call("gsheet", "POST", KEY, '{"action":"rotate_now"}');
    assert.equal(rows().length, 0);
    assert.equal((state("2026-12-28").knownEmails as string[]).length, 1);
  });
});

describe("sheet script", () => {
  it("refuses every request without the secret", () => {
    post({ action: "upsert_rows", rows: [row("a@example.com")] });
    const asStranger = (body: object) => gas.doPost({ postData: { contents: JSON.stringify(body) } });
    for (const secret of [undefined, "", "wrong"]) {
      for (const action of ["state", "upsert_rows", "rotate_30_days", "set_config", "claim_email"]) {
        const reply = asStranger({ action, secret, row: row("b@example.com"), rows: [row("b@example.com")] });
        assert.deepEqual(reply, { ok: false, error: "Unauthorized" }, action);
      }
    }
    assert.deepEqual(gas.doGet({}), { ok: false, error: "Unauthorized" });
    assert.deepEqual(rows().map((r) => r[7]), ["a@example.com"]);
  });

  it("keeps sending until the new script is pasted", async () => {
    faults.oldScript = true;
    await ping(MONDAY_1PM);
    assert.equal(mails.length, 1);
  });

  it("spends no Apollo credits when the sheet refuses the app", async () => {
    process.env.CRON_SECRET = "changed";
    try {
      mock.timers.reset();
      const { runStatelessCloudSendTick } = await import("../src/lib/outreach/pipeline");
      const result = await runStatelessCloudSendTick(new Date(MONDAY_1PM));
      assert.equal(result.reason, "sheet_unavailable");
      assert.equal(apolloCalls, 0);
      assert.equal(mails.length, 0);
    } finally {
      process.env.CRON_SECRET = "test-secret";
    }
  });

  it("refuses a second claim and an opted-out address", () => {
    assert.equal(post({ action: "claim_email", row: row("a@example.com") }).claimed, true);
    assert.equal(post({ action: "claim_email", row: row("a@example.com") }).claimed, false);
    tabs.Suppression_Manual.appendRow(["b@example.com"]);
    assert.equal(post({ action: "claim_email", row: row("b@example.com") }).claimed, false);
  });

  it("counts a row stuck on SENDING toward the daily cap", () => {
    post({ action: "claim_email", row: row("a@example.com") });
    assert.equal(state("2026-12-28").sentTodayCount, 1);
  });

  it("stores formula-like text as plain text", () => {
    post({ action: "upsert_rows", rows: [row("a@example.com", { company: "=HYPERLINK(1)", contactName: "+1" })] });
    assert.equal(rows()[0][5], "'=HYPERLINK(1)");
    assert.equal(rows()[0][3], "'+1");
  });

  for (const mode of ["archive_and_clear", "hard_clear"]) {
    it(`keeps unsent queued rows through a reset (${mode})`, () => {
      post({ action: "upsert_rows", rows: [
        row("sent@example.com", { status: "SENT" }),
        row("wait@example.com", { status: "QUEUED", draft: '{"t":"x","h":"x"}' }),
      ] });
      post({ action: "rotate_30_days", mode });
      assert.deepEqual(rows().map((r) => r[7]), ["wait@example.com"]);
      assert.equal(state("2026-12-28").queuedCount, 1);
    });
  }
});
