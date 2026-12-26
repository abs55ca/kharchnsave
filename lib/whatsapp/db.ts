import "server-only";
import { placeCodOrder, type OrderBody, type PlaceResult } from "@/lib/checkout/server";
import { withDbRetry } from "@/lib/db/retry";
import { getSupabase } from "@/lib/supabase/server";
import type { DraftContext, OrderContext } from "./messages";
import { byteaHex } from "./signature";

/*
 * The worker's and webhook's calls to the database: the whatsapp_* functions,
 * as anon with WHATSAPP_WORKER_SECRET (the database checks its hash). Every
 * call is safe to repeat (deduplicated by provider ids, dedupe keys and
 * claims), so transient failures are retried. A database error throws; the
 * caller decides what to do. Errors are reported by code only.
 */

/** phone: the conversation (E.164, or the BSUID when the number is hidden). */
export type Contact = {
  phone: string;
  window_open: boolean;
  last_inbound_at: string | null;
  opted_out: boolean;
  takeover: boolean;
  number_hidden?: boolean;
};

export type Job = {
  id: number;
  kind: "owner_new_order" | "customer_confirmation" | "customer_tracking" | "reply" | "staff_reply" | "quote";
  order_id: string | null;
  draft_id: string | null;
  recipient_role: "owner" | "customer";
  phone: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  created_at: string;
  order: OrderContext | null;
  contact: Contact | null;
  draft: DraftContext | null;
  settings: { proactive_confirmation: boolean; auto_tracking: boolean };
};

export type FinishInput = {
  outcome: "sent" | "retry" | "failed" | "uncertain" | "skipped";
  providerId?: string | null;
  error?: string | null;
  retrySeconds?: number | null;
  body?: string | null;
  messageKind?: string | null;
  fallback?: "email_sent" | "email_failed" | "none_configured" | null;
  confirmPrompt?: boolean;
};

export type DraftView = DraftContext & { phone: string; version: number };

export interface WhatsAppDb {
  ingest(payload: unknown): Promise<number>;
  claimEvents(limit: number): Promise<{ id: number; payload: unknown }[]>;
  finishEvent(id: number, error: string | null): Promise<void>;
  /** From a phone number, a BSUID or both. chat: the conversation every reply and action must use. */
  recordInbound(m: {
    phone: string | null;
    userId: string | null;
    username: string | null;
    providerId: string;
    kind: string;
    body: string | null;
    profileName: string | null;
    sentAt: string | null;
  }): Promise<{ duplicate: true } | { duplicate: false; message_id: number; chat: string; contact: Contact; auto_replies: boolean }>;
  /** A person's BSUID changed: their conversation carries on under the new one. */
  identityChanged(previousUserId: string, userId: string, phone: string | null): Promise<{ chat: string }>;
  setOptOut(phone: string, out: boolean): Promise<{ cancelled: number }>;
  lookupOrder(phone: string, reference: string): Promise<{ result: "found"; order: OrderContext } | { result: "not_verified" | "rate_limited" }>;
  issueToken(t: { hash: Buffer; action: "confirm_order" | "accept_quote"; orderId?: string | null; draftId?: string | null; phone: string; ttlMinutes: number }): Promise<{ result: "issued" | "not_allowed" }>;
  confirmOrder(hash: Buffer, phone: string): Promise<{ result: string; order?: OrderContext }>;
  acceptQuote(hash: Buffer, phone: string, keyHash: Buffer): Promise<{ result: "accepted"; draft: DraftView } | { result: "placed"; order_number: string } | { result: "stale" | "invalid" }>;
  draftNeedsRequote(draftId: string, reason: string): Promise<void>;
  enqueueReply(phone: string, dedupe: string, payload: Record<string, unknown>, orderId: string | null): Promise<{ result: "queued" | "duplicate" }>;
  requestHuman(phone: string): Promise<void>;
  recordStatus(s: { id: string; status: string; at: string | null; errorCode: string | null }): Promise<void>;
  claimOutbox(limit: number): Promise<Job[]>;
  finishOutbox(id: number, f: FinishInput): Promise<{ result: "saved" | "not_claimed" }>;
  heartbeat(error: string | null): Promise<void>;
  purge(days: number): Promise<void>;
  /** Places an accepted WhatsApp draft through the normal checkout function. */
  placeOrder(key: string, body: OrderBody): Promise<PlaceResult>;
}

