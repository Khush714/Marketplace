import "server-only";

/**
 * Marketplace transactional email through Resend.
 *
 * Configuration is required for email OTP and customer order notifications.
 * Missing credentials fail closed rather than silently "sending". This module
 * never logs an address, OTP, subject, message body, or provider error text;
 * callers receive only a coarse failure class.
 */

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const TIMEOUT_MS = 6000;

export type EmailResult =
  | { ok: true; messageId: string | null }
  | { ok: false; errorClass: "not_configured" | "provider_rejected" | "network" };

function env(name: string): string {
  return String(process.env[name] ?? "").trim();
}

export function isEmailConfigured(): boolean {
  return Boolean(env("RESEND_API_KEY") && env("EMAIL_FROM"));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function sendEmail(input: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<EmailResult> {
  const apiKey = env("RESEND_API_KEY");
  const from = env("EMAIL_FROM");
  if (!apiKey || !from) return { ok: false, errorClass: "not_configured" };

  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: [input.to], subject: input.subject, text: input.text, html: input.html }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Consume the body without parsing/logging it: provider errors may echo PII.
    await response.arrayBuffer().catch(() => null);
    if (!response.ok) return { ok: false, errorClass: "provider_rejected" };
    const messageId = response.headers.get("x-message-id");
    return { ok: true, messageId: messageId && messageId.length <= 200 ? messageId : null };
  } catch {
    return { ok: false, errorClass: "network" };
  }
}

/** A six-digit Marketplace sign-in/identity code; the code is never logged. */
export function sendCustomerOtpEmail(to: string, code: string): Promise<EmailResult> {
  const text =
    `Your Marketplace verification code\n\n` +
    `Use this code to continue: ${code}\n\n` +
    `It expires in 10 minutes. If you did not request it, you can ignore this email.`;
  const html =
    `<p>Your Marketplace verification code</p>` +
    `<p style="font-size:24px;font-weight:700;letter-spacing:4px;">${escapeHtml(code)}</p>` +
    `<p>It expires in 10 minutes. If you did not request it, you can ignore this email.</p>`;
  return sendEmail({ to, subject: "Your Marketplace verification code", text, html });
}

export interface OrderEmailInput {
  to: string;
  orderCode: string;
  businessName: string;
  title: string;
  body: string;
}

/** Customer-facing order/status update. Copy is supplied by the notification layer. */
export function sendCustomerOrderEmail(input: OrderEmailInput): Promise<EmailResult> {
  const subject = `${input.businessName}: ${input.title} (Order ${input.orderCode})`;
  const text =
    `${input.title}\n\n` +
    `Order ${input.orderCode} from ${input.businessName}\n\n` +
    `${input.body}\n\n` +
    `You can also check updates in Savour Marketplace.`;
  const html =
    `<p><strong>${escapeHtml(input.title)}</strong></p>` +
    `<p>Order ${escapeHtml(input.orderCode)} from ${escapeHtml(input.businessName)}</p>` +
    `<p>${escapeHtml(input.body)}</p>` +
    `<p style="color:#666;font-size:12px;">You can also check updates in Savour Marketplace.</p>`;
  return sendEmail({ to: input.to, subject, text, html });
}
