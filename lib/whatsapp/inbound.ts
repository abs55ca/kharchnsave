import type { OrderBody } from "@/lib/checkout/server";
import type { WhatsAppConfig } from "./config";
import type { DraftView, WhatsAppDb } from "./db";
import { orderReference } from "./links";
import { COPY, confirmResult, menu, placedFromWhatsApp, type Composed } from "./messages";
import { draftCheckoutKey, tokenHash } from "./signature";
import { parseWebhook, type InboundMessage } from "./webhook";

/*
 * What happens when a customer writes. Every message is recorded first
 * (Meta's retries are recognised by message id), then:
 *   STOP / START           opt out (cancels queued updates) / back in
 *   a button               confirm an order, accept a quote, ask for a person…
 *   an order reference     the status, only if the sender's number is the
 *                          order's number; otherwise the same neutral answer
 *   anything else          a short menu, at most once per half hour
 * Automatic replies pause while staff have taken the conversation over, or
 * when switched off in /admin/whatsapp. Replies are queued (never sent
 * from here) with a key per inbound message, so each gets at most one.
 */

const STOP = /^(stop|unsubscribe|stop all|band karo|band)$/i;
const START = /^(start|subscribe|unstop)$/i;
const REFERENCE = /\bKO[-\s]?(\d{4,12})\b/i;

export type InboundDeps = { db: WhatsAppDb; config: WhatsAppConfig; now?: () => number };

const reply = (deps: InboundDeps, m: InboundMessage, c: Composed, orderId: string | null = null, key = `in:${m.id}`) =>
  deps.db.enqueueReply(m.from, key, { type: "text", text: c.text, ...(c.buttons ? { buttons: c.buttons } : {}) }, orderId);

export async function handleInbound(deps: InboundDeps, m: InboundMessage): Promise<string> {
  const recorded = await deps.db.recordInbound({
    phone: m.from,
    providerId: m.id,
    kind: m.kind,
    body: m.kind === "button" ? `[${m.text ?? "button"}]` : m.text,
    profileName: m.profileName,
    sentAt: m.sentAt,
  });
  if (recorded.duplicate) return "duplicate";
  const text = (m.text ?? "").trim();

  // Opting out and back in always works, even with automation paused.
  if (m.kind === "text" && STOP.test(text)) {
    await deps.db.setOptOut(m.from, true);
    await reply(deps, m, { text: COPY.stopped });
    return "opt_out";
  }
  if (m.kind === "text" && START.test(text)) {
    await deps.db.setOptOut(m.from, false);
    await reply(deps, m, { text: COPY.restarted });
    return "opt_in";
  }
  if (!deps.config.inbound) return "recorded";
  const automatic = recorded.auto_replies && !recorded.contact.takeover;

  if (m.kind === "button" && m.payload) {
    const p = m.payload;
    if (p.startsWith("c:")) {
      const r = await deps.db.confirmOrder(tokenHash(p.slice(2)), m.from);
      await reply(deps, m, confirmResult(r.result, r.order ?? null), r.order?.id ?? null);
      return `confirm:${r.result}`;
    }
    if (p.startsWith("a:")) return acceptQuote(deps, m, p.slice(2));
    if (p === "x" || p === "h") {
      await deps.db.requestHuman(m.from);
      if (automatic) await reply(deps, m, { text: COPY.handoff });
      return "handoff";
    }
    if (p === "t") {
      if (automatic) await reply(deps, m, { text: COPY.askReference });
      return "ask_reference";
    }
    if (p === "o") {
      await deps.db.requestHuman(m.from);
      if (automatic) await reply(deps, m, { text: COPY.placeOrder });
      return "place_order";
    }
  }
  if (!automatic) return "recorded";

  const match = REFERENCE.exec(text);
  const reference = match ? orderReference(`KO-${match[1]}`) : null;
  if (reference) {
    const found = await deps.db.lookupOrder(m.from, reference);
    if (found.result === "found") {
      // Composed at send time from the order as it is then.
      await deps.db.enqueueReply(m.from, `in:${m.id}`, { type: "order_status" }, found.order.id);
      return "status";
    }
    await reply(deps, m, { text: found.result === "rate_limited" ? COPY.rateLimited : COPY.notVerified, buttons: [{ id: "h", title: "Talk to us" }] });
    return found.result;
  }
  // The menu at most once per half hour per number.
  const bucket = Math.floor((deps.now?.() ?? Date.now()) / 1_800_000);
  const queued = await reply(deps, m, menu(), null, `menu:${m.from}:${bucket}`);
  return queued.result === "queued" ? "menu" : "quiet";
}

