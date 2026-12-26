import { describe, expect, it } from "vitest";
import type { PlaceResult } from "@/lib/checkout/server";
import { getWhatsAppConfig, recipientAllowed, type WhatsAppConfig } from "./config";
import type { Contact, DraftView, FinishInput, Job, WhatsAppDb } from "./db";
import { HIDDEN, IDS, sampleOrder, samplePayload } from "./fixtures";
import { handleInbound } from "./inbound";
import { COPY, type OrderContext } from "./messages";
import { graphBody, guardRecipients, mockProvider, type OutboundMessage, type SendOutcome, type WhatsAppProvider } from "./provider";
import type { InboundMessage } from "./webhook";
import { retryDelaySeconds, runWorker } from "./worker";

/*
 * The worker and the inbound handler against an in-memory stand-in for the
 * database functions (the real ones are tested in db-tests/whatsapp.test.ts).
 */

const PHONE = "+923001234567";
const contact = (over: Partial<Contact> = {}): Contact => ({ phone: PHONE, window_open: true, last_inbound_at: null, opted_out: false, takeover: false, ...over });

function config(env: Record<string, string> = {}): WhatsAppConfig {
  return getWhatsAppConfig({
    WHATSAPP_OWNER_ALERTS: "true",
    WHATSAPP_CUSTOMER_MESSAGES: "true",
    WHATSAPP_INBOUND: "true",
    WHATSAPP_DRY_RUN: "false",
    WHATSAPP_STAFF_RECIPIENT: "923339998877",
    WHATSAPP_WORKER_SECRET: "w".repeat(40),
    WHATSAPP_WABA_ID: IDS.wabaId,
    WHATSAPP_PHONE_NUMBER_ID: IDS.phoneNumberId,
    // Most tests describe the live behaviour; "testing mode" below covers the allowlist.
    WHATSAPP_ALLOW_ALL_RECIPIENTS: "true",
    ...env,
  });
}

function job(over: Partial<Job>): Job {
  return {
    id: 1, kind: "owner_new_order", order_id: sampleOrder().id, draft_id: null, recipient_role: "owner", phone: null, payload: {},
    attempts: 1, created_at: new Date().toISOString(), order: sampleOrder(), contact: null, draft: null,
    settings: { proactive_confirmation: true, auto_tracking: true },
    ...over,
  };
}

class FakeDb implements WhatsAppDb {
  jobs: Job[] = [];
  events: { id: number; payload: unknown; done?: boolean; error?: string | null }[] = [];
  finished: (FinishInput & { id: number })[] = [];
  replies: { phone: string; dedupe: string; payload: Record<string, unknown>; orderId: string | null }[] = [];
  inbound = new Set<string>();
  tokens = new Map<string, { action: string; orderId?: string | null; draftId?: string | null; phone: string }>();
  optOut: { phone: string; out: boolean }[] = [];
  humans: string[] = [];
  statuses: { id: string; status: string }[] = [];
  heartbeats: (string | null)[] = [];
  requotes: string[] = [];
  placed: { key: string; body: unknown }[] = [];
  orders = new Map<string, OrderContext>([[sampleOrder().order_number, sampleOrder()]]);
  contactState = contact();
  autoReplies = true;
  placeResult: PlaceResult = { result: "placed", order: { order_number: "KO-100200" } as never };
  draft: DraftView | null = null;

  async ingest() { return 1; }
  async claimEvents() { const e = this.events.filter((x) => !x.done && x.error === undefined); e.forEach((x) => (x.error = null)); return e; }
  async finishEvent(id: number, error: string | null) { const e = this.events.find((x) => x.id === id)!; e.done = error === null; e.error = error; }
  /** BSUID → the phone number it was seen with (as the database links them). */
  links = new Map<string, string>();
  recorded: { phone: string | null; userId: string | null; username: string | null; chat: string }[] = [];
  identityChanges: { previousUserId: string; userId: string; phone: string | null }[] = [];
  lookups: string[] = [];
  async recordInbound(m: { phone: string | null; userId: string | null; username: string | null; providerId: string }) {
    if (m.phone && m.userId) this.links.set(m.userId, m.phone);
    const chat = m.phone ?? this.links.get(m.userId!) ?? m.userId!;
    if (this.inbound.has(m.providerId)) return { duplicate: true as const };
    this.inbound.add(m.providerId);
    this.recorded.push({ phone: m.phone, userId: m.userId, username: m.username, chat });
    return { duplicate: false as const, message_id: this.inbound.size, chat, contact: { ...this.contactState, phone: chat }, auto_replies: this.autoReplies };
  }
  async identityChanged(previousUserId: string, userId: string, phone: string | null) {
    this.identityChanges.push({ previousUserId, userId, phone });
    return { chat: phone ?? userId };
  }
  async setOptOut(phone: string, out: boolean) { this.optOut.push({ phone, out }); return { cancelled: 0 }; }
  async lookupOrder(phone: string, reference: string) {
    this.lookups.push(phone);
    const o = this.orders.get(reference);
    return o && o.customer_phone === phone ? { result: "found" as const, order: o } : { result: "not_verified" as const };
  }
  async issueToken(t: { hash: Buffer; action: "confirm_order" | "accept_quote"; orderId?: string | null; draftId?: string | null; phone: string }) {
    this.tokens.set(t.hash.toString("hex"), t);
    return { result: "issued" as const };
  }
  async confirmOrder(hash: Buffer, phone: string) {
    const t = this.tokens.get(hash.toString("hex"));
    if (!t || t.phone !== phone) return { result: "invalid" };
    return { result: "confirmed", order: sampleOrder({ status: "confirmed" }) };
  }
  async acceptQuote(hash: Buffer, phone: string) {
    const t = this.tokens.get(hash.toString("hex"));
    if (!t || t.phone !== phone || !this.draft) return { result: "invalid" as const };
    return { result: "accepted" as const, draft: this.draft };
  }
  async draftNeedsRequote(id: string) { this.requotes.push(id); }
  async enqueueReply(phone: string, dedupe: string, payload: Record<string, unknown>, orderId: string | null) {
    if (this.replies.some((r) => r.dedupe === dedupe)) return { result: "duplicate" as const };
    this.replies.push({ phone, dedupe, payload, orderId });
    return { result: "queued" as const };
  }
  async requestHuman(phone: string) { this.humans.push(phone); }
  async recordStatus(s: { id: string; status: string }) { this.statuses.push(s); }
  async claimOutbox() { const j = this.jobs; this.jobs = []; return j; }
  async finishOutbox(id: number, f: FinishInput) { this.finished.push({ id, ...f }); return { result: "saved" as const }; }
  async heartbeat(error: string | null) { this.heartbeats.push(error); }
  async purge() {}
  async placeOrder(key: string, body: unknown) { this.placed.push({ key, body }); return this.placeResult; }
}

