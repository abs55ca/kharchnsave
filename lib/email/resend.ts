import "server-only";

/*
 * Emails to the shop owner (new orders, contact messages), sent with Resend's
 * HTTP API (https://resend.com/docs/api-reference/emails/send-email). Plain
 * text only, so nothing a customer types can turn into HTML.
 *
 * Server-only environment variables (set them on the host, e.g. Netlify →
 * Site configuration → Environment variables; never in the repository):
 *
 *   RESEND_API_KEY   the API key from Resend (secret)
 *   NOTIFY_EMAIL     where the emails go; comma-separated for several
 *   EMAIL_FROM       optional sender, e.g. "Kharch n Save <orders@kharchnsave.pk>"
 *                    on a domain verified in Resend. Default: Resend's test
 *                    sender, which can only send to the Resend account's own
 *                    email address.
 *   RESEND_API_URL   LOCAL TESTS ONLY: a stand-in for Resend on 127.0.0.1
 *                    (scripts/e2e-checkout-local.mjs). Any other value is ignored.
 *
 * Without RESEND_API_KEY and NOTIFY_EMAIL nothing is sent: orders still work,
 * and the contact form says it's unavailable.
 */

const API = "https://api.resend.com/emails";
const DEFAULT_FROM = "Kharch n Save <onboarding@resend.dev>";
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export type EmailConfig = { apiKey: string; from: string; to: string[]; apiUrl?: string };

// Only a stand-in on this machine can replace Resend (local tests).
const LOCAL_STAND_IN = /^http:\/\/127\.0\.0\.1:\d{2,5}\/[A-Za-z0-9/_-]*$/;

export function getEmailConfig(env: Record<string, string | undefined> = process.env): EmailConfig | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const to = (env.NOTIFY_EMAIL ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  if (!apiKey || to.length === 0 || to.some((e) => !EMAIL.test(e))) return null;
  const apiUrl = env.RESEND_API_URL?.trim();
  return { apiKey, from: env.EMAIL_FROM?.trim() || DEFAULT_FROM, to, ...(apiUrl && LOCAL_STAND_IN.test(apiUrl) ? { apiUrl } : {}) };
}

export function isEmail(value: string): boolean {
  return value.length <= 254 && EMAIL.test(value);
}

export type EmailMessage = {
  subject: string;
  text: string;
  /** Replies go here (e.g. the customer who wrote in). */
  replyTo?: string;
  /** The same key within 24 hours sends at most one email (a retry is harmless). */
  idempotencyKey?: string;
};

export type SendOutcome = { ok: true } | { ok: false; reason: "rejected" | "unavailable" };

export async function sendEmail(config: EmailConfig, message: EmailMessage, fetchImpl: typeof fetch = fetch): Promise<SendOutcome> {
  const body = JSON.stringify({
    from: config.from,
    to: config.to,
    subject: message.subject.replace(/[\r\n]+/g, " ").slice(0, 200),
    text: message.text,
    ...(message.replyTo ? { reply_to: message.replyTo } : {}),
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetchImpl(config.apiUrl ?? API, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.apiKey}`,
          "content-type": "application/json",
          ...(message.idempotencyKey ? { "idempotency-key": message.idempotencyKey.slice(0, 256) } : {}),
        },
        body,
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      });
      if (response.ok) return { ok: true };
      // Rate limited or Resend's own trouble: one more try. Anything else (bad key, unverified sender): give up.
      if (response.status !== 429 && response.status < 500) return { ok: false, reason: "rejected" };
    } catch {
      // Network error or timeout: one more try.
    }
  }
  return { ok: false, reason: "unavailable" };
}