/** The customer accepted a quote: place the order through the normal checkout function. */
async function acceptQuote(deps: InboundDeps, m: InboundMessage, token: string): Promise<string> {
  if (!deps.config.workerSecret) return "not_configured";
  // The same button press always gives the same checkout key: placing again finds the same order.
  const { key, hash } = draftCheckoutKey(deps.config.workerSecret, `token:${token}`);
  const accepted = await deps.db.acceptQuote(tokenHash(token), m.from, hash);
  if (accepted.result === "placed") {
    await reply(deps, m, placedFromWhatsApp(accepted.order_number));
    return "already_placed";
  }
  if (accepted.result !== "accepted") {
    await deps.db.requestHuman(m.from);
    await reply(deps, m, { text: COPY.quoteStale });
    return `quote:${accepted.result}`;
  }
  return placeAcceptedDraft(deps.db, accepted.draft, key, (c) => reply(deps, m, c));
}

export function draftOrderBody(draft: DraftView): OrderBody | null {
  const q = draft.quote;
  const c = draft.customer;
  if (!q?.priced_lines?.length || !c.name || !c.city || !c.address) return null;
  return {
    lines: q.priced_lines,
    delivery_paisa: q.delivery_paisa,
    total_paisa: q.total_paisa,
    customer: { name: c.name, phone: draft.phone, city: c.city, address: c.address, landmark: c.landmark ?? null, note: c.note ?? null },
  };
}

/** Shared by the customer's button and staff recording an acceptance. */
export async function placeAcceptedDraft(db: WhatsAppDb, draft: DraftView, key: string, tell: (c: Composed) => Promise<unknown>): Promise<string> {
  const body = draftOrderBody(draft);
  if (!body) {
    await db.draftNeedsRequote(draft.id, "incomplete");
    await db.requestHuman(draft.phone);
    await tell({ text: COPY.quoteProblem });
    return "incomplete";
  }
  const placed = await db.placeOrder(key, body);
  if (placed.result === "placed" || placed.result === "existing") {
    await tell(placedFromWhatsApp(placed.order.order_number));
    return "placed";
  }
  if (placed.result === "quote_changed") {
    await db.draftNeedsRequote(draft.id, "quote_changed");
    await db.requestHuman(draft.phone);
    await tell({ text: COPY.quoteChanged });
    return "quote_changed";
  }
  await db.draftNeedsRequote(draft.id, placed.result);
  await db.requestHuman(draft.phone);
  await tell({ text: COPY.quoteProblem });
  return placed.result;
}

/** One stored webhook payload: messages and delivery statuses. */
export async function processEvent(deps: InboundDeps, payload: unknown): Promise<{ messages: number; statuses: number }> {
  const parsed = parseWebhook(payload, { wabaId: deps.config.wabaId, phoneNumberId: deps.config.phoneNumberId });
  for (const s of parsed.statuses) await deps.db.recordStatus(s);
  for (const m of parsed.messages) await handleInbound(deps, m);
  if (parsed.withoutPhone) {
    console.warn(`[whatsapp] ${parsed.withoutPhone} message(s) without a phone number (WhatsApp username): not answered automatically; reply in WhatsApp`);
  }
  return { messages: parsed.messages.length, statuses: parsed.statuses.length };
}
