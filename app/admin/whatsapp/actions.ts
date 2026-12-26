"use server";

import { refresh } from "next/cache";
import { after } from "next/server";
import { describeOrderError } from "@/lib/admin/orders";
import { getAdminClient } from "@/lib/auth/admin";
import { UUID_PATTERN } from "@/lib/catalog/photos";
import { getCheckoutConfig } from "@/lib/checkout/config";
import { normalizePakistanMobile } from "@/lib/checkout/input";
import { getWhatsAppConfig, workerEnabled } from "@/lib/whatsapp/config";
import { supabaseWhatsAppDb, type DraftView } from "@/lib/whatsapp/db";
import { placeAcceptedDraft } from "@/lib/whatsapp/inbound";
import { isChatAddress, isUserId } from "@/lib/whatsapp/phone";
import { kickWhatsAppWorker } from "@/lib/whatsapp/runtime";
import { byteaHex, draftCheckoutKey } from "@/lib/whatsapp/signature";

/*
 * Staff actions on /admin/whatsapp. Each checks for a verified admin and calls
 * an admin_whatsapp_* database function through the admin's own session; the
 * database checks the same again (and versions, the 24-hour window, states).
 * Anything queued is sent by the worker, kicked right after the response.
 */

export type WhatsAppActionState = { ok: boolean; message: string | null };

const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
};

/** "KNS-1-42 x2" / "KNS-1-42" per line → [{ sku, quantity }], or an error. */
export async function parseDraftLines(value: string): Promise<{ sku: string; quantity: number }[] | string> {
  const lines: { sku: string; quantity: number }[] = [];
  for (const raw of value.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63})(?:\s*[x×*]\s*(\d{1,2}))?$/i.exec(line);
    if (!m) return `Couldn’t read “${line.slice(0, 40)}”. Write one SKU per line, optionally followed by “x2”.`;
    const quantity = m[2] ? Number(m[2]) : 1;
    if (quantity < 1) return "Quantities start at 1.";
    if (lines.some((l) => l.sku.toUpperCase() === m[1].toUpperCase())) return `${m[1]} is listed twice.`;
    lines.push({ sku: m[1], quantity });
  }
  if (lines.length === 0) return "Add at least one SKU.";
  if (lines.length > 20) return "At most 20 lines.";
  return lines;
}

