import { recipientAllowed, type WhatsAppConfig } from "./config";
import type { FinishInput, Job, WhatsAppDb } from "./db";
import { processEvent } from "./inbound";
import {
  confirmationParams,
  confirmationRequest,
  dispatchParams,
  ownerAlert,
  ownerAlertParams,
  quoteMessage,
  statusReply,
  trackingText,
  websiteReceipt,
  type Button,
  type OrderContext,
} from "./messages";
import { addressLabel } from "./phone";
import { describe, type OutboundMessage, type SendOutcome, type WhatsAppProvider } from "./provider";
import { newButtonToken } from "./signature";

/*
 * The WhatsApp worker: runs every minute (netlify/functions/whatsapp-worker.mts
 * → /api/whatsapp/worker) and right after a webhook or an order. It
 *   1. processes stored webhook events (statuses, customers' messages);
 *   2. sends due outbox jobs, each claimed so no other worker sends it, and
 *      each rechecked against the order, consent and the 24-hour window at
 *      the moment of sending (a job queued earlier may no longer apply);
 *   3. records its health, and clears old message text now and then.
 * Owner alerts that can't go out on WhatsApp fall back to email; that is
 * recorded as a fallback, never as a WhatsApp success. Nothing personal is
 * logged.
 */

export type OwnerEmail = (order: OrderContext) => Promise<"email_sent" | "email_failed" | "none_configured">;

export type WorkerDeps = {
  db: WhatsAppDb;
  provider: WhatsAppProvider;
  config: WhatsAppConfig;
  ownerEmail: OwnerEmail;
  random?: () => number;
  now?: () => number;
  /** Stop starting new work after this long (the platform's time limit). */
  budgetMs?: number;
};

export type WorkerSummary = { events: number; eventErrors: number; sent: number; skipped: number; failed: number; retried: number; uncertain: number };

const CONFIRM_TTL_MINUTES = 24 * 60;
const QUOTE_TTL_MINUTES = 24 * 60;
const MAX_ATTEMPTS = 8;

/** Exponential backoff with jitter: about 30 s, 1, 2, 4… minutes, at most an hour. */
export function retryDelaySeconds(attempts: number, random: () => number = Math.random): number {
  const base = Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1));
  return Math.max(5, Math.round(base * (0.5 + random() * 0.5)));
}

type Plan =
  /** windowFallback: sent instead if WhatsApp refuses `send` as outside the 24-hour window. */
  | { send: OutboundMessage; kind: string; confirmPrompt?: boolean; windowFallback?: OutboundMessage }
  | { skip: string; fallback?: boolean };

/** Testing only: the test account's template (e.g. hello_world, no variables) in place of one of ours. */
function testTemplate(config: WhatsAppConfig, to: string): OutboundMessage | null {
  const t = config.testTemplate;
  return t ? { type: "template", to, name: t.name, language: t.locale, bodyParams: [] } : null;
}

function interactive(to: string, text: string, buttons?: Button[]): OutboundMessage {
  return buttons?.length ? { type: "buttons", to, text, buttons } : { type: "text", to, text };
}

