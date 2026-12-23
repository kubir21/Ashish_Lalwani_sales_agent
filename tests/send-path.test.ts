/**
 * Send path through the real cron route and the real sheet script.
 * Apollo, mail and the spreadsheet are faked at the fetch boundary: nothing leaves this machine.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { beforeEach, describe, it, mock } from "node:test";

// Set before the app is imported: it picks its data folder at load time.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "outreach-test-"));
for (const key of Object.keys(process.env)) {
  if (/^(APOLLO|GEMINI|GMAIL|BREVO|SMTP|GSHEET|OUTREACH|CRON|SENDER|EMAIL_)/.test(key)) {
    delete process.env[key];
  }
}
Object.assign(process.env, {
  TEMP: tmp,
  TMP: tmp,
  TMPDIR: tmp,
  VERCEL: "1",
  CRON_SECRET: "test-secret",
  GSHEET_WEBHOOK_URL: "https://sheet.test/exec",
  APOLLO_API_KEY: "test",
  BREVO_API_KEY: "test",
});

// IST times in the week of the first Sunday queue.
const SUNDAY_1PM = "2026-12-27T13:00:00+05:30";
const MONDAY_1PM = "2026-12-28T13:00:00+05:30";

// ---- fake spreadsheet, running the real Apps Script ----------------------
type Cell = string | number;
let tabs: Record<string, ReturnType<typeof fakeTab>> = {};
let props: Record<string, string> = {};

function fakeTab() {
  const rows: Cell[][] = [];
  return {
    rows,
    getLastRow: () => rows.length,
    appendRow: (r: Cell[]) => rows.push([...r]),
    deleteRow: (n: number) => rows.splice(n - 1, 1),
    setFrozenRows() {},
    getRange(r: number, c: number, n = 1, w = 1) {
      const range = {
        getValues: () =>
          Array.from({ length: n }, (_, i) =>
            Array.from({ length: w }, (_, j) => rows[r - 1 + i]?.[c - 1 + j] ?? "")
          ),
        getValue: () => rows[r - 1]?.[c - 1] ?? "",
        setValue: (v: Cell) => {
          (rows[r - 1] ||= [])[c - 1] = v;
          return range;
        },
        setValues: (values: Cell[][]) => {
          values.forEach((line, i) =>
            line.forEach((v, j) => ((rows[r - 1 + i] ||= [])[c - 1 + j] = v))
          );
          return range;
        },
        setFontWeight: () => range,
        setBackground: () => range,
        setFontColor: () => range,
      };
      return range;
    },
  };
}

const spreadsheet = {
  getSheetByName: (name: string) => tabs[name],
  insertSheet: (name: string) => (tabs[name] = fakeTab()),
  getSheets: () => Object.values(tabs),
  getUrl: () => "https://sheet.test/view",
};
const script = vm.createContext({
  get Date() {
    return globalThis.Date; // follows the mocked clock
  },
  SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet },
  PropertiesService: {
    getDocumentProperties: () => ({
      getProperty: (k: string) => props[k] ?? null,
      setProperty: (k: string, v: string) => (props[k] = v),
    }),
  },
  LockService: { getDocumentLock: () => ({ waitLock() {}, releaseLock() {} }) },
  ContentService: {
    createTextOutput: (text: string) => ({ setMimeType: () => JSON.parse(text) }),
    MimeType: {},
  },
});
vm.runInContext(fs.readFileSync("scripts/google-apps-script.js", "utf-8"), script);
const gas = script as unknown as {
  doGet(e: unknown): Record<string, unknown>;
  doPost(e: unknown): Record<string, unknown>;
};

// ---- fake network ---------------------------------------------------------
const LEADS = ["Asha Rao", "Vikram Sethi", "Neha Kapoor", "Rohan Mehta"].map((name, i) => ({
  id: `p${i}`,
  name,
  first_name: name.split(" ")[0],
  last_name: name.split(" ")[1],
  title: "Director",
  seniority: "director",
  email: `${name.toLowerCase().replace(" ", ".")}@company${i}.example`,
  email_status: "verified",
  city: "Delhi",
  country: "India",
  organization: { name: `Company ${i} Realty` },
}));

interface Mail {
  to: string;
  subject: string;
  text: string;
}
let mails: Mail[] = [];
let failClaim = false;
let failMailTo = "";
let outdatedScript = false;

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : {};

  if (url.host === "sheet.test") {
    if (init?.method !== "POST") {
      const state = gas.doGet({ parameter: Object.fromEntries(url.searchParams) });
      if (outdatedScript) {
        delete state.queuedCount;
        delete state.nextQueued;
      }
      return Response.json(state);
    }
    if (failClaim && body.action === "claim_email") return new Response("down", { status: 500 });
    return Response.json(gas.doPost({ postData: { contents: JSON.stringify(body) } }));
  }
  if (url.pathname.endsWith("/mixed_people/api_search")) {
    return Response.json({ people: body.page === 1 ? LEADS : [] });
  }
  if (url.pathname.endsWith("/people/bulk_match")) {
    return Response.json({
      matches: body.details.map((d: { id: string }) => LEADS.find((l) => l.id === d.id)),
    });
  }
  if (url.host === "api.brevo.com") {
    if (body.to[0].email === failMailTo) {
      return Response.json({ message: "rejected" }, { status: 400 });
    }
    mails.push({ to: body.to[0].email, subject: body.subject, text: body.textContent });
    return Response.json({ messageId: "m" });
  }
  throw new Error(`Unfaked network call: ${url.host}${url.pathname}`);
}) as typeof fetch;

// ---- helpers --------------------------------------------------------------
/** A fresh Vercel instance: no local files, no cached sheet state. */
async function coldStart() {
  fs.rmSync(path.join(tmp, "ashish_outreach_data"), { recursive: true, force: true });
  (await import("../src/lib/outreach/gsheet")).invalidateSheetCache();
}

