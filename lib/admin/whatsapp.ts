import "server-only";
import type { AdminSessionClient } from "@/lib/auth/admin";
import { readTimeout } from "@/lib/supabase/config";
import { recipientAllowed, type WhatsAppConfig } from "@/lib/whatsapp/config";
import type { DraftQuote } from "@/lib/whatsapp/messages";

/*
 * What the admin pages read about WhatsApp, through the admin's own session
 * (row-level security: verified admins only). Changes go through the
 * admin_whatsapp_* functions (app/admin/whatsapp/actions.ts).
 */

export class WhatsAppDataError extends Error {}

export type OutboxRow = {
  id: number;
  kind: string;
  status: "queued" | "sending" | "sent" | "failed" | "uncertain" | "skipped" | "cancelled";
  order_id: string | null;
  draft_id: string | null;
  recipient_role: "owner" | "customer";
  phone: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  provider_message_id: string | null;
  last_error: string | null;
  fallback: string | null;
  delivery_status: string | null;
  delivery_status_at: string | null;
  created_at: string;
  sent_at: string | null;
  updated_at: string;
};

/** phone: the conversation (E.164, or the business-scoped user ID when the number is hidden). */
export type ContactRow = {
  phone: string;
  user_id?: string | null;
  username?: string | null;
  profile_name: string | null;
  last_inbound_at: string | null;
  last_message_at: string | null;
  opted_out_at: string | null;
  opted_in_at: string | null;
  takeover_by: string | null;
  takeover_at: string | null;
  handoff_requested_at: string | null;
  needs_reply: boolean;
  unread: number;
};

export type MessageRow = {
  id: number;
  phone: string;
  direction: "in" | "out";
  provider_message_id: string | null;
  kind: string;
  body: string | null;
  order_id: string | null;
  status: string;
  error_code: string | null;
  created_at: string;
};

export type PreferenceRow = { order_id: string; phone: string; opted_in: boolean; copy_version: string; source: string; recorded_at: string; updated_at: string };

export type DraftRow = {
  id: string;
  phone: string;
  status: "draft" | "quoted" | "accepted" | "placed" | "cancelled";
  lines: { sku: string; quantity: number }[];
  /** phone: the delivery number, for a draft from a chat whose number is hidden. */
  customer: { name?: string | null; phone?: string | null; city?: string | null; address?: string | null; landmark?: string | null; note?: string | null };
  quote: (DraftQuote & { stale_reason?: string }) | null;
  quote_version: number;
  quoted_at: string | null;
  accepted_at: string | null;
  order_id: string | null;
  version: number;
  created_at: string;
  updated_at: string;
};

export type WhatsAppSettings = { proactive_confirmation: boolean; auto_tracking: boolean; auto_replies: boolean; version: number; updated_at: string };

export type WhatsAppHealth = {
  worker: { last_succeeded_at: string | null; last_failed_at: string | null; last_error: string | null; consecutive_failures: number } | null;
  queued_overdue: number;
  failed: number;
  owner_alerts_failed: number;
  webhook_backlog: number;
  gateway_registered: boolean;
  now: string;
};

const fail = (what: string, error: { code?: string } | null) => {
  throw new WhatsAppDataError(`Couldn't load ${what} (${error?.code || "no code"}).`);
};

export const windowOpen = (c: Pick<ContactRow, "last_inbound_at"> | null, now = Date.now()) =>
  !!c?.last_inbound_at && now - Date.parse(c.last_inbound_at) < 24 * 3600_000;

export const optedOut = (c: Pick<ContactRow, "opted_out_at" | "opted_in_at"> | null) =>
  !!c?.opted_out_at && (!c.opted_in_at || Date.parse(c.opted_in_at) < Date.parse(c.opted_out_at));