export class WhatsAppDbError extends Error {
  constructor(
    readonly where: string,
    readonly code: string,
  ) {
    super(`WhatsApp database call ${where} failed: ${code}`);
  }
}

export function supabaseWhatsAppDb(workerSecret: string, checkoutSecret: string | null): WhatsAppDb {
  async function rpc<T>(name: string, params: Record<string, unknown>): Promise<T> {
    const { data, error } = await withDbRetry<T>(async () => {
      const r = await getSupabase().rpc(name, { p_secret: workerSecret, ...params });
      return { data: (r.data ?? null) as T | null, error: r.error };
    });
    if (error) throw new WhatsAppDbError(name, error.code || "network");
    return data as T;
  }
  return {
    ingest: (payload) => rpc("whatsapp_ingest", { p_payload: payload }),
    claimEvents: async (limit) => (await rpc<{ id: number; payload: unknown }[]>("whatsapp_claim_events", { p_limit: limit })) ?? [],
    finishEvent: (id, error) => rpc("whatsapp_finish_event", { p_id: id, p_error: error }),
    recordInbound: (m) =>
      rpc("whatsapp_record_inbound", {
        p_phone: m.phone, p_provider_id: m.providerId, p_kind: m.kind, p_body: m.body, p_profile_name: m.profileName, p_sent_at: m.sentAt,
        p_user_id: m.userId, p_username: m.username,
      }),
    identityChanged: (previousUserId, userId, phone) =>
      rpc("whatsapp_identity_changed", { p_previous_user_id: previousUserId, p_user_id: userId, p_phone: phone }),
    setOptOut: (phone, out) => rpc("whatsapp_set_opt_out", { p_phone: phone, p_out: out }),
    lookupOrder: (phone, reference) => rpc("whatsapp_lookup_order", { p_phone: phone, p_order_number: reference }),
    issueToken: (t) =>
      rpc("whatsapp_issue_token", {
        p_token_hash: byteaHex(t.hash), p_action: t.action, p_order_id: t.orderId ?? null, p_draft_id: t.draftId ?? null,
        p_phone: t.phone, p_ttl_minutes: t.ttlMinutes,
      }),
    confirmOrder: (hash, phone) => rpc("whatsapp_confirm_order", { p_token_hash: byteaHex(hash), p_phone: phone }),
    acceptQuote: (hash, phone, keyHash) =>
      rpc("whatsapp_accept_quote", { p_token_hash: byteaHex(hash), p_phone: phone, p_key_hash: byteaHex(keyHash) }),
    draftNeedsRequote: (draftId, reason) => rpc("whatsapp_draft_needs_requote", { p_draft_id: draftId, p_reason: reason }),
    enqueueReply: (phone, dedupe, payload, orderId) =>
      rpc("whatsapp_enqueue_reply", { p_phone: phone, p_dedupe: dedupe, p_payload: payload, p_order_id: orderId }),
    requestHuman: (phone) => rpc("whatsapp_request_human", { p_phone: phone }),
    recordStatus: (s) => rpc("whatsapp_record_status", { p_provider_id: s.id, p_status: s.status, p_at: s.at, p_error_code: s.errorCode }),
    claimOutbox: async (limit) => (await rpc<Job[]>("whatsapp_claim_outbox", { p_limit: limit })) ?? [],
    finishOutbox: (id, f) =>
      rpc("whatsapp_finish_outbox", {
        p_id: id, p_outcome: f.outcome, p_provider_id: f.providerId ?? null, p_error: f.error ?? null,
        p_retry_seconds: f.retrySeconds ?? null, p_body: f.body ?? null, p_message_kind: f.messageKind ?? null,
        p_fallback: f.fallback ?? null, p_confirm_prompt: f.confirmPrompt ?? false,
      }),
    heartbeat: (error) => rpc("whatsapp_heartbeat", { p_error: error }),
    purge: (days) => rpc("whatsapp_purge", { p_days: days }),
    placeOrder: async (key, body) => {
      if (!checkoutSecret) throw new WhatsAppDbError("place_cod_order", "checkout_not_configured");
      const { data, error } = await placeCodOrder(checkoutSecret, key, body);
      if (error || !data) throw new WhatsAppDbError("place_cod_order", error?.code || "network");
      return data;
    },
  };
}
