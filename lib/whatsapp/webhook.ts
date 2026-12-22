import { fromWaId } from "./phone";

/*
 * Reads Meta's webhook payload (object "whatsapp_business_account"). Only
 * changes for OUR business account and phone number are used; anything else
 * is ignored. Shapes: https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/components
 */

export type InboundMessage = {
  id: string;
  from: string;
  profileName: string | null;
  sentAt: string | null;
  kind: "text" | "button" | "other";
  text: string | null;
  /** Button id / payload (interactive button reply or template quick reply). */
  payload: string | null;
};

export type StatusUpdate = {
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  at: string | null;
  errorCode: string | null;
};

/**
 * withoutPhone: messages from people Meta identifies only by a business-scoped
 * user ID (WhatsApp usernames, from 2026) with no phone number. Orders are
 * matched by phone, so these can't be answered automatically; they are
 * counted (never stored) so staff know to look in WhatsApp itself.
 */
export type ParsedWebhook = { messages: InboundMessage[]; statuses: StatusUpdate[]; ignored: number; withoutPhone: number };

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 4096): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, max) : null);

function unixToIso(v: unknown): string | null {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
}

export function parseWebhook(payload: unknown, expected: { wabaId: string | null; phoneNumberId: string | null }): ParsedWebhook {
  const out: ParsedWebhook = { messages: [], statuses: [], ignored: 0, withoutPhone: 0 };
  const root = obj(payload);
  if (!root || root.object !== "whatsapp_business_account") return { ...out, ignored: 1 };

  for (const entry of arr(root.entry)) {
    const e = obj(entry);
    if (!e || (expected.wabaId && e.id !== expected.wabaId)) {
      out.ignored++;
      continue;
    }
    for (const change of arr(e.changes)) {
      const c = obj(change);
      const value = obj(c?.value);
      if (!c || c.field !== "messages" || !value) {
        out.ignored++;
        continue;
      }
      const metadata = obj(value.metadata);
      if (expected.phoneNumberId && metadata?.phone_number_id !== expected.phoneNumberId) {
        out.ignored++;
        continue;
      }
      const names = new Map<string, string>();
      for (const contact of arr(value.contacts)) {
        const k = obj(contact);
        const name = str(obj(k?.profile)?.name, 120);
        if (typeof k?.wa_id === "string" && name) names.set(k.wa_id, name);
      }
      for (const message of arr(value.messages)) {
        const m = obj(message);
        const id = str(m?.id, 200);
        const from = fromWaId(m?.from);
        if (!m || !id) {
          out.ignored++;
          continue;
        }
        if (!from) {
          out.withoutPhone++;
          continue;
        }
        const base = { id, from, profileName: names.get(m.from as string) ?? null, sentAt: unixToIso(m.timestamp) };
        const interactive = obj(m.interactive);
        const buttonReply = obj(interactive?.button_reply);
        if (m.type === "text") {
          out.messages.push({ ...base, kind: "text", text: str(obj(m.text)?.body), payload: null });
        } else if (m.type === "interactive" && buttonReply) {
          out.messages.push({ ...base, kind: "button", text: str(buttonReply.title, 40), payload: str(buttonReply.id, 256) });
        } else if (m.type === "button") {
          const b = obj(m.button);
          out.messages.push({ ...base, kind: "button", text: str(b?.text, 40), payload: str(b?.payload, 256) });
        } else {
          out.messages.push({ ...base, kind: "other", text: null, payload: null });
        }
      }
      for (const status of arr(value.statuses)) {
        const s = obj(status);
        const id = str(s?.id, 200);
        const st = s?.status;
        if (!s || !id || (st !== "sent" && st !== "delivered" && st !== "read" && st !== "failed")) {
          out.ignored++;
          continue;
        }
        const firstError = obj(arr(s.errors)[0]);
        const code = firstError?.code;
        out.statuses.push({ id, status: st, at: unixToIso(s.timestamp), errorCode: code === undefined || code === null ? null : String(code).slice(0, 40) });
      }
    }
  }
  return out;
}