function failing(outcome: SendOutcome): WhatsAppProvider & { log: OutboundMessage[] } {
  const log: OutboundMessage[] = [];
  return { name: "cloud", log, send: async (m) => (log.push(m), outcome) };
}

async function run(db: FakeDb, opts: { provider?: WhatsAppProvider & { log: OutboundMessage[] }; config?: WhatsAppConfig; email?: "email_sent" | "email_failed" | "none_configured" } = {}) {
  const provider = opts.provider ?? mockProvider();
  const emails: string[] = [];
  const summary = await runWorker({
    db, provider, config: opts.config ?? config(),
    ownerEmail: async (o) => (emails.push(o.order_number), opts.email ?? "email_sent"),
    random: () => 0.5,
  });
  return { summary, provider, emails };
}

describe("owner alerts", () => {
  it("sent to the staff number as text without a template; recorded as sent", async () => {
    const db = new FakeDb();
    db.jobs = [job({})];
    const { provider, emails } = await run(db);
    expect(provider.log).toEqual([expect.objectContaining({ type: "text", to: "+923339998877" })]);
    expect((provider.log[0] as { text: string }).text).toContain("New COD order #KO-100123 · Website");
    expect(db.finished).toEqual([expect.objectContaining({ id: 1, outcome: "sent", messageKind: "owner_alert" })]);
    expect(db.finished[0].providerId).toMatch(/^mock\./);
    expect(emails).toEqual([]);
  });

  it("uses the approved template when configured, with the order id as the button's URL suffix", async () => {
    const db = new FakeDb();
    db.jobs = [job({})];
    const { provider } = await run(db, { config: config({ WHATSAPP_TEMPLATE_OWNER_ALERT: "owner_new_order" }) });
    expect(provider.log[0]).toMatchObject({ type: "template", name: "owner_new_order", buttons: [{ type: "url", index: 0, text: sampleOrder().id }] });
  });

  it("a permanent failure falls back to email and is recorded as failed (never as a WhatsApp success)", async () => {
    const db = new FakeDb();
    db.jobs = [job({})];
    const { emails } = await run(db, { provider: failing({ ok: false, kind: "fatal", code: "190", detail: "WhatsApp error 190" }) });
    expect(emails).toEqual(["KO-100123"]);
    expect(db.finished).toEqual([expect.objectContaining({ outcome: "failed", fallback: "email_sent", error: "WhatsApp error 190" })]);
  });

  it("a temporary failure is retried with backoff; the last attempt falls back to email", async () => {
    const db = new FakeDb();
    db.jobs = [job({ attempts: 2 })];
    const { emails } = await run(db, { provider: failing({ ok: false, kind: "retry", code: "130429", detail: "rate" }) });
    expect(db.finished[0]).toMatchObject({ outcome: "retry", retrySeconds: retryDelaySeconds(2, () => 0.5) });
    expect(emails).toEqual([]);
    db.jobs = [job({ attempts: 8 })];
    db.finished = [];
    const last = await run(db, { provider: failing({ ok: false, kind: "retry", code: "130429", detail: "rate" }) });
    expect(db.finished[0]).toMatchObject({ outcome: "failed", fallback: "email_sent" });
    expect(last.emails).toEqual(["KO-100123"]);
  });

  it("a timeout is 'uncertain' (staff check before resending), with the email fallback", async () => {
    const db = new FakeDb();
    db.jobs = [job({})];
    await run(db, { provider: failing({ ok: false, kind: "uncertain", code: "timeout", detail: "No answer" }) });
    expect(db.finished[0]).toMatchObject({ outcome: "uncertain", fallback: "email_sent" });
  });

  it("switched off or dry run: nothing is sent; the owner still gets the email", async () => {
    for (const env of [{ WHATSAPP_OWNER_ALERTS: "false" }, { WHATSAPP_DRY_RUN: "true" }] as Record<string, string>[]) {
      const db = new FakeDb();
      db.jobs = [job({})];
      const { provider, emails } = await run(db, { config: config(env) });
      expect(provider.log, JSON.stringify(env)).toEqual([]);
      expect(db.finished[0], JSON.stringify(env)).toMatchObject({ outcome: "skipped", fallback: "email_sent" });
      expect(emails).toEqual(["KO-100123"]);
    }
  });
});

