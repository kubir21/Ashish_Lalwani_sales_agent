/** Hostile input: from Apollo records, from the model and from a request body. */
import "./isolate";
import assert from "node:assert/strict";
import { test } from "node:test";
import { validateDraftQuality } from "../src/lib/outreach/backupTemplates";
import { sendEmailViaProvider } from "../src/lib/outreach/mailer";
import type { OutreachContact } from "../src/lib/outreach/types";

const contact = { firstName: "Asha", fullName: "Asha Rao" } as OutreachContact;
const body = (extra: string) =>
  `Hi Asha,\n\n${"I advise families on Dubai property with straight numbers. ".repeat(7)}${extra}`;

test("a model draft cannot carry someone else's link or address", () => {
  const ok = (extra: string) => validateDraftQuality({ subject: "Quick intro for you", bodyText: body(extra) }, contact);
  assert.equal(ok("See ashishlalwani.com for briefs."), true);
  for (const bad of ["Visit https://evil.example/x", "Visit www.evil.net", "Go to evil-offers.com", "Mail pay@evil.io"]) {
    assert.equal(ok(bad), false, bad);
  }
});

test("line breaks in names and addresses cannot add mail headers", async () => {
  Object.assign(process.env, {
    GMAIL_CLIENT_ID: "x",
    GMAIL_CLIENT_SECRET: "x",
    GMAIL_REFRESH_TOKEN: "x",
    GMAIL_USER: "a@example.com",
  });
  let raw = "";
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (String(url).includes("oauth2")) return Response.json({ access_token: "t" });
    raw = Buffer.from(JSON.parse(String(init!.body)).raw, "base64url").toString();
    return Response.json({ id: "1" });
  }) as typeof fetch;
  const inject = "\r\nBcc: spy@evil.example";
  await sendEmailViaProvider({
    toEmail: `b@example.com${inject}`,
    toName: `Bee${inject}`,
    senderName: `Alina${inject}`,
    senderEmail: "a@example.com",
    replyToEmail: `a@example.com${inject}`,
    subject: `Hello${inject}`,
    bodyText: "x",
    bodyHtml: "<p>x</p>",
  });
  assert.ok(raw.includes("To: "));
  assert.ok(!/^Bcc:/im.test(raw), raw.slice(0, 300));
});