async function plan(job: Job, deps: WorkerDeps): Promise<Plan> {
  const { config, db } = deps;
  const o = job.order;
  const contact = job.contact;
  const windowOpen = !!contact?.window_open;
  const t = config.templates;

  switch (job.kind) {
    case "owner_new_order": {
      if (!o) return { skip: "The order no longer exists." };
      if (!config.ownerAlerts) return { skip: "WhatsApp owner alerts are off (WHATSAPP_OWNER_ALERTS).", fallback: true };
      if (!config.staffRecipient) return { skip: "No staff number (WHATSAPP_STAFF_RECIPIENT).", fallback: true };
      const to = config.staffRecipient;
      // A template reaches staff any time; plain text only inside their 24-hour window.
      if (t.ownerAlert) {
        return { send: { type: "template", to, name: t.ownerAlert, language: t.locale, bodyParams: ownerAlertParams(o), buttons: [{ type: "url", index: 0, text: o.id }] }, kind: "owner_alert" };
      }
      // No approved template yet: the full text reaches staff who wrote to the
      // business number in the last 24 hours; while testing, the test template otherwise.
      return { send: { type: "text", to, text: ownerAlert(o, config.publicOrigin).text }, kind: "owner_alert", windowFallback: testTemplate(config, to) ?? undefined };
    }

    case "customer_confirmation": {
      if (!config.customerMessages) return { skip: "Customer messages are off (WHATSAPP_CUSTOMER_MESSAGES)." };
      if (job.payload.type === "website_receipt") {
        if (!o || o.source !== "website" || o.status !== "confirmed" || o.customer_phone !== job.phone) {
          return { skip: "Website order is no longer confirmed or the recipient changed." };
        }
        if (!o.proactive_allowed || contact?.opted_out) return { skip: "Customer has not agreed to updates." };
        const to = o.customer_phone;
        if (windowOpen) return { send: { type: "text", to, text: websiteReceipt(o) }, kind: "confirmation" };
        // Never fall back to a confirmation request or the generic test greeting.
        if (!t.receipt) return { skip: "No approved website receipt template (WHATSAPP_TEMPLATE_RECEIPT)." };
        return {
          send: { type: "template", to, name: t.receipt, language: t.locale, bodyParams: confirmationParams(o) },
          kind: "confirmation",
        };
      }
      if (!job.settings.proactive_confirmation) return { skip: "Confirmation requests are switched off in /admin/whatsapp." };
      if (!o || o.status !== "awaiting_confirmation") return { skip: "The order is no longer awaiting confirmation." };
      if (o.hold_expires_at && Date.parse(o.hold_expires_at) <= (deps.now?.() ?? Date.now())) return { skip: "The order's hold has expired." };
      if (!o.proactive_allowed || contact?.opted_out) return { skip: "The customer hasn't agreed to WhatsApp updates (or said STOP)." };
      if (o.confirm_prompted_at) return { skip: "A confirmation request was already sent." };
      if (!windowOpen && !t.confirmation) {
        const stand = testTemplate(config, o.customer_phone);
        return stand ? { send: stand, kind: "confirmation" } : { skip: "No approved confirmation template (WHATSAPP_TEMPLATE_CONFIRMATION)." };
      }
      const token = newButtonToken();
      const issued = await db.issueToken({ hash: token.hash, action: "confirm_order", orderId: o.id, phone: o.customer_phone, ttlMinutes: CONFIRM_TTL_MINUTES });
      if (issued.result !== "issued") return { skip: "The order can no longer be confirmed." };
      const c = confirmationRequest(o, token.token);
      return windowOpen
        ? { send: interactive(o.customer_phone, c.text, c.buttons), kind: "confirmation", confirmPrompt: true }
        : {
            send: {
              type: "template", to: o.customer_phone, name: t.confirmation!, language: t.locale, bodyParams: confirmationParams(o),
              buttons: [
                { type: "quick_reply", index: 0, payload: `c:${token.token}` },
                { type: "quick_reply", index: 1, payload: "x" },
                { type: "quick_reply", index: 2, payload: "h" },
              ],
            },
            kind: "confirmation",
            confirmPrompt: true,
          };
    }

    case "customer_tracking": {
      if (!config.customerMessages) return { skip: "Customer messages are off (WHATSAPP_CUSTOMER_MESSAGES)." };
      if (!o || (o.status !== "dispatched" && o.status !== "delivery_failed") || !o.tracking_number) {
        return { skip: "The order isn't dispatched with tracking any more." };
      }
      if (contact?.opted_out) return { skip: "The customer said STOP." };
      const automatic = job.payload.trigger === "automatic";
      if (automatic && !job.settings.auto_tracking) return { skip: "Automatic tracking is switched off in /admin/whatsapp." };
      if (automatic && !o.proactive_allowed) return { skip: "The customer hasn't agreed to WhatsApp updates." };
      if (windowOpen) return { send: { type: "text", to: o.customer_phone, text: trackingText(o) }, kind: "tracking" };
      if (!o.proactive_allowed) return { skip: "Outside the 24-hour window and the customer hasn't agreed to WhatsApp updates." };
      if (!t.dispatch) {
        const stand = testTemplate(config, o.customer_phone);
        return stand ? { send: stand, kind: "tracking" } : { skip: "Outside the 24-hour window and no approved dispatch template (WHATSAPP_TEMPLATE_DISPATCH)." };
      }
      return { send: { type: "template", to: o.customer_phone, name: t.dispatch, language: t.locale, bodyParams: dispatchParams(o) }, kind: "tracking" };
    }

    case "reply": {
      if (!job.phone) return { skip: "No recipient." };
      if (!windowOpen) return { skip: "More than 24 hours since the customer's last message." };
      if (job.payload.type === "order_status") {
        if (!config.inbound) return { skip: "Inbound messages are off (WHATSAPP_INBOUND)." };
        if (!o || o.customer_phone !== job.phone) return { skip: "The order no longer matches this number." };
        let token: string | null = null;
        if (o.status === "awaiting_confirmation") {
          const t2 = newButtonToken();
          const issued = await db.issueToken({ hash: t2.hash, action: "confirm_order", orderId: o.id, phone: o.customer_phone, ttlMinutes: CONFIRM_TTL_MINUTES });
          token = issued.result === "issued" ? t2.token : null;
        }
        const c = statusReply(o, token);
        return { send: interactive(job.phone, c.text, c.buttons), kind: "status", confirmPrompt: !!token };
      }
      const text = typeof job.payload.text === "string" ? job.payload.text : null;
      if (!text) return { skip: "Nothing to send." };
      const buttons = Array.isArray(job.payload.buttons) ? (job.payload.buttons as Button[]) : undefined;
      return { send: interactive(job.phone, text, buttons), kind: "reply" };
    }

    case "staff_reply": {
      if (!job.phone) return { skip: "No recipient." };
      if (!windowOpen) return { skip: "More than 24 hours since the customer's last message." };
      const text = typeof job.payload.text === "string" ? job.payload.text : "";
      return text ? { send: { type: "text", to: job.phone, text }, kind: "staff" } : { skip: "Nothing to send." };
    }

    case "quote": {
      const d = job.draft;
      if (!job.phone || !d) return { skip: "The draft no longer exists." };
      if (d.status !== "quoted" || d.quote_version !== job.payload.quote_version || !d.quote) return { skip: "The quote changed; send the new one." };
      if (!windowOpen) return { skip: "More than 24 hours since the customer's last message." };
      const token = newButtonToken();
      const issued = await db.issueToken({ hash: token.hash, action: "accept_quote", draftId: d.id, phone: job.phone, ttlMinutes: QUOTE_TTL_MINUTES });
      if (issued.result !== "issued") return { skip: "The quote can no longer be accepted." };
      const c = quoteMessage(d, token.token);
      return { send: interactive(job.phone, c.text, c.buttons), kind: "quote" };
    }
  }
}