describe("customer messages are rechecked at the moment of sending", () => {
  const tracking = (over: Partial<Job> = {}, order: Partial<OrderContext> = {}) =>
    job({
      kind: "customer_tracking", recipient_role: "customer", phone: PHONE, payload: { trigger: "automatic" }, contact: contact({ window_open: false }),
      order: sampleOrder({ status: "dispatched", courier: "TCS", tracking_number: "T1", tracking_url: "https://www.tcsexpress.com/track/T1", ...order }),
      ...over,
    });
  const tpl = config({ WHATSAPP_TEMPLATE_DISPATCH: "order_dispatched", WHATSAPP_TEMPLATE_CONFIRMATION: "order_confirmation" });

  it("tracking: free text in the window, the template outside it (opted in), skipped otherwise", async () => {
    let db = new FakeDb();
    db.jobs = [tracking({ contact: contact({ window_open: true }) })];
    let r = await run(db, { config: tpl });
    expect(r.provider.log[0]).toMatchObject({ type: "text" });

    db = new FakeDb();
    db.jobs = [tracking()];
    r = await run(db, { config: tpl });
    expect(r.provider.log[0]).toMatchObject({ type: "template", name: "order_dispatched", bodyParams: ["KO-100123", "TCS", "T1", "https://www.tcsexpress.com/track/T1"] });

    const skips: [Partial<Job>, Partial<OrderContext>, WhatsAppConfig, string][] = [
      [{}, { proactive_allowed: false }, tpl, "hasn't agreed"],
      [{ contact: contact({ window_open: false, opted_out: true }) }, {}, tpl, "STOP"],
      [{}, { status: "delivered" }, tpl, "isn't dispatched"],
      [{ settings: { proactive_confirmation: false, auto_tracking: false } }, {}, tpl, "switched off"],
      [{}, {}, config(), "no approved dispatch template"],
      [{}, {}, config({ WHATSAPP_CUSTOMER_MESSAGES: "false" }), "Customer messages are off"],
    ];
    for (const [j, o, c, why] of skips) {
      db = new FakeDb();
      db.jobs = [tracking(j, o)];
      r = await run(db, { config: c });
      expect(r.provider.log, why).toEqual([]);
      expect(db.finished[0].outcome, why).toBe("skipped");
      expect(db.finished[0].error, why).toContain(why);
    }
  });

  it("sends website receipts without confirmation buttons or tokens and respects opt-outs", async () => {
    for (const open of [true, false]) {
      const db = new FakeDb();
      const receipt = job({ kind: "customer_confirmation", recipient_role: "customer", phone: PHONE,
        contact: contact({ window_open: open }), payload: { type: "website_receipt" },
        order: sampleOrder({ status: "confirmed", hold_expires_at: null }),
        settings: { proactive_confirmation: false, auto_tracking: false } });
      db.jobs = [receipt, { ...receipt, id: 2, contact: contact({ opted_out: true }) },
        { ...receipt, id: 3, order: sampleOrder({ status: "cancelled" }) }];
      const { provider } = await run(db, { config: config({ WHATSAPP_TEMPLATE_RECEIPT: "kns_order_receipt" }) });
      expect(provider.log).toHaveLength(1);
      expect(provider.log[0]).toMatchObject(open
        ? { type: "text", text: expect.stringContaining("KO-100123 confirm ho gaya hai") }
        : { type: "template", name: "kns_order_receipt", bodyParams: ["Ayesha", "KO-100123", "Rs. 5,300"] });
      expect(provider.log[0]).not.toHaveProperty("buttons");
      expect(db.tokens.size).toBe(0);
      db.jobs = [{ ...receipt, id: 4, contact: contact({ window_open: false }) }];
      expect((await run(db, { config: tpl })).provider.log).toEqual([]);
    }
  });

  it("confirmation request: once, only while awaiting confirmation, with a single-use button token", async () => {
    const confirmation = (order: Partial<OrderContext> = {}, c = contact({ window_open: false })) =>
      job({ kind: "customer_confirmation", recipient_role: "customer", phone: PHONE, contact: c, order: sampleOrder(order) });
    let db = new FakeDb();
    db.jobs = [confirmation()];
    let r = await run(db, { config: tpl });
    const sent = r.provider.log[0] as Extract<OutboundMessage, { type: "template" }>;
    expect(sent).toMatchObject({ type: "template", name: "order_confirmation", bodyParams: ["Ayesha", "KO-100123", "Rs. 5,300"] });
    const payload = (sent.buttons![0] as { payload: string }).payload;
    expect(payload).toMatch(/^c:[A-Za-z0-9_-]{24}$/);
    expect(db.tokens.size).toBe(1);
    expect(db.finished[0]).toMatchObject({ outcome: "sent", confirmPrompt: true });

    for (const [order, why] of [
      [{ status: "confirmed" }, "no longer awaiting"],
      [{ confirm_prompted_at: new Date().toISOString() }, "already sent"],
      [{ hold_expires_at: new Date(Date.now() - 1000).toISOString() }, "hold has expired"],
      [{ proactive_allowed: false }, "hasn't agreed"],
    ] as [Partial<OrderContext>, string][]) {
      db = new FakeDb();
      db.jobs = [confirmation(order)];
      r = await run(db, { config: tpl });
      expect(r.provider.log, why).toEqual([]);
      expect(db.finished[0].error, why).toContain(why);
    }
  });

  it("replies and staff replies need the 24-hour window", async () => {
    const db = new FakeDb();
    db.jobs = [
      job({ id: 1, kind: "staff_reply", recipient_role: "customer", phone: PHONE, payload: { text: "Hello" }, contact: contact({ window_open: false }), order: null }),
      job({ id: 2, kind: "staff_reply", recipient_role: "customer", phone: PHONE, payload: { text: "Hello" }, contact: contact(), order: null }),
    ];
    const { provider } = await run(db);
    expect(provider.log).toEqual([{ type: "text", to: PHONE, text: "Hello" }]);
    expect(db.finished.map((f) => f.outcome)).toEqual(["skipped", "sent"]);
  });

  it("an order-status reply is composed when sent, from the order as it is then", async () => {
    const db = new FakeDb();
    db.jobs = [job({ kind: "reply", recipient_role: "customer", phone: PHONE, payload: { type: "order_status" }, contact: contact(), order: sampleOrder({ status: "dispatched", courier: "TCS", tracking_number: "T9" }) })];
    const { provider } = await run(db);
    expect(provider.log[0]).toMatchObject({ type: "buttons" });
    expect((provider.log[0] as { text: string }).text).toContain("Tracking ID: T9");
    // Another number can never receive this order's status.
    const other = new FakeDb();
    other.jobs = [job({ kind: "reply", recipient_role: "customer", phone: "+923110000000", payload: { type: "order_status" }, contact: contact(), order: sampleOrder() })];
    expect((await run(other)).provider.log).toEqual([]);
  });
});

