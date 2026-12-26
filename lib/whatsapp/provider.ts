import { randomUUID } from "node:crypto";
import { recipientAllowed, type WhatsAppConfig } from "./config";
import type { Button } from "./messages";
import { isUserId, toWaId } from "./phone";

/*
 * Sending a WhatsApp message. Two providers share one interface:
 *   cloud  Meta's WhatsApp Cloud API (Graph API /<phone-number-id>/messages)
 *   mock   pretends to send (local work, tests); ids start with "mock."
 * Every outcome is classified so the worker knows whether to retry, give up
 * or ask staff to check (a timeout may or may not have sent the message).
 */

export type TemplateButton = { type: "quick_reply"; index: number; payload: string } | { type: "url"; index: number; text: string };

export type OutboundMessage =
  | { type: "text"; to: string; text: string }
  | { type: "buttons"; to: string; text: string; buttons: Button[] }
  | { type: "template"; to: string; name: string; language: string; bodyParams: string[]; buttons?: TemplateButton[] };

export type SendOutcome =
  | { ok: true; id: string }
  | {
      ok: false;
      /** retry: temporary; fatal: won't work as is; window: outside the 24-hour window; uncertain: may have been sent. */
      kind: "retry" | "fatal" | "window" | "uncertain";
      code: string;
      detail: string;
    };

export interface WhatsAppProvider {
  readonly name: "cloud" | "mock";
  send(message: OutboundMessage): Promise<SendOutcome>;
}

/**
 * The Graph API request body for a message. A phone number goes in "to"; a
 * business-scoped user ID (hidden number) goes in "recipient" and "to" is left
 * out, because Meta uses "to" whenever both are present.
 */
export function graphBody(m: OutboundMessage): Record<string, unknown> {
  const base = isUserId(m.to)
    ? { messaging_product: "whatsapp", recipient_type: "individual", recipient: m.to }
    : { messaging_product: "whatsapp", recipient_type: "individual", to: toWaId(m.to) };
  if (m.type === "text") return { ...base, type: "text", text: { body: m.text.slice(0, 4096), preview_url: false } };
  if (m.type === "buttons") {
    return {
      ...base,
      type: "interactive",
      interactive: {
        type: "button",
        body: { text: m.text.slice(0, 1024) },
        action: {
          buttons: m.buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) } })),
        },
      },
    };
  }
  const components: Record<string, unknown>[] = [];
  if (m.bodyParams.length) components.push({ type: "body", parameters: m.bodyParams.map((text) => ({ type: "text", text })) });
  for (const b of m.buttons ?? []) {
    components.push(
      b.type === "quick_reply"
        ? { type: "button", sub_type: "quick_reply", index: String(b.index), parameters: [{ type: "payload", payload: b.payload }] }
        : { type: "button", sub_type: "url", index: String(b.index), parameters: [{ type: "text", text: b.text }] },
    );
  }
  return { ...base, type: "template", template: { name: m.name, language: { code: m.language }, components } };
}

/** A readable copy of what was sent (stored for the inbox; never logged). */
export function describe(m: OutboundMessage): string {
  if (m.type === "text") return m.text;
  if (m.type === "buttons") return `${m.text}\n[${m.buttons.map((b) => b.title).join("] [")}]`;
  return `Template ${m.name} (${m.language}): ${m.bodyParams.map((p, i) => `{{${i + 1}}}=${p}`).join(" · ")}`;
}

// Meta error codes: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
const RETRY_CODES = new Set(["1", "2", "4", "17", "341", "80007", "130429", "131000", "131016", "131048", "131056", "133004"]);
const WINDOW_CODES = new Set(["131047"]);

