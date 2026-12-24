/**
 * Fake Apollo, mail and spreadsheet (running the real Apps Script). Nothing leaves this machine.
 */
import { tmp } from "./isolate";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { mock } from "node:test";

Object.assign(process.env, {
  CRON_SECRET: "test-secret",
  GSHEET_WEBHOOK_URL: "https://sheet.test/exec",
  APOLLO_API_KEY: "test",
  BREVO_API_KEY: "test",
});

// IST times in the week of the first Sunday queue.
export const SUNDAY_1PM = "2026-12-27T13:00:00+05:30";
export const MONDAY_1PM = "2026-12-28T13:00:00+05:30";

// ---- fake spreadsheet, running the real Apps Script ----------------------
type Cell = string | number;
export let tabs: Record<string, ReturnType<typeof fakeTab>> = {};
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
        clearContent: () => {
          rows.splice(r - 1, n);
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
    getScriptProperties: () => ({ getProperty: (k: string) => (k === "CRON_SECRET" ? "test-secret" : null) }),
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
export const gas = script as unknown as {
  doGet(e: unknown): Record<string, unknown>;
  doPost(e: unknown): Record<string, unknown>;
};

// ---- fake network ---------------------------------------------------------
export const LEADS = ["Asha Rao", "Vikram Sethi", "Neha Kapoor", "Rohan Mehta"].map((name, i) => ({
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

/** People Apollo returns. Full-day tests swap in a bigger pool. */
let pool = LEADS;
export function setLeadPool(n: number) {
  pool = Array.from({ length: n }, (_, i) => ({
    ...LEADS[i % LEADS.length],
    id: `big${i}`,
    email: LEADS[i % LEADS.length].email.replace(/@.*/, `@big${i}.example`),
    organization: { name: `Big ${i} Realty` },
  }));
}

interface Mail {
  to: string;
  subject: string;
  text: string;
}
export let mails: Mail[] = [];
export const faults = { claim: false, mailTo: "", outdatedScript: false, oldScript: false };
export let apolloCalls = 0;
export const asApp = (body: object) =>
  gas.doPost({ postData: { contents: JSON.stringify({ secret: "test-secret", ...body }) } });

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : {};

  if (url.host === "sheet.test") {
    // A script from before the secret check: open GET, no "state" action.
    const oldGet = faults.oldScript && init?.method !== "POST";
    if (faults.oldScript && body.action === "state") {
      return Response.json({ ok: false, error: "Unknown action: state" });
    }
    if (faults.claim && body.action === "claim_email") return new Response("down", { status: 500 });
    const reply = oldGet
      ? asApp({ action: "state", ...Object.fromEntries(url.searchParams) })
      : init?.method === "POST"
        ? gas.doPost({ postData: { contents: String(init.body) } })
        : gas.doGet({});
    if (faults.outdatedScript) {
      delete reply.queuedCount;
      delete reply.nextQueued;
    }
    return Response.json(reply);
  }
  if (url.pathname.endsWith("/mixed_people/api_search")) {
    apolloCalls++;
    return Response.json({ people: body.page === 1 ? pool : [] });
  }
  if (url.pathname.endsWith("/people/bulk_match")) {
    return Response.json({
      matches: body.details.map((d: { id: string }) => pool.find((l) => l.id === d.id)),
    });
  }
  if (url.host === "api.brevo.com") {
    if (body.to[0].email === faults.mailTo) {
      return Response.json({ message: "rejected" }, { status: 400 });
    }
    mails.push({ to: body.to[0].email, subject: body.subject, text: body.textContent });
    return Response.json({ messageId: "m" });
  }
  throw new Error(`Unfaked network call: ${url.host}${url.pathname}`);
}) as typeof fetch;

// ---- helpers --------------------------------------------------------------
/** A fresh Vercel instance: no local files, no cached sheet state. */
export async function coldStart() {
  fs.rmSync(path.join(tmp, "ashish_outreach_data"), { recursive: true, force: true });
  (await import("../src/lib/outreach/gsheet")).invalidateSheetCache();
}

export async function ping(at: string) {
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

export function setDailyTarget(n: number) {
  asApp({
    action: "set_config",
    config: { targetQueries: ["real estate companies in Delhi"], dailyTargetMin: n, dailyTargetMax: n },
  });
}

/** Active_Outreach data rows. Columns: 1 status, 7 email, 13 draft. */
export const rows = () => (tabs.Active_Outreach?.rows.slice(1) ?? []).filter((r) => r[7]);
export const statuses = () => rows().map((r) => r[1]);

export async function reset() {
  tabs = {};
  props = {};
  mails = [];
  Object.assign(faults, { claim: false, mailTo: "", outdatedScript: false, oldScript: false });
  apolloCalls = 0;
  pool = LEADS;
  await coldStart();
  setDailyTarget(4); // low enough that a 1 PM ping is on pace after one mail
}