async function runJob(job: Job, deps: WorkerDeps, summary: WorkerSummary): Promise<void> {
  const random = deps.random ?? Math.random;
  const owner = job.kind === "owner_new_order";
  const finish = (f: FinishInput) => deps.db.finishOutbox(job.id, f);
  const fallback = async () => (owner && job.order ? deps.ownerEmail(job.order) : null);

  let p: Plan;
  try {
    p = await plan(job, deps);
  } catch {
    // The database didn't answer while preparing: try again later.
    await finish({ outcome: "retry", error: "Couldn't prepare the message (database).", retrySeconds: retryDelaySeconds(job.attempts, random) });
    summary.retried++;
    return;
  }

  if ("skip" in p) {
    await finish({ outcome: "skipped", error: p.skip, fallback: p.fallback ? await fallback() : null });
    summary.skipped++;
    return;
  }
  // Testing: only the listed test phones ever receive anything.
  if (!recipientAllowed(deps.config, p.send.to)) {
    await finish({ outcome: "skipped", error: `Not sent: ${addressLabel(p.send.to)} isn't a test recipient (WHATSAPP_TEST_RECIPIENTS).`, fallback: await fallback() });
    summary.skipped++;
    return;
  }
  if (deps.config.dryRun) {
    await finish({ outcome: "skipped", error: `Dry run: not sent (${p.kind}).`, fallback: await fallback() });
    summary.skipped++;
    return;
  }

  let sent = p.send;
  let result: SendOutcome = await deps.provider.send(sent);
  if (!result.ok && result.kind === "window" && p.windowFallback) {
    sent = p.windowFallback;
    result = await deps.provider.send(sent);
  }
  if (result.ok) {
    await finish({ outcome: "sent", providerId: result.id, body: describe(sent), messageKind: p.kind, confirmPrompt: sent === p.send ? p.confirmPrompt : false });
    summary.sent++;
    return;
  }
  if (result.kind === "retry" && job.attempts < MAX_ATTEMPTS) {
    await finish({ outcome: "retry", error: result.detail, retrySeconds: retryDelaySeconds(job.attempts, random) });
    summary.retried++;
    return;
  }
  if (result.kind === "uncertain") {
    await finish({ outcome: "uncertain", error: `${result.detail}. Check WhatsApp before sending again.`, fallback: await fallback() });
    summary.uncertain++;
    return;
  }
  const why = result.kind === "window" ? `${result.detail}: outside the 24-hour window.` : result.detail;
  await finish({ outcome: "failed", error: why, fallback: await fallback() });
  summary.failed++;
}

export async function runWorker(deps: WorkerDeps): Promise<WorkerSummary> {
  const started = deps.now?.() ?? Date.now();
  const budget = deps.budgetMs ?? 20_000;
  const timeLeft = () => (deps.now?.() ?? Date.now()) - started < budget;
  const summary: WorkerSummary = { events: 0, eventErrors: 0, sent: 0, skipped: 0, failed: 0, retried: 0, uncertain: 0 };
  let error: string | null = null;

  try {
    // 1. Webhook events.
    while (timeLeft()) {
      const events = await deps.db.claimEvents(20);
      if (!events.length) break;
      for (const e of events) {
        try {
          await processEvent({ db: deps.db, config: deps.config, now: deps.now }, e.payload);
          await deps.db.finishEvent(e.id, null);
          summary.events++;
        } catch (err) {
          summary.eventErrors++;
          await deps.db.finishEvent(e.id, err instanceof Error ? err.message.slice(0, 200) : "failed").catch(() => {});
        }
      }
    }
    // 2. The outbox.
    while (timeLeft()) {
      const jobs = await deps.db.claimOutbox(10);
      if (!jobs.length) break;
      for (const job of jobs) {
        try {
          await runJob(job, deps, summary);
        } catch {
          // finishOutbox itself failed: the claim lapses and the job becomes "uncertain" for staff.
          summary.uncertain++;
        }
      }
    }
    // 3. Retention, about once an hour.
    if ((deps.random ?? Math.random)() < 1 / 60) await deps.db.purge(deps.config.retentionDays);
  } catch (err) {
    error = err instanceof Error ? err.message.slice(0, 200) : "failed";
  }
  if (summary.eventErrors && !error) error = `${summary.eventErrors} webhook event(s) failed`;
  await deps.db.heartbeat(error).catch(() => {});
  return summary;
}