describe("inbound messages", () => {
  const deps = (db: FakeDb, c = config()) => ({ db, config: c, now: () => 0 });
  const text = (id: string, body: string, from = PHONE) => ({ id, from, userId: null, username: null, profileName: null, sentAt: null, kind: "text" as const, text: body, payload: null });
  const button = (id: string, payload: string) => ({ id, from: PHONE, userId: null, username: null, profileName: null, sentAt: null, kind: "button" as const, text: "b", payload });

  it("a verified reference gets its status (composed at send time); a duplicate is ignored", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db), text("m1", "Salam, KO 100123 ka status?"))).toBe("status");
    expect(db.replies).toEqual([{ phone: PHONE, dedupe: "in:m1", payload: { type: "order_status" }, orderId: sampleOrder().id }]);
    expect(await handleInbound(deps(db), text("m1", "Salam, KO 100123 ka status?"))).toBe("duplicate");
    expect(db.replies).toHaveLength(1);
  });

  it("another number, or an unknown reference: the same neutral answer", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db), text("m1", "KO-100123", "+923110000000"))).toBe("not_verified");
    expect(await handleInbound(deps(db), text("m2", "KO-999999"))).toBe("not_verified");
    expect(db.replies[0].payload.text).toBe(db.replies[1].payload.text);
    expect(String(db.replies[0].payload.text)).not.toContain("KO-100123");
  });

  it("STOP and START work even while staff have taken over", async () => {
    const db = new FakeDb();
    db.contactState = contact({ takeover: true });
    expect(await handleInbound(deps(db), text("m1", "STOP"))).toBe("opt_out");
    expect(await handleInbound(deps(db), text("m2", " start "))).toBe("opt_in");
    expect(db.optOut).toEqual([{ phone: PHONE, out: true }, { phone: PHONE, out: false }]);
    expect(db.replies).toHaveLength(2);
  });

  it("automatic replies pause during a takeover or when switched off; messages are still recorded", async () => {
    for (const setup of [(db: FakeDb) => (db.contactState = contact({ takeover: true })), (db: FakeDb) => (db.autoReplies = false)]) {
      const db = new FakeDb();
      setup(db);
      expect(await handleInbound(deps(db), text("m1", "KO-100123"))).toBe("recorded");
      expect(db.replies).toEqual([]);
      expect(db.inbound.has("m1")).toBe(true);
    }
  });

  it("with WHATSAPP_INBOUND off, messages are only recorded", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db, config({ WHATSAPP_INBOUND: "false" })), text("m1", "KO-100123"))).toBe("recorded");
    expect(db.replies).toEqual([]);
  });

  it("the menu goes out at most once per half hour", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db), text("m1", "hello"))).toBe("menu");
    expect(await handleInbound(deps(db), text("m2", "hello again"))).toBe("quiet");
  });

  it("the Confirm button confirms through the database (bound to the sender) and answers", async () => {
    const db = new FakeDb();
    const { hash } = { hash: (await import("./signature")).tokenHash("tok") };
    db.tokens.set(hash.toString("hex"), { action: "confirm_order", orderId: sampleOrder().id, phone: PHONE });
    expect(await handleInbound(deps(db), button("m1", "c:tok"))).toBe("confirm:confirmed");
    expect(String(db.replies[0].payload.text)).toContain("confirm ho gaya");
    expect(await handleInbound(deps(db), button("m2", "c:forged"))).toBe("confirm:invalid");
  });

  it("Talk to us / Request change hand the conversation to staff", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db), button("m1", "h"))).toBe("handoff");
    expect(await handleInbound(deps(db), button("m2", "x"))).toBe("handoff");
    expect(db.humans).toEqual([PHONE, PHONE]);
  });

  it("accepting a quote places one order through checkout with a key derived from the button", async () => {
    const db = new FakeDb();
    const { tokenHash } = await import("./signature");
    db.tokens.set(tokenHash("qt").toString("hex"), { action: "accept_quote", draftId: "d1", phone: PHONE });
    db.draft = {
      id: "d1", phone: PHONE, status: "accepted", version: 3, quote_version: 1,
      lines: [{ sku: "KNS-1-42", quantity: 1 }],
      customer: { name: "Bilal Test", city: "Karachi", address: "Flat 4" },
      quote: { lines: [], subtotal_paisa: 700000, discount_paisa: 0, delivery_paisa: 30000, total_paisa: 730000, delivery_status: "ok", exact: true, priced_lines: [{ sku: "KNS-1-42", quantity: 1, unit_price_paisa: 700000 }] },
    };
    expect(await handleInbound(deps(db), button("m1", "a:qt"))).toBe("placed");
    expect(db.placed).toHaveLength(1);
    expect(db.placed[0].key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(db.placed[0].body).toEqual({
      lines: [{ sku: "KNS-1-42", quantity: 1, unit_price_paisa: 700000 }], delivery_paisa: 30000, total_paisa: 730000,
      customer: { name: "Bilal Test", phone: PHONE, city: "Karachi", address: "Flat 4", landmark: null, note: null },
    });
    expect(String(db.replies[0].payload.text)).toContain("KO-100200");

    // The price changed meanwhile: nothing placed, staff must quote again.
    db.placeResult = { result: "quote_changed", quote: {} as never };
    expect(await handleInbound(deps(db), button("m2", "a:qt"))).toBe("quote_changed");
    expect(db.requotes).toEqual(["d1"]);
    // The same press gives the same key (a retry finds the same order).
    expect(db.placed[1].key).toBe(db.placed[0].key);
  });
});