export async function getOrderWhatsApp(supabase: AdminSessionClient, orderId: string, phone: string | null) {
  const [pref, jobs, contact, messages] = await Promise.all([
    supabase.from("whatsapp_order_preferences").select("*").eq("order_id", orderId).maybeSingle(),
    supabase.from("whatsapp_outbox").select("*").eq("order_id", orderId).order("id", { ascending: false }).limit(50),
    phone ? supabase.from("whatsapp_contacts").select("*").eq("phone", phone).maybeSingle() : Promise.resolve({ data: null, error: null }),
    supabase.from("whatsapp_messages").select("*").eq("order_id", orderId).order("id", { ascending: false }).limit(20),
  ]);
  for (const [what, r] of [["preferences", pref], ["messages", jobs], ["contact", contact], ["message log", messages]] as const) {
    if (r.error) fail(`WhatsApp ${what}`, r.error);
  }
  return {
    preference: pref.data as PreferenceRow | null,
    jobs: (jobs.data ?? []) as OutboxRow[],
    contact: contact.data as ContactRow | null,
    messages: (messages.data ?? []) as MessageRow[],
  };
}

export type TrackingEligibility = { ok: true; mode: "text" | "template"; note: string } | { ok: false; reason: string };

/** Whether "Send tracking on WhatsApp" can reach the customer now, and how. The worker checks again when sending. */
export function trackingEligibility(
  order: { status: string; tracking_number: string | null; channel: string; customer_phone: string | null },
  preference: PreferenceRow | null,
  contact: ContactRow | null,
  config: WhatsAppConfig,
): TrackingEligibility {
  if (order.channel !== "online") return { ok: false, reason: "In-store sale." };
  if (!config.customerMessages) return { ok: false, reason: "Customer messages are off (WHATSAPP_CUSTOMER_MESSAGES)." };
  if (!config.workerSecret) return { ok: false, reason: "WHATSAPP_WORKER_SECRET isn't set." };
  if (order.status !== "dispatched" && order.status !== "delivery_failed") return { ok: false, reason: "Dispatch the order first." };
  if (!order.tracking_number) return { ok: false, reason: "Save a tracking number first." };
  if (!order.customer_phone || !recipientAllowed(config, order.customer_phone)) {
    return { ok: false, reason: "Testing mode: this number isn't in WHATSAPP_TEST_RECIPIENTS." };
  }
  if (optedOut(contact)) return { ok: false, reason: "The customer replied STOP." };
  if (windowOpen(contact)) return { ok: true, mode: "text", note: "The customer wrote in the last 24 hours: a normal message." };
  const agreed = preference?.opted_in === true && (!contact?.opted_out_at || Date.parse(preference.updated_at) > Date.parse(contact.opted_out_at));
  if (!agreed) return { ok: false, reason: "The customer didn't ask for WhatsApp updates and hasn't written in the last 24 hours." };
  if (!config.templates.dispatch) return { ok: false, reason: "No approved dispatch template (WHATSAPP_TEMPLATE_DISPATCH)." };
  return { ok: true, mode: "template", note: `Approved template “${config.templates.dispatch}”.` };
}

export async function listConversations(supabase: AdminSessionClient, filter: "all" | "needs_reply" = "all"): Promise<ContactRow[]> {
  let q = supabase.from("whatsapp_contacts").select("*").not("last_message_at", "is", null);
  if (filter === "needs_reply") q = q.eq("needs_reply", true);
  const { data, error } = await q.order("last_message_at", { ascending: false }).limit(100);
  if (error) fail("conversations", error);
  return (data ?? []) as ContactRow[];
}

export async function getConversation(supabase: AdminSessionClient, phone: string) {
  const [contact, messages, drafts] = await Promise.all([
    supabase.from("whatsapp_contacts").select("*").eq("phone", phone).maybeSingle(),
    supabase.from("whatsapp_messages").select("*").eq("phone", phone).order("id", { ascending: false }).limit(100),
    supabase.from("whatsapp_order_drafts").select("*").eq("phone", phone).order("created_at", { ascending: false }).limit(20),
  ]);
  if (contact.error) fail("the conversation", contact.error);
  if (messages.error) fail("messages", messages.error);
  if (drafts.error) fail("drafts", drafts.error);
  return {
    contact: contact.data as ContactRow | null,
    messages: ((messages.data ?? []) as MessageRow[]).reverse(),
    drafts: (drafts.data ?? []) as DraftRow[],
  };
}