async function ping(at: string) {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: new Date(at) });
  (await import("../src/lib/outreach/gsheet")).invalidateSheetCache();
  const { GET } = await import("../src/app/api/outreach/cron/route");
  const req = new Request("https://app.test/api/outreach/cron", {
    headers: { authorization: "Bearer test-secret" },
  });
  const res = await GET(req as never);
  assert.equal(res.status, 200);
  return res.json();
}

function setDailyTarget(n: number) {
  gas.doPost({
    postData: {
      contents: JSON.stringify({
        action: "set_config",
        config: {
          targetQueries: ["real estate companies in Delhi"],
          dailyTargetMin: n,
          dailyTargetMax: n,
        },
      }),
    },
  });
}

/** Active_Outreach data rows. Columns: 1 status, 7 email, 13 draft. */
const rows = () => (tabs.Active_Outreach?.rows.slice(1) ?? []).filter((r) => r[7]);
const statuses = () => rows().map((r) => r[1]);

beforeEach(async () => {
  tabs = {};
  props = {};
  mails = [];
  failClaim = false;
  failMailTo = "";
  outdatedScript = false;
  await coldStart();
  setDailyTarget(10);
});

describe("weekday tick", () => {
  it("sends one mail and records it as SENT", async () => {
    await ping(MONDAY_1PM);
    assert.equal(mails.length, 1);
    assert.deepEqual(statuses(), ["SENT"]);
    assert.equal(rows()[0][7], mails[0].to);
  });

  it("never mails the same person twice across ticks", async () => {
    for (let i = 0; i < 6; i++) await ping(MONDAY_1PM);
    assert.equal(mails.length, LEADS.length);
    assert.equal(new Set(mails.map((m) => m.to)).size, LEADS.length);
  });

  it("sends a lead once when two ticks race", async () => {
    await Promise.all([ping(MONDAY_1PM), ping(MONDAY_1PM)]);
    assert.equal(new Set(mails.map((m) => m.to)).size, mails.length);
    assert.equal(rows().length, mails.length);
  });

  it("sends nothing when the claim call fails", async () => {
    failClaim = true;
    await ping(MONDAY_1PM);
    assert.equal(mails.length, 0);
  });

  it("never mails an opted-out address", async () => {
    tabs.Suppression_Manual.appendRow([LEADS[0].email]);
    for (let i = 0; i < 6; i++) await ping(MONDAY_1PM);
    assert.equal(mails.length, LEADS.length - 1);
    assert.ok(!mails.some((m) => m.to === LEADS[0].email));
  });

  it("stops at the daily target", async () => {
    setDailyTarget(2);
    for (let i = 0; i < 4; i++) await ping(MONDAY_1PM);
    assert.equal(mails.length, 2);
  });

  it("marks a rejected send FAILED", async () => {
    failMailTo = LEADS[0].email;
    await ping(MONDAY_1PM);
    assert.deepEqual(statuses(), ["FAILED"]);
    assert.equal(mails.length, 0);
  });

  it("moves on after a rejected address", async () => {
    failMailTo = LEADS[0].email;
    for (let i = 0; i < 3; i++) await ping(MONDAY_1PM);
    assert.equal(mails.length, 2);
    assert.deepEqual(statuses(), ["FAILED", "SENT", "SENT"]);
  });

  it("retries a failed address the next day", async () => {
    failMailTo = LEADS[0].email;
    await ping(MONDAY_1PM);
    failMailTo = "";
    await ping("2026-12-29T13:00:00+05:30");
    assert.equal(mails[0].to, LEADS[0].email);
    assert.deepEqual(statuses(), ["SENT"]);
  });

  it("sends only inside 12:00 to 17:00 IST", async () => {
    await ping("2026-12-28T11:59:00+05:30");
    await ping("2026-12-28T17:00:00+05:30");
    assert.equal(mails.length, 0);
    await ping("2026-12-28T12:00:00+05:30");
    await ping("2026-12-28T16:59:00+05:30");
    assert.equal(mails.length, 2);
  });
});