describe("customers with hidden numbers (WhatsApp usernames)", () => {
  const deps = (db: FakeDb, c = config()) => ({ db, config: c, now: () => 0 });
  const msg = (id: string, over: Partial<InboundMessage> = {}): InboundMessage => ({
    id, from: HIDDEN, userId: HIDDEN, username: "hidden.test", profileName: "Hidden Test", sentAt: null, kind: "text", text: "Salam", payload: null, ...over,
  });

  it("ID only: recorded under the ID and answered there", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db), msg("m1"))).toBe("menu");
    expect(db.recorded).toEqual([{ phone: null, userId: HIDDEN, username: "hidden.test", chat: HIDDEN }]);
    expect(db.replies).toEqual([expect.objectContaining({ phone: HIDDEN, dedupe: `menu:${HIDDEN}:0` })]);
    expect(await handleInbound(deps(db), msg("m1"))).toBe("duplicate");
  });

  it("phone only: exactly as before", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db), msg("m1", { from: PHONE, userId: null, username: null, text: "KO-100123" }))).toBe("status");
    expect(db.recorded).toEqual([{ phone: PHONE, userId: null, username: null, chat: PHONE }]);
    expect(db.replies).toEqual([{ phone: PHONE, dedupe: "in:m1", payload: { type: "order_status" }, orderId: sampleOrder().id }]);
  });

  it("both: the phone conversation, with the ID saved; orders are matched by the number as usual", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db), msg("m1", { from: PHONE, text: "KO-100123" }))).toBe("status");
    expect(db.recorded).toEqual([{ phone: PHONE, userId: HIDDEN, username: "hidden.test", chat: PHONE }]);
    expect(db.lookups).toEqual([PHONE]);
    expect(db.replies[0].phone).toBe(PHONE);
  });

  it("linked later: once the number has been seen with the ID, ID-only messages join the phone conversation", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db), msg("m1"))).toBe("menu");
    expect(db.replies[0].phone).toBe(HIDDEN);
    await handleInbound(deps(db), msg("m2", { from: PHONE, text: "hello" }));
    expect(await handleInbound(deps(db), msg("m3", { text: "Salam" }))).toBe("quiet"); // the same conversation's menu
    expect(db.recorded.map((r) => r.chat)).toEqual([HIDDEN, PHONE, PHONE]);
    // Still no order details for a message without the number: staff help, in the phone conversation.
    expect(await handleInbound(deps(db), msg("m4", { text: "KO-100123" }))).toBe("order_help");
    expect(db.lookups).toEqual([]);
    expect(db.humans).toEqual([PHONE]);
    expect(db.replies.at(-1)).toMatchObject({ phone: PHONE, payload: { type: "text", text: COPY.hiddenNumberOrder } });
  });

  it("STOP and START work from a hidden number", async () => {
    const db = new FakeDb();
    db.contactState = contact({ takeover: true });
    expect(await handleInbound(deps(db), msg("m1", { text: "STOP" }))).toBe("opt_out");
    expect(await handleInbound(deps(db), msg("m2", { text: "start" }))).toBe("opt_in");
    expect(db.optOut).toEqual([{ phone: HIDDEN, out: true }, { phone: HIDDEN, out: false }]);
    expect(db.replies.map((r) => [r.phone, r.payload.text])).toEqual([[HIDDEN, COPY.stopped], [HIDDEN, COPY.restarted]]);
  });

  it("an order question is never looked up: staff are asked, and the customer is told our team will reply here", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db), msg("m1", { text: "KO-100123 kahan hai?" }))).toBe("order_help");
    expect(await handleInbound(deps(db), msg("m2", { kind: "button", text: "Track my order", payload: "t" }))).toBe("order_help");
    expect(db.lookups).toEqual([]);
    expect(db.humans).toEqual([HIDDEN, HIDDEN]);
    expect(db.replies.map((r) => r.phone)).toEqual([HIDDEN, HIDDEN]);
    for (const r of db.replies) {
      expect(r.payload).toEqual({ type: "text", text: COPY.hiddenNumberOrder });
      expect(r.orderId).toBeNull();
    }
    expect(COPY.hiddenNumberOrder).toContain("yahin baat karegi");
    expect(COPY.hiddenNumberOrder).not.toMatch(/KO-|Rs|order #/);
  });

  it("buttons, takeover and automatic replies off work as for anyone", async () => {
    const db = new FakeDb();
    expect(await handleInbound(deps(db), msg("m1", { kind: "button", text: "Talk to us", payload: "h" }))).toBe("handoff");
    expect(db.humans).toEqual([HIDDEN]);
    expect(db.replies).toEqual([expect.objectContaining({ phone: HIDDEN, payload: { type: "text", text: COPY.handoff } })]);
    db.contactState = contact({ takeover: true });
    expect(await handleInbound(deps(db), msg("m2", { text: "KO-100123" }))).toBe("recorded");
    expect(db.replies).toHaveLength(1);
  });

  it("an assisted order uses the delivery number staff entered; without one nothing is ordered", async () => {
    const db = new FakeDb();
    const { tokenHash } = await import("./signature");
    db.tokens.set(tokenHash("qt").toString("hex"), { action: "accept_quote", draftId: "d1", phone: HIDDEN });
    const quote = { lines: [], subtotal_paisa: 700000, discount_paisa: 0, delivery_paisa: 30000, total_paisa: 730000, delivery_status: "ok", exact: true, priced_lines: [{ sku: "KNS-1-42", quantity: 1, unit_price_paisa: 700000 }] };
    db.draft = {
      id: "d1", phone: HIDDEN, status: "accepted", version: 3, quote_version: 1, lines: [{ sku: "KNS-1-42", quantity: 1 }],
      customer: { name: "Sana Test", phone: "+923211234567", city: "Karachi", address: "Flat 4" }, quote,
    };
    expect(await handleInbound(deps(db), msg("m1", { kind: "button", text: "Accept quote", payload: "a:qt" }))).toBe("placed");
    expect(db.placed[0].body).toMatchObject({ customer: { name: "Sana Test", phone: "+923211234567" } });
    expect(db.replies[0].phone).toBe(HIDDEN);

    db.draft = { ...db.draft, customer: { name: "Sana Test", city: "Karachi", address: "Flat 4" } };
    expect(await handleInbound(deps(db), msg("m2", { kind: "button", text: "Accept quote", payload: "a:qt" }))).toBe("incomplete");
    expect(db.placed).toHaveLength(1);
    expect(db.humans).toEqual([HIDDEN]);
  });

  it("the worker sends to the ID with \"recipient\", never \"to\"", async () => {
    const db = new FakeDb();
    const hidden = contact({ phone: HIDDEN, window_open: true });
    db.jobs = [
      job({ id: 1, kind: "reply", order_id: null, order: null, recipient_role: "customer", phone: HIDDEN, contact: hidden, payload: { text: "Salam", buttons: [{ id: "h", title: "Talk to us" }] } }),
      job({ id: 2, kind: "staff_reply", order_id: null, order: null, recipient_role: "customer", phone: HIDDEN, contact: hidden, payload: { text: "Ji, bataiye" } }),
    ];
    const { provider } = await run(db);
    expect(provider.log.map((m) => m.to)).toEqual([HIDDEN, HIDDEN]);
    for (const m of provider.log) {
      expect(graphBody(m)).toMatchObject({ recipient: HIDDEN });
      expect(graphBody(m)).not.toHaveProperty("to");
    }
    expect(db.finished.map((f) => f.outcome)).toEqual(["sent", "sent"]);
  });

  it("testing mode: a hidden number never receives anything", async () => {
    const testing = config({ WHATSAPP_ALLOW_ALL_RECIPIENTS: "", WHATSAPP_TEST_RECIPIENTS: "923339998877, 923001234567" });
    expect(recipientAllowed(testing, HIDDEN)).toBe(false);
    expect(recipientAllowed(config(), HIDDEN)).toBe(true);
    const db = new FakeDb();
    db.jobs = [job({ kind: "reply", order_id: null, order: null, recipient_role: "customer", phone: HIDDEN, contact: contact({ phone: HIDDEN }), payload: { text: "Salam" } })];
    const provider = failing({ ok: true, id: "wamid.1" });
    await run(db, { provider, config: testing });
    expect(provider.log).toEqual([]);
    expect(db.finished).toEqual([expect.objectContaining({ outcome: "skipped", error: "Not sent: number hidden isn't a test recipient (WHATSAPP_TEST_RECIPIENTS)." })]);
    const inner = failing({ ok: true, id: "wamid.1" });
    expect(await guardRecipients(inner, testing).send({ type: "text", to: HIDDEN, text: "hi" })).toMatchObject({ ok: false, code: "not_test_recipient" });
    expect(inner.log).toEqual([]);
  });

  it("from the webhook: ID-only messages are answered, and a changed ID keeps the conversation", async () => {
    const db = new FakeDb();
    db.events = [{
      id: 1,
      payload: samplePayload({
        contacts: [{ profile: { name: "Hidden Test", username: "hidden.test" }, user_id: HIDDEN }],
        messages: [
          { from_user_id: HIDDEN, id: "wamid.h1", type: "text", text: { body: "Salam" } },
          { from_user_id: "PK.9z9z9z9z", id: "wamid.h2", type: "system", system: { type: "user_changed_user_id", previous_user_id: HIDDEN, user_id: "PK.9z9z9z9z" } },
        ],
      }),
    }];
    const { summary } = await run(db);
    expect(summary).toMatchObject({ events: 1, eventErrors: 0 });
    expect(db.identityChanges).toEqual([{ previousUserId: HIDDEN, userId: "PK.9z9z9z9z", phone: null }]);
    expect(db.recorded).toEqual([{ phone: null, userId: HIDDEN, username: "hidden.test", chat: HIDDEN }]);
    expect(db.replies).toEqual([expect.objectContaining({ phone: HIDDEN })]);
  });
});

