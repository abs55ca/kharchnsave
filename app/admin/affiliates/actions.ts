"use server";

import { refresh } from "next/cache";
import type { AgentFormState } from "@/app/admin/agents/actions";
import { affiliatePercentToBp } from "@/lib/affiliates/links";
import { answerForDbError, type BlockedReason } from "@/lib/admin/request-outcome";
import { getAdminClient, type AdminSessionClient } from "@/lib/auth/admin";
import { UUID_PATTERN } from "@/lib/catalog/photos";

/*
 * Affiliate catalogue links, for verified admins
 * (supabase/migrations/20261216120000_affiliate_links.sql). The database
 * checks the admin again, the name, the discount (0-90%) and, for edits, the
 * version the page was loaded with.
 */

const text = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
};

const REFUSALS: Record<string, string> = {
  bad_name: "Give the link a name of 1 to 80 characters.",
  bad_discount: "The discount must be a percentage from 0 to 90, e.g. 25 or 12.5.",
  request_mismatch: "This form was already used for a different link. Reload the page.",
  stale: "This link was changed since the page loaded. Reload the page.",
  not_found: "This link no longer exists. Reload the page.",
};

async function adminClient(): Promise<AdminSessionClient | AgentFormState> {
  const { access, supabase } = await getAdminClient();
  if (supabase) return supabase;
  const blocked: BlockedReason =
    access.status === "signed-out" ? "signed_out" : access.status === "unavailable" ? "unavailable" : "no_access";
  return { ok: false, blocked, message: blocked === "signed_out" ? "You’ve been signed out." : "Admin access required." };
}

const isState = (value: AdminSessionClient | AgentFormState): value is AgentFormState => "ok" in value;

function refused(error: { code?: string; hint?: string; message?: string }): AgentFormState {
  const answer = answerForDbError(error);
  if (answer.uncertain) return { ok: false, uncertain: true, message: null };
  if (answer.blocked) return { ok: false, blocked: answer.blocked, message: null };
  const known = error.hint ? REFUSALS[error.hint] : undefined;
  if (!known) console.error("[admin] Affiliate link change failed:", error.code);
  return { ok: false, message: known ?? "The link couldn’t be saved right now. Try again." };
}

export async function createAffiliateLinkAction(_previous: AgentFormState, formData: FormData): Promise<AgentFormState> {
  const supabase = await adminClient();
  if (isState(supabase)) return supabase;
  const requestId = text(formData, "requestId");
  const name = text(formData, "name");
  const discount = affiliatePercentToBp(text(formData, "discount"));
  if (!UUID_PATTERN.test(requestId)) return { ok: false, message: "This form is out of date. Reload the page." };
  if (!name || name.length > 80) return { ok: false, message: REFUSALS.bad_name };
  if (discount === null) return { ok: false, message: REFUSALS.bad_discount };

  const { data, error } = await supabase.rpc("admin_create_affiliate_link", { p_request_id: requestId, p_name: name, p_discount_bp: discount });
  if (error) return refused(error);
  refresh();
  const link = data as { name: string; replayed?: boolean };
  return { ok: true, done: true, message: `${link.replayed ? "Already created earlier" : "Created"}: “${link.name}”. Copy its link below.` };
}

/** Save name and discount, turn the link on or off, or give it a new address. */
export async function updateAffiliateLinkAction(_previous: AgentFormState, formData: FormData): Promise<AgentFormState> {
  const supabase = await adminClient();
  if (isState(supabase)) return supabase;
  const id = text(formData, "id");
  const version = Number(text(formData, "version"));
  const name = text(formData, "name");
  const discount = affiliatePercentToBp(text(formData, "discount"));
  const intent = text(formData, "intent");
  if (!UUID_PATTERN.test(id) || !Number.isInteger(version) || version < 1 || !["save", "off", "on", "renew"].includes(intent)) {
    return { ok: false, message: "This form is out of date. Reload the page." };
  }
  if (!name || name.length > 80) return { ok: false, message: REFUSALS.bad_name };
  if (discount === null) return { ok: false, message: REFUSALS.bad_discount };
  const active = intent === "off" ? false : intent === "on" ? true : text(formData, "active") === "true";

  const { error } = await supabase.rpc("admin_update_affiliate_link", {
    p_id: id,
    p_expected_version: version,
    p_name: name,
    p_discount_bp: discount,
    p_active: active,
    p_new_token: intent === "renew",
  });
  if (error) return refused(error);
  refresh();
  const message =
    intent === "off"
      ? "Turned off: the link no longer opens."
      : intent === "on"
        ? "Turned on: the link opens again."
        : intent === "renew"
          ? "New link made: the old one no longer opens. Send the new one."
          : "Saved.";
  return { ok: true, done: true, message };
}
