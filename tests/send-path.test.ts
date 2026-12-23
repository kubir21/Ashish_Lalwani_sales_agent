/** Send path through the real cron route and the real sheet script. */
import { LEADS, MONDAY_1PM, SUNDAY_1PM, coldStart, faults, mails, ping, reset, rows, setDailyTarget, statuses, tabs } from "./fakes";
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

beforeEach(reset);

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
    faults.claim = true;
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
    faults.mailTo = LEADS[0].email;
    await ping(MONDAY_1PM);
    assert.deepEqual(statuses(), ["FAILED"]);
    assert.equal(mails.length, 0);
  });

  it("moves on after a rejected address", async () => {
    faults.mailTo = LEADS[0].email;
    for (let i = 0; i < 3; i++) await ping(MONDAY_1PM);
    assert.equal(mails.length, 2);
    assert.deepEqual(statuses(), ["FAILED", "SENT", "SENT"]);
  });

  it("retries a failed address the next day", async () => {
    faults.mailTo = LEADS[0].email;
    await ping(MONDAY_1PM);
    faults.mailTo = "";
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
    faults.outdatedScript = true;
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
