import type { OrderBody } from "@/lib/checkout/server";
import type { WhatsAppConfig } from "./config";
import type { DraftView, WhatsAppDb } from "./db";
import { orderReference } from "./links";
import { COPY, confirmResult, menu, placedFromWhatsApp, type Composed } from "./messages";
import { isUserId } from "./phone";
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
 * A sender whose number is hidden (WhatsApp username) is answered at their
 * business-scoped user ID. Orders are matched by phone only, so they are
 * never told anything about an order: staff are asked to help instead.
 * Automatic replies pause while staff have taken the conversation over, or
 * when switched off in /admin/whatsapp. Replies are queued (never sent
 * from here) with a key per inbound message, so each gets at most one.
 */

const STOP = /^(stop|unsubscribe|stop all|band karo|band)$/i;
const START = /^(start|subscribe|unstop)$/i;
const REFERENCE = /\bKO[-\s]?(\d{4,12})\b/i;

export type InboundDeps = { db: WhatsAppDb; config: WhatsAppConfig; now?: () => number };

/** Replies go to the conversation (the phone number when known, otherwise the BSUID). */
const reply = (deps: InboundDeps, chat: string, m: InboundMessage, c: Composed, orderId: string | null = null, key = `in:${m.id}`) =>
  deps.db.enqueueReply(chat, key, { type: "text", text: c.text, ...(c.buttons ? { buttons: c.buttons } : {}) }, orderId);

export async function handleInbound(deps: InboundDeps, m: InboundMessage): Promise<string> {
  const recorded = await deps.db.recordInbound({
    phone: isUserId(m.from) ? null : m.from,
    userId: m.userId,
    username: m.username,
    providerId: m.id,
    kind: m.kind,
    body: m.kind === "button" ? `[${m.text ?? "button"}]` : m.text,
    profileName: m.profileName,
    sentAt: m.sentAt,
  });
  if (recorded.duplicate) return "duplicate";
  // The database may file a hidden-number message under the phone number it was linked to before.
  const chat = recorded.chat;
  // Orders are matched by phone only: a message without the sender's number never gets order
  // details, even in a conversation that was linked to a number earlier.
  const hidden = isUserId(m.from);
  const send = (c: Composed, orderId: string | null = null, key?: string) => reply(deps, chat, m, c, orderId, key);
  const text = (m.text ?? "").trim();

  // Opting out and back in always works, even with automation paused.
  if (m.kind === "text" && STOP.test(text)) {
    await deps.db.setOptOut(chat, true);
    await send({ text: COPY.stopped });
    return "opt_out";
  }
  if (m.kind === "text" && START.test(text)) {
    await deps.db.setOptOut(chat, false);
    await send({ text: COPY.restarted });
    return "opt_in";
  }
  if (!deps.config.inbound) return "recorded";
  const automatic = recorded.auto_replies && !recorded.contact.takeover;

  if (m.kind === "button" && m.payload) {
    const p = m.payload;
    if (p.startsWith("c:")) {
      const r = await deps.db.confirmOrder(tokenHash(p.slice(2)), chat);
      await send(confirmResult(r.result, r.order ?? null), r.order?.id ?? null);
      return `confirm:${r.result}`;
    }
    if (p.startsWith("a:")) return acceptQuote(deps, chat, m, p.slice(2));
    if (p === "x" || p === "h") {
      await deps.db.requestHuman(chat);
      if (automatic) await send({ text: COPY.handoff });
      return "handoff";
    }
    if (p === "t") {
      if (hidden) return orderHelp(deps, chat, automatic, send);
      if (automatic) await send({ text: COPY.askReference });
      return "ask_reference";
    }
    if (p === "o") {
      await deps.db.requestHuman(chat);
      if (automatic) await send({ text: COPY.placeOrder });
      return "place_order";
    }
  }
  if (!automatic) return "recorded";

  const match = REFERENCE.exec(text);
  const reference = match ? orderReference(`KO-${match[1]}`) : null;
  if (reference) {
    // Orders are matched by phone only: never look one up for a hidden number.
    if (hidden) return orderHelp(deps, chat, automatic, send);
    const found = await deps.db.lookupOrder(chat, reference);
    if (found.result === "found") {
      // Composed at send time from the order as it is then.
      await deps.db.enqueueReply(chat, `in:${m.id}`, { type: "order_status" }, found.order.id);
      return "status";
    }
    await send({ text: found.result === "rate_limited" ? COPY.rateLimited : COPY.notVerified, buttons: [{ id: "h", title: "Talk to us" }] });
    return found.result;
  }
  // The menu at most once per half hour per conversation.
  const bucket = Math.floor((deps.now?.() ?? Date.now()) / 1_800_000);
  const queued = await send(menu(), null, `menu:${chat}:${bucket}`);
  return queued.result === "queued" ? "menu" : "quiet";
}

/** A hidden-number customer asked about an order: staff help, and the customer is told so (nothing about any order). */
async function orderHelp(deps: InboundDeps, chat: string, automatic: boolean, send: (c: Composed) => Promise<unknown>): Promise<string> {
  await deps.db.requestHuman(chat);
  if (automatic) await send({ text: COPY.hiddenNumberOrder });
  return "order_help";
}

/** The customer accepted a quote: place the order through the normal checkout function. */
async function acceptQuote(deps: InboundDeps, chat: string, m: InboundMessage, token: string): Promise<string> {
  if (!deps.config.workerSecret) return "not_configured";
  // The same button press always gives the same checkout key: placing again finds the same order.
  const { key, hash } = draftCheckoutKey(deps.config.workerSecret, `token:${token}`);
  const accepted = await deps.db.acceptQuote(tokenHash(token), chat, hash);
  if (accepted.result === "placed") {
    await reply(deps, chat, m, placedFromWhatsApp(accepted.order_number));
    return "already_placed";
  }
  if (accepted.result !== "accepted") {
    await deps.db.requestHuman(chat);
    await reply(deps, chat, m, { text: COPY.quoteStale });
    return `quote:${accepted.result}`;
  }
  return placeAcceptedDraft(deps.db, accepted.draft, key, (c) => reply(deps, chat, m, c));
}

export function draftOrderBody(draft: DraftView): OrderBody | null {
  const q = draft.quote;
  const c = draft.customer;
  // Delivery: the number staff entered (a chat whose number is hidden), else the chat's own number.
  const phone = c.phone ?? (isUserId(draft.phone) ? null : draft.phone);
  if (!q?.priced_lines?.length || !c.name || !c.city || !c.address || !phone) return null;
  return {
    lines: q.priced_lines,
    delivery_paisa: q.delivery_paisa,
    total_paisa: q.total_paisa,
    customer: { name: c.name, phone, city: c.city, address: c.address, landmark: c.landmark ?? null, note: c.note ?? null },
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
  for (const c of parsed.identityChanges) await deps.db.identityChanged(c.previousUserId, c.userId, c.phone);
  for (const m of parsed.messages) await handleInbound(deps, m);
  if (parsed.unidentified) {
    console.warn(`[whatsapp] ${parsed.unidentified} message(s) with neither a phone number nor a WhatsApp user ID: ignored`);
  }
  return { messages: parsed.messages.length, statuses: parsed.statuses.length };
}