describe("Sunday queue", () => {
  it("queues with a draft and sends nothing", async () => {
    await ping(SUNDAY_1PM);
    assert.equal(mails.length, 0);
    assert.deepEqual(statuses(), ["QUEUED"]);
    const draft = JSON.parse(String(rows()[0][13]));
    assert.ok(draft.t.length > 0 && draft.h.length > 0);
  });

  it("stops queuing at the daily target", async () => {
    setDailyTarget(2);
    for (let i = 0; i < 4; i++) await ping(SUNDAY_1PM);
    assert.deepEqual(statuses(), ["QUEUED", "QUEUED"]);
    assert.equal(mails.length, 0);
  });

  it("queues nothing with an outdated sheet script", async () => {
    outdatedScript = true;
    await ping(SUNDAY_1PM);
    assert.equal(rows().length, 0);
    assert.equal(mails.length, 0);
  });

  it("Monday sends the saved draft plus one fresh mail", async () => {
    await ping(SUNDAY_1PM);
    const [queued] = rows();
    const saved = { to: queued[7], subject: queued[10], text: JSON.parse(String(queued[13])).t };
    await coldStart();
    await ping(MONDAY_1PM);
    assert.equal(mails.length, 2);
    assert.deepEqual(mails[0], saved);
    assert.notEqual(mails[1].to, saved.to);
    assert.deepEqual(statuses(), ["SENT", "SENT"]);
  });

  it("Monday sends the queue on top of the fresh target", async () => {
    setDailyTarget(2);
    await ping(SUNDAY_1PM);
    await ping(SUNDAY_1PM);
    await coldStart();
    for (let i = 0; i < 5; i++) await ping(MONDAY_1PM);
    assert.equal(mails.length, 4);
    assert.equal(new Set(mails.map((m) => m.to)).size, 4);
    assert.ok(!statuses().includes("QUEUED"));
  });
});