export async function listOpenDrafts(supabase: AdminSessionClient): Promise<DraftRow[]> {
  const { data, error } = await supabase
    .from("whatsapp_order_drafts")
    .select("*")
    .in("status", ["draft", "quoted", "accepted"])
    .order("updated_at", { ascending: false })
    .limit(100);
  if (error) fail("drafts", error);
  return (data ?? []) as DraftRow[];
}

export async function getWhatsAppSettings(supabase: AdminSessionClient): Promise<WhatsAppSettings | null> {
  const { data, error } = await supabase.from("whatsapp_settings").select("*").maybeSingle();
  if (error) fail("WhatsApp settings", error);
  return data as WhatsAppSettings | null;
}

export async function getWhatsAppHealth(supabase: AdminSessionClient): Promise<WhatsAppHealth | null> {
  const { data, error } = await supabase.rpc("admin_whatsapp_health").abortSignal(readTimeout());
  if (error) return null;
  return data as WhatsAppHealth;
}

export async function listProblemJobs(supabase: AdminSessionClient): Promise<OutboxRow[]> {
  const since = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
  const { data, error } = await supabase
    .from("whatsapp_outbox")
    .select("*")
    .or("status.in.(failed,uncertain),and(kind.eq.owner_new_order,status.eq.skipped)")
    .gte("created_at", since)
    .order("id", { ascending: false })
    .limit(100);
  if (error) fail("failed messages", error);
  return (data ?? []) as OutboxRow[];
}

/** For the orders list: problems the owner should see. */
export function whatsappWarnings(health: WhatsAppHealth | null, config: WhatsAppConfig): string[] {
  const enabled = config.ownerAlerts || config.customerMessages || config.inbound;
  if (!enabled) return [];
  const out: string[] = [];
  if (config.problems.length) out.push(`WhatsApp is switched on but not set up: ${config.problems.join(", ")}.`);
  if (!health) return [...out, "The WhatsApp health check couldn’t be loaded."];
  if (!health.gateway_registered) out.push("The WhatsApp worker secret isn’t registered in the database (README, “WhatsApp → Setup”).");
  const lastOk = health.worker?.last_succeeded_at ? Date.parse(health.worker.last_succeeded_at) : null;
  if (lastOk === null || Date.parse(health.now) - lastOk > 10 * 60_000) out.push("The WhatsApp worker hasn’t run successfully in the last 10 minutes.");
  if (health.owner_alerts_failed > 0) {
    out.push(`${health.owner_alerts_failed} new-order alert(s) didn’t go out on WhatsApp this week (email was used instead where possible): see WhatsApp → Problems.`);
  }
  if (health.queued_overdue > 0) out.push(`${health.queued_overdue} WhatsApp message(s) are waiting longer than 5 minutes.`);
  if (health.webhook_backlog > 0) out.push(`${health.webhook_backlog} incoming WhatsApp event(s) haven’t been processed yet.`);
  if (config.dryRun && config.provider === "cloud") out.push("WhatsApp is in dry run: nothing is really sent (WHATSAPP_DRY_RUN).");
  return out;
}

export const JOB_LABELS: Record<string, string> = {
  owner_new_order: "New-order alert to staff",
  customer_confirmation: "Confirmation request",
  customer_tracking: "Tracking",
  reply: "Automatic reply",
  staff_reply: "Staff reply",
  quote: "Quote",
};

export const STATUS_LABELS: Record<OutboxRow["status"], string> = {
  queued: "Waiting to send",
  sending: "Sending",
  sent: "Sent",
  failed: "Failed",
  uncertain: "Unknown: check WhatsApp",
  skipped: "Not sent",
  cancelled: "Cancelled",
};

export const FALLBACK_LABELS: Record<string, string> = {
  email_sent: "Emailed instead",
  email_failed: "Email fallback failed too",
  none_configured: "No email fallback configured",
};