describe("the worker run", () => {
  it("processes webhook events (statuses and messages), then the outbox, then reports health", async () => {
    const db = new FakeDb();
    db.events = [{
      id: 1,
      payload: samplePayload({
        messages: [{ from: "923001234567", id: "wamid.in1", type: "text", text: { body: "KO-100123" } }],
        statuses: [{ id: "wamid.out1", status: "read", timestamp: "1766300000" }],
      }),
    }];
    db.jobs = [job({})];
    const { summary } = await run(db);
    expect(summary).toMatchObject({ events: 1, eventErrors: 0, sent: 1 });
    expect(db.statuses).toEqual([expect.objectContaining({ id: "wamid.out1", status: "read" })]);
    expect(db.replies).toHaveLength(1);
    expect(db.heartbeats).toEqual([null]);
  });

  it("a failing event is left for a retry and reported", async () => {
    const db = new FakeDb();
    db.events = [{ id: 1, payload: samplePayload({ messages: [{ from: "923001234567", id: "wamid.in1", type: "text", text: { body: "hi" } }] }) }];
    db.recordInbound = async () => {
      throw new Error("db down");
    };
    const { summary } = await run(db);
    expect(summary.eventErrors).toBe(1);
    expect(db.events[0]).toMatchObject({ done: false, error: "db down" });
    expect(db.heartbeats).toEqual(["1 webhook event(s) failed"]);
  });

  it("backoff grows and stays bounded", () => {
    expect(retryDelaySeconds(1, () => 1)).toBe(30);
    expect(retryDelaySeconds(3, () => 1)).toBe(120);
    expect(retryDelaySeconds(20, () => 1)).toBe(3600);
    expect(retryDelaySeconds(1, () => 0)).toBe(15);
  });
});

