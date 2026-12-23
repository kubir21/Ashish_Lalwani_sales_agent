import nodemailer from "nodemailer";

export interface SendEmailInput {
  toEmail: string;
  toName: string;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  senderName: string;
  senderEmail: string;
  replyToEmail?: string;
}

export interface SendEmailResult {
  messageId?: string;
  transport: "gmail_webhook" | "gmail_api" | "gmail_smtp" | "brevo_api" | "brevo_smtp";
}

function sanitizeRecipientDisplayName(rawName: string): string {
  const cleaned = (rawName || "").replace(/["<>]/g, "").trim();
  if (!cleaned || /^(executive|there|unknown)$/i.test(cleaned)) {
    return "";
  }
  return cleaned;
}

function formatToHeader(toName: string, toEmail: string): string {
  const cleanName = sanitizeRecipientDisplayName(toName);
  return cleanName ? `"${cleanName}" <${toEmail}>` : toEmail;
}

function encodeMimeEmail(input: SendEmailInput, fromEmail: string): string {
  const boundary = `b_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const rawMime = [
    `From: "${input.senderName}" <${fromEmail}>`,
    `To: ${formatToHeader(input.toName, input.toEmail)}`,
    `Reply-To: ${input.replyToEmail || fromEmail}`,
    `Subject: =?UTF-8?B?${Buffer.from(input.subject, "utf-8").toString("base64")}?=`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(input.bodyText, "utf-8").toString("base64"),
    "",
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(input.bodyHtml, "utf-8").toString("base64"),
    "",
    `--${boundary}--`,
  ].join("\r\n");

  return Buffer.from(rawMime, "utf-8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Sends a single outreach email via the configured provider:
 * 1. Gmail REST API over HTTPS/443 (when GMAIL_CLIENT_ID + GMAIL_CLIENT_SECRET + GMAIL_REFRESH_TOKEN are set)
 * 2. Gmail SMTP (when EMAIL_PROVIDER=gmail or GMAIL_APP_PASSWORD is set)
 * 3. Brevo REST API (when BREVO_API_KEY is set)
 * 4. Generic / Brevo SMTP fallback (SMTP_HOST/SMTP_USER/SMTP_PASSWORD)
 */
// Names and addresses come from Apollo and request bodies: a line break would start a new mail header.
const oneLine = (value: string) => value.replace(/[\r\n]+/g, " ").trim();

export async function sendEmailViaProvider(raw: SendEmailInput): Promise<SendEmailResult> {
  const input: SendEmailInput = {
    ...raw,
    toEmail: oneLine(raw.toEmail),
    toName: oneLine(raw.toName || ""),
    senderName: oneLine(raw.senderName),
    senderEmail: oneLine(raw.senderEmail),
    replyToEmail: raw.replyToEmail && oneLine(raw.replyToEmail),
    subject: oneLine(raw.subject),
  };
  const provider = process.env.EMAIL_PROVIDER?.trim().toLowerCase();
  const gmailUser = (process.env.GMAIL_USER || input.senderEmail).trim();

  // 0. HTTPS/443 Apps Script Gmail Relay (bypasses Wi-Fi/ISP blocks on SMTP ports 587 & 465)
  const gmailWebhookUrl = process.env.GMAIL_WEBHOOK_URL?.trim();
  if (gmailWebhookUrl) {
    const res = await fetch(gmailWebhookUrl, {
      method: "POST",
      redirect: "follow",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        secret: process.env.GMAIL_WEBHOOK_SECRET?.trim() || "",
        expectedSender: gmailUser,
        senderName: input.senderName,
        toEmail: input.toEmail,
        toName: sanitizeRecipientDisplayName(input.toName),
        replyTo: input.replyToEmail || gmailUser,
        subject: input.subject,
        bodyText: input.bodyText,
        bodyHtml: input.bodyHtml,
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Gmail HTTPS relay failed (${res.status}): ${errText.slice(0, 200)}`);
    }

    const payload = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      sentFrom?: string;
    };
    if (payload.ok === false) {
      throw new Error(`Gmail HTTPS relay rejected send: ${payload.error || "unknown error"}`);
    }

    return {
      messageId: `https-relay-${Date.now()}`,
      transport: "gmail_webhook",
    };
  }

  const gmailClientId = process.env.GMAIL_CLIENT_ID?.trim();
  const gmailClientSecret = process.env.GMAIL_CLIENT_SECRET?.trim();
  const gmailRefreshToken = process.env.GMAIL_REFRESH_TOKEN?.trim();

  if (
    provider === "gmail_api" ||
    (gmailClientId && gmailClientSecret && gmailRefreshToken)
  ) {
    if (!gmailClientId || !gmailClientSecret || !gmailRefreshToken) {
      throw new Error(
        "Missing Gmail API OAuth credentials: set GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, and GMAIL_REFRESH_TOKEN"
      );
    }

    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: gmailClientId,
        client_secret: gmailClientSecret,
        refresh_token: gmailRefreshToken,
        grant_type: "refresh_token",
      }),
      signal: AbortSignal.timeout(15_000),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text().catch(() => "");
      throw new Error(`Gmail OAuth token refresh failed (${tokenRes.status}): ${errText}`);
    }

    const tokenData = (await tokenRes.json()) as { access_token?: string };
    if (!tokenData.access_token) {
      throw new Error("Gmail OAuth token refresh did not return access_token");
    }

    const raw = encodeMimeEmail(input, gmailUser);
    const sendRes = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!sendRes.ok) {
      const errText = await sendRes.text().catch(() => "");
      throw new Error(`Gmail API send failed (${sendRes.status}): ${errText}`);
    }

    const sendData = (await sendRes.json().catch(() => ({}))) as { id?: string };
    return {
      messageId: sendData.id,
      transport: "gmail_api",
    };
  }
  const gmailAppPassword = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "").trim();

  if (provider === "gmail" || gmailAppPassword) {
    if (!gmailUser || !gmailAppPassword) {
      throw new Error(
        "Missing Gmail credentials: set GMAIL_USER and GMAIL_APP_PASSWORD in .env.local"
      );
    }

    const transporter = nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 587,
      secure: false,
      auth: {
        user: gmailUser,
        pass: gmailAppPassword,
      },
    });

    const info = await transporter.sendMail({
      from: `"${input.senderName}" <${gmailUser}>`,
      to: formatToHeader(input.toName, input.toEmail),
      replyTo: input.replyToEmail || gmailUser,
      subject: input.subject,
      text: input.bodyText,
      html: input.bodyHtml,
    });

    return {
      messageId: info.messageId,
      transport: "gmail_smtp",
    };
  }

  const brevoApiKey = process.env.BREVO_API_KEY?.trim();

  if (brevoApiKey && provider !== "smtp") {
    const res = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: {
        accept: "application/json",
        "api-key": brevoApiKey,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sender: { name: input.senderName, email: input.senderEmail },
        to: [{ email: input.toEmail, name: input.toName }],
        ...(input.replyToEmail
          ? { replyTo: { email: input.replyToEmail, name: input.senderName } }
          : {}),
        subject: input.subject,
        textContent: input.bodyText,
        htmlContent: input.bodyHtml,
      }),
      signal: AbortSignal.timeout(20_000),
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => null);
      throw new Error(
        `Brevo API error (${res.status}): ${errData?.message || res.statusText}`
      );
    }

    const data = await res.json().catch(() => ({}));
    return {
      messageId: data?.messageId,
      transport: "brevo_api",
    };
  }

  const smtpHost = process.env.SMTP_HOST?.trim() || "smtp-relay.brevo.com";
  const smtpPort = Number(process.env.SMTP_PORT || "587");
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPassword = process.env.SMTP_PASSWORD?.trim();

  if (!smtpUser || !smtpPassword) {
    throw new Error(
      "Missing email credentials: configure GMAIL_APP_PASSWORD or BREVO_API_KEY in .env.local"
    );
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    auth: {
      user: smtpUser,
      pass: smtpPassword,
    },
  });

  const info = await transporter.sendMail({
    from: `"${input.senderName}" <${input.senderEmail}>`,
    to: formatToHeader(input.toName, input.toEmail),
    replyTo: input.replyToEmail || input.senderEmail,
    subject: input.subject,
    text: input.bodyText,
    html: input.bodyHtml,
  });

  return {
    messageId: info.messageId,
    transport: "brevo_smtp",
  };
}

export const sendEmailViaBrevo = sendEmailViaProvider;