export async function whatsappAction(_previous: WhatsAppActionState, formData: FormData): Promise<WhatsAppActionState> {
  const { access, supabase } = await getAdminClient();
  if (!supabase) {
    return { ok: false, message: access.status === "signed-out" ? "You’ve been signed out. Sign in again in a new tab." : "Admin access required." };
  }
  const config = getWhatsAppConfig();
  const action = text(formData, "action");
  const phone = text(formData, "phone");
  const requestId = text(formData, "requestId");
  const draftId = text(formData, "draftId");
  const version = Number(text(formData, "version"));
  let queued = false;

  const run = async (name: string, params: Record<string, unknown>) => {
    const { data, error } = await supabase.rpc(name, params);
    if (error) {
      console.error(`[admin] whatsapp ${action} failed: ${error.code || "no code"}${error.hint ? ` (${error.hint})` : ""}`);
      throw new ActionError(describeOrderError(error));
    }
    return data as Record<string, unknown> | null;
  };

  try {
    let message = "Saved.";
    switch (action) {
      case "reply": {
        if (!isChatAddress(phone) || !UUID_PATTERN.test(requestId)) return { ok: false, message: "This form is out of date. Reload the page." };
        const r = await run("admin_whatsapp_reply", { p_phone: phone, p_request_id: requestId, p_text: text(formData, "text") });
        queued = r?.result === "queued";
        message = queued ? "Queued: it goes out within a minute. Automatic replies are paused for this chat." : "Already sent.";
        break;
      }
      case "takeover":
      case "resume":
        if (!isChatAddress(phone)) return { ok: false, message: "This form is out of date. Reload the page." };
        await run("admin_whatsapp_takeover", { p_phone: phone, p_take: action === "takeover" });
        message = action === "takeover" ? "You’ve taken over: automatic replies are paused for this chat." : "Handed back to automatic replies.";
        break;
      case "read":
        if (!isChatAddress(phone)) return { ok: false, message: "This form is out of date. Reload the page." };
        await run("admin_whatsapp_mark_read", { p_phone: phone });
        message = "Marked as handled.";
        break;
      case "resolve": {
        const jobId = Number(text(formData, "jobId"));
        const how = text(formData, "how");
        if (!Number.isInteger(jobId) || !["resend", "mark_sent", "cancel"].includes(how)) return { ok: false, message: "This form is out of date. Reload the page." };
        await run("admin_whatsapp_resolve_job", { p_job_id: jobId, p_action: how });
        queued = how === "resend";
        message = how === "resend" ? "Queued again." : how === "mark_sent" ? "Recorded as sent." : "Dismissed.";
        break;
      }
      case "settings":
        await run("admin_whatsapp_update_settings", {
          p_expected_version: version,
          p_proactive_confirmation: formData.get("proactive") === "on",
          p_auto_tracking: formData.get("autoTracking") === "on",
          p_auto_replies: formData.get("autoReplies") === "on",
        });
        message = "Settings saved.";
        break;
      case "draft_save": {
        // From a chat whose number is hidden, the draft stays with that chat and the number typed here is for delivery.
        const chat = text(formData, "chat");
        if (chat && !isUserId(chat)) return { ok: false, message: "This form is out of date. Reload the page." };
        const normalised = normalizePakistanMobile(phone);
        if (!normalised) {
          return {
            ok: false,
            message: chat
              ? "This customer’s number is hidden on WhatsApp. Ask them for a Pakistani mobile number for delivery and enter it."
              : "Enter the customer’s Pakistani mobile number (it’s used for delivery).",
          };
        }
        const lines = await parseDraftLines(text(formData, "lines"));
        if (typeof lines === "string") return { ok: false, message: lines };
        const customer = {
          name: text(formData, "name"), city: text(formData, "city"), address: text(formData, "address"),
          landmark: text(formData, "landmark"), note: text(formData, "note"),
        };
        await run("admin_whatsapp_save_draft", {
          p_draft_id: UUID_PATTERN.test(draftId) ? draftId : null,
          p_expected_version: UUID_PATTERN.test(draftId) ? version : null,
          p_phone: normalised,
          p_lines: lines,
          p_customer: customer,
          ...(chat ? { p_chat: chat } : {}),
        });
        message = "Draft saved. Get a quote next.";
        break;
      }
      case "draft_quote": {
        if (!UUID_PATTERN.test(draftId)) return { ok: false, message: "This form is out of date. Reload the page." };
        const d = (await run("admin_whatsapp_quote_draft", { p_draft_id: draftId, p_expected_version: version })) as unknown as DraftView;
        message = d.status === "quoted" ? "Quoted from live prices and stock. Check it, then send it." : "Not quotable as is: see the problems on the quote.";
        break;
      }
      case "draft_send":
        if (!UUID_PATTERN.test(draftId)) return { ok: false, message: "This form is out of date. Reload the page." };
        await run("admin_whatsapp_send_quote", { p_draft_id: draftId, p_expected_version: version });
        queued = true;
        message = "Quote queued: the customer gets it with an “Accept quote” button.";
        break;
      case "draft_cancel":
        if (!UUID_PATTERN.test(draftId)) return { ok: false, message: "This form is out of date. Reload the page." };
        await run("admin_whatsapp_cancel_draft", { p_draft_id: draftId, p_expected_version: version });
        message = "Draft cancelled.";
        break;
      case "draft_accept": {
        // The customer accepted in a message: record it and place the order (normal checkout rules).
        if (!UUID_PATTERN.test(draftId)) return { ok: false, message: "This form is out of date. Reload the page." };
        const checkout = getCheckoutConfig().gatewaySecret;
        if (!config.workerSecret || !checkout) return { ok: false, message: "Set WHATSAPP_WORKER_SECRET and CHECKOUT_GATEWAY_SECRET first." };
        const quoteVersion = Number(text(formData, "quoteVersion"));
        const { key, hash } = draftCheckoutKey(config.workerSecret, `staff:${draftId}:${quoteVersion}`);
        const accepted = await run("admin_whatsapp_accept_draft", { p_draft_id: draftId, p_expected_version: version, p_key_hash: byteaHex(hash) });
        if (accepted?.result === "placed") {
          message = `Already placed as ${String(accepted.order_number)}.`;
          break;
        }
        if (accepted?.result !== "accepted") return { ok: false, message: "This quote is out of date: quote it again." };
        const db = supabaseWhatsAppDb(config.workerSecret, checkout);
        const draft = accepted.draft as DraftView;
        const outcome = await placeAcceptedDraft(db, draft, key, (c) =>
          db.enqueueReply(draft.phone, `staff-accept:${draftId}:${quoteVersion}`, { type: "text", text: c.text }, null),
        );
        queued = true;
        message =
          outcome === "placed"
            ? "Order placed (source: WhatsApp). It now waits for confirmation like any other order."
            : outcome === "quote_changed"
              ? "Prices or stock changed since the quote: nothing was ordered. Quote again."
              : "The order couldn’t be placed. The draft is back to editing.";
        if (outcome !== "placed") {
          refresh();
          if (queued && workerEnabled(config)) after(kickWhatsAppWorker);
          return { ok: false, message };
        }
        break;
      }
      default:
        return { ok: false, message: "Unknown action." };
    }
    refresh();
    if (queued && workerEnabled(config)) after(kickWhatsAppWorker);
    return { ok: true, message };
  } catch (error) {
    if (error instanceof ActionError) return { ok: false, message: error.message };
    console.error(`[admin] whatsapp ${action} failed`);
    return { ok: false, message: "That didn’t work. Reload the page and try again." };
  }
}

class ActionError extends Error {}
