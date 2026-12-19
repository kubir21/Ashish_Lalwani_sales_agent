import { timingSafeEqual } from "node:crypto";

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Fail-closed API guard. Accepts `Authorization: Bearer $CRON_SECRET` or
 * `x-outreach-key: $OUTREACH_ACCESS_KEY`. When neither secret is configured,
 * requests are denied in production and allowed only in local development.
 */
export function isAuthorized(req: { headers: Headers }): boolean {
  const cronSecret = process.env.CRON_SECRET?.trim();
  const accessKey = process.env.OUTREACH_ACCESS_KEY?.trim();

  if (!cronSecret && !accessKey) {
    return process.env.NODE_ENV !== "production";
  }

  const authHeader = req.headers.get("authorization")?.trim() ?? "";
  if (cronSecret && safeEqual(authHeader, `Bearer ${cronSecret}`)) return true;

  const keyHeader = req.headers.get("x-outreach-key")?.trim() ?? "";
  if (accessKey && safeEqual(keyHeader, accessKey)) return true;

  return false;
}

export const UNAUTHORIZED_BODY = { error: "Unauthorized outreach access." };