describe("testing mode: only listed test phones receive anything", () => {
  const TESTING = { WHATSAPP_ALLOW_ALL_RECIPIENTS: "", WHATSAPP_TEST_RECIPIENTS: "923339998877, +92 300 1234567" };

  it("fails closed: with no list nobody is a recipient, and the owner is told which setting is missing", () => {
    const c = config({ WHATSAPP_ALLOW_ALL_RECIPIENTS: "" });
    expect(c.recipients).toEqual({ allowAll: false, test: [] });
    expect(c.problems).toContain("WHATSAPP_TEST_RECIPIENTS (nothing is sent until it lists your test phones)");
    expect(c.problems).toContain("WHATSAPP_STAFF_RECIPIENT (not in WHATSAPP_TEST_RECIPIENTS)");
    expect(config(TESTING).recipients.test).toEqual(["+923339998877", "+923001234567"]);
    expect(config({ ...TESTING, WHATSAPP_TEST_RECIPIENTS: "923339998877, abc" }).problems).toContain(
      "WHATSAPP_TEST_RECIPIENTS (digits with country code, separated by commas)",
    );
  });

  it("refuses a number that isn't listed before anything is sent; the owner still gets the email", async () => {
    const db = new FakeDb();
    const customer = "+923451112222";
    db.jobs = [
      job({ id: 1, kind: "customer_confirmation", recipient_role: "customer", phone: customer, contact: contact({ phone: customer }), order: sampleOrder({ customer_phone: customer }) }),
      job({ id: 2 }),
    ];
    const provider = failing({ ok: true, id: "wamid.1" });
    const { emails } = await run(db, { provider, config: config({ ...TESTING, WHATSAPP_TEST_RECIPIENTS: "923001234567" }) });
    expect(provider.log).toEqual([]);
    expect(db.finished).toEqual([
      expect.objectContaining({ id: 1, outcome: "skipped", error: "Not sent: +92 3•• ••• 2222 isn't a test recipient (WHATSAPP_TEST_RECIPIENTS)." }),
      expect.objectContaining({ id: 2, outcome: "skipped", fallback: "email_sent" }),
    ]);
    expect(emails).toEqual(["KO-100123"]);
  });

  it("listed phones receive as usual", async () => {
    const db = new FakeDb();
    db.jobs = [job({})];
    const provider = failing({ ok: true, id: "wamid.1" });
    await run(db, { provider, config: config(TESTING) });
    expect(provider.log).toEqual([expect.objectContaining({ to: "+923339998877" })]);
    expect(db.finished).toEqual([expect.objectContaining({ outcome: "sent", providerId: "wamid.1" })]);
  });

  it("the provider guard refuses unlisted numbers even if called directly", async () => {
    const inner = failing({ ok: true, id: "wamid.1" });
    const guarded = guardRecipients(inner, config(TESTING));
    expect(await guarded.send({ type: "text", to: "+923451112222", text: "hi" })).toMatchObject({ ok: false, kind: "fatal", code: "not_test_recipient" });
    expect(await guarded.send({ type: "text", to: "+923001234567", text: "hi" })).toEqual({ ok: true, id: "wamid.1" });
    expect(inner.log).toHaveLength(1);
  });

  it("a test template (e.g. hello_world) stands in while ours aren't approved, never once live", async () => {
    const db = new FakeDb();
    db.jobs = [job({ kind: "customer_confirmation", recipient_role: "customer", phone: PHONE, contact: contact({ window_open: false }) })];
    const provider = failing({ ok: true, id: "wamid.2" });
    await run(db, { provider, config: config({ ...TESTING, WHATSAPP_TEST_TEMPLATE: "hello_world" }) });
    expect(provider.log).toEqual([{ type: "template", to: PHONE, name: "hello_world", language: "en_US", bodyParams: [] }]);
    expect(db.finished).toEqual([expect.objectContaining({ outcome: "sent", body: "Template hello_world (en_US): " })]);
    expect(db.finished[0].confirmPrompt).toBeFalsy(); // no button, so not a confirmation prompt
    expect(config({ WHATSAPP_TEST_TEMPLATE: "hello_world" }).testTemplate).toBeNull(); // allow-all (live): never
  });

  it("an owner alert outside the staff phone's 24-hour window falls back to the test template", async () => {
    const db = new FakeDb();
    db.jobs = [job({})];
    const log: OutboundMessage[] = [];
    const provider: WhatsAppProvider & { log: OutboundMessage[] } = {
      name: "cloud",
      log,
      send: async (m) => (log.push(m), m.type === "text" ? { ok: false, kind: "window", code: "131047", detail: "WhatsApp error 131047" } : { ok: true, id: "wamid.3" }),
    };
    await run(db, { provider, config: config({ ...TESTING, WHATSAPP_TEST_TEMPLATE: "hello_world" }) });
    expect(log.map((m) => m.type)).toEqual(["text", "template"]);
    expect(db.finished).toEqual([expect.objectContaining({ outcome: "sent", providerId: "wamid.3", body: "Template hello_world (en_US): " })]);
  });

  it("the Graph API version is configurable and checked", () => {
    expect(config({ WHATSAPP_GRAPH_VERSION: "v25.0" }).graphVersion).toBe("v25.0");
    expect(config().graphVersion).toBe("v26.0");
    const wrong = config({ WHATSAPP_GRAPH_VERSION: "25" });
    expect(wrong.graphVersion).toBe("v26.0");
    expect(wrong.problems).toContain("WHATSAPP_GRAPH_VERSION (write it like v25.0)");
  });
});
