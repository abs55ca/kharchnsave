import { fromUserId, fromWaId } from "./phone";

/*
 * Reads Meta's webhook payload (object "whatsapp_business_account"). Only
 * changes for OUR business account and phone number are used; anything else
 * is ignored. Shapes: https://developers.facebook.com/docs/whatsapp/cloud-api/webhooks/components
 */

export type InboundMessage = {
  id: string;
  /** The sender: their phone number (E.164) when WhatsApp shares it, otherwise their BSUID. */
  from: string;
  /** WhatsApp's business-scoped user ID for the sender, when given (also when the number is). */
  userId: string | null;
  /** The sender's WhatsApp username, when they have one. */
  username: string | null;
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

/** WhatsApp says a person's BSUID changed (a new number, or the number can no longer be shared). */
export type IdentityChange = { previousUserId: string; userId: string; phone: string | null };

/**
 * Messages come from a phone number, a business-scoped user ID (people with
 * a WhatsApp username may hide their number) or both. unidentified counts
 * messages with neither (never stored).
 */
export type ParsedWebhook = {
  messages: InboundMessage[];
  statuses: StatusUpdate[];
  identityChanges: IdentityChange[];
  ignored: number;
  unidentified: number;
};

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 4096): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, max) : null);

function unixToIso(v: unknown): string | null {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
}

export function parseWebhook(payload: unknown, expected: { wabaId: string | null; phoneNumberId: string | null }): ParsedWebhook {
  const out: ParsedWebhook = { messages: [], statuses: [], identityChanges: [], ignored: 0, unidentified: 0 };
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
      // Profiles by phone (wa_id) and by BSUID (user_id): either may be missing.
      const profiles = new Map<string, { name: string | null; username: string | null }>();
      for (const contact of arr(value.contacts)) {
        const k = obj(contact);
        const profile = obj(k?.profile);
        const p = { name: str(profile?.name, 120), username: str(profile?.username, 120) };
        if (typeof k?.wa_id === "string") profiles.set(`wa:${k.wa_id}`, p);
        if (typeof k?.user_id === "string") profiles.set(`id:${k.user_id}`, p);
      }
      for (const message of arr(value.messages)) {
        const m = obj(message);
        const id = str(m?.id, 200);
        if (!m || !id) {
          out.ignored++;
          continue;
        }
        if (m.type === "system") {
          // Not something the customer wrote. A changed BSUID keeps the conversation together.
          const sys = obj(m.system);
          const previousUserId = fromUserId(sys?.previous_user_id);
          const userId = fromUserId(sys?.user_id);
          if (previousUserId && userId) out.identityChanges.push({ previousUserId, userId, phone: fromWaId(sys?.wa_id) });
          else out.ignored++;
          continue;
        }
        const phone = fromWaId(m.from);
        const userId = fromUserId(m.from_user_id);
        const from = phone ?? userId;
        if (!from) {
          out.unidentified++;
          continue;
        }
        const profile = (phone ? profiles.get(`wa:${m.from}`) : undefined) ?? (userId ? profiles.get(`id:${userId}`) : undefined);
        const base = {
          id, from, userId, username: profile?.username ?? null, profileName: profile?.name ?? null, sentAt: unixToIso(m.timestamp),
        };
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
