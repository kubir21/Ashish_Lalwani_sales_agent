import { NextRequest } from "next/server";
import { runOneStepOutreach } from "@/lib/outreach/pipeline";
import type { OutreachStreamEvent } from "@/lib/outreach/types";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const accessKey = process.env.OUTREACH_ACCESS_KEY?.trim();
  if (accessKey) {
    const provided = req.headers.get("x-outreach-key")?.trim();
    if (provided !== accessKey) {
      return Response.json({ error: "Unauthorized outreach access." }, { status: 401 });
    }
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query) {
    return Response.json({ error: "Target prompt (query) is required." }, { status: 400 });
  }

  const limit = typeof body.limit === "number" ? body.limit : Number(body.limit) || 10;
  const senderName = typeof body.senderName === "string" ? body.senderName : undefined;
  const senderEmail = typeof body.senderEmail === "string" ? body.senderEmail : undefined;
  const replyToEmail = typeof body.replyToEmail === "string" ? body.replyToEmail : undefined;
  const testEmailOverride =
    typeof body.testEmailOverride === "string" ? body.testEmailOverride : undefined;
  const dryRun = Boolean(body.dryRun);
  const forceSendNow = Boolean(body.forceSendNow);
  const queueOnly = Boolean(body.queueOnly);
  const revealPersonalEmails =
    body.revealPersonalEmails === undefined ? true : Boolean(body.revealPersonalEmails);

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (event: OutreachStreamEvent) => {
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };

      try {
        await runOneStepOutreach({
          query,
          limit,
          senderName,
          senderEmail,
          replyToEmail,
          testEmailOverride,
          dryRun,
          forceSendNow,
          queueOnly,
          revealPersonalEmails,
          onEvent: sendEvent,
        });
      } catch (err) {
        sendEvent({
          type: "error",
          message: err instanceof Error ? err.message : "Outreach pipeline failed.",
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}