/** What the common errors mean for the owner (Meta's own text can echo message content, so it is never kept). */
const EXPLAIN: Record<string, string> = {
  "131030": "this number isn't on the test number's recipient list in Meta (WhatsApp → API Setup → To)",
  "190": "the access token has expired or is wrong (temporary tokens last about 24 hours; use a System User token)",
  "10": "the access token lacks the WhatsApp permissions",
  "200": "the access token lacks the WhatsApp permissions",
  "100": "Meta refused a value (check WHATSAPP_PHONE_NUMBER_ID and the template settings)",
  "131008": "a required value is missing",
  "131009": "a value isn't valid",
  "131026": "the message couldn't be delivered (not a WhatsApp number, or an old app version)",
  "131031": "the WhatsApp Business Account is locked",
  "131042": "there's a payment problem on the WhatsApp Business Account",
  "131047": "more than 24 hours since this person last wrote",
  "131051": "unsupported message type",
  "131062": "WhatsApp doesn't accept this message for a customer whose number is hidden",
  "132000": "the number of template variables doesn't match the approved template",
  "132001": "no approved template with this name and language (check the name and WHATSAPP_TEMPLATE_LOCALE)",
  "132005": "the filled-in template text is too long",
  "132007": "the template text breaks WhatsApp's rules",
  "132012": "a template variable has the wrong format",
  "132015": "the template is paused (low quality)",
  "132016": "the template is disabled",
  "133010": "the phone number isn't registered with the Cloud API",
  "368": "the account is temporarily blocked for policy violations",
};

export function classifyGraphError(status: number, body: unknown): Extract<SendOutcome, { ok: false }> {
  const error = (body as { error?: { code?: unknown; error_subcode?: unknown; message?: unknown } } | null)?.error;
  const code = error?.code === undefined ? `http_${status}` : String(error.code);
  // Meta's message text can echo parameters; keep only the code.
  const detail = `WhatsApp error ${code}${status ? ` (HTTP ${status})` : ""}${EXPLAIN[code] ? `: ${EXPLAIN[code]}` : ""}`;
  if (WINDOW_CODES.has(code)) return { ok: false, kind: "window", code, detail };
  if (RETRY_CODES.has(code) || status === 429 || status >= 500) return { ok: false, kind: "retry", code, detail };
  return { ok: false, kind: "fatal", code, detail };
}

export type CloudOptions = {
  baseUrl: string;
  version: string;
  phoneNumberId: string;
  accessToken: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

const CONNECT_FAILED = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|certificate/i;

export function cloudProvider(o: CloudOptions): WhatsAppProvider {
  const fetchImpl = o.fetchImpl ?? fetch;
  return {
    name: "cloud",
    async send(message) {
      let response: Response;
      try {
        response = await fetchImpl(`${o.baseUrl}/${o.version}/${o.phoneNumberId}/messages`, {
          method: "POST",
          headers: { authorization: `Bearer ${o.accessToken}`, "content-type": "application/json" },
          body: JSON.stringify(graphBody(message)),
          signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
          cache: "no-store",
        });
      } catch (error) {
        const cause = (error as { cause?: { code?: string; message?: string } }).cause;
        const text = `${cause?.code ?? ""} ${cause?.message ?? ""} ${(error as Error).message ?? ""}`;
        // Never connected: certainly not sent. Anything else (timeout, reset): maybe sent.
        if (CONNECT_FAILED.test(text)) return { ok: false, kind: "retry", code: "network", detail: "Couldn't reach WhatsApp" };
        return { ok: false, kind: "uncertain", code: "timeout", detail: "No answer from WhatsApp; it may or may not have been sent" };
      }
      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      const id = (body as { messages?: { id?: unknown }[] } | null)?.messages?.[0]?.id;
      if (response.ok && typeof id === "string" && id) return { ok: true, id };
      if (response.ok) return { ok: false, kind: "uncertain", code: "no_id", detail: "WhatsApp answered without a message id" };
      return classifyGraphError(response.status, body);
    },
  };
}

/** Pretends to send. What it "sent" is kept in memory for tests (and nowhere else). */
export function mockProvider(log: OutboundMessage[] = []): WhatsAppProvider & { log: OutboundMessage[] } {
  return {
    name: "mock",
    log,
    async send(message) {
      log.push(message);
      return { ok: true, id: `mock.${randomUUID()}` };
    },
  };
}

/** A second check, at the last step: while testing, nothing leaves for a number that isn't a test phone. */
export function guardRecipients(inner: WhatsAppProvider, config: Pick<WhatsAppConfig, "recipients">): WhatsAppProvider {
  return {
    name: inner.name,
    send: async (message) =>
      recipientAllowed(config, message.to)
        ? inner.send(message)
        : { ok: false, kind: "fatal", code: "not_test_recipient", detail: "Not a test recipient (WHATSAPP_TEST_RECIPIENTS)" },
  };
}
