import "server-only";
import { withDbRetry } from "@/lib/db/retry";
import { getSupabase } from "@/lib/supabase/server";

/*
 * The customer's WhatsApp-updates answer for their own order, by the order's
 * private key (checkout gateway secret, like the other checkout calls).
 */

export type PreferenceView = { opted_in: boolean | null; phone_last_digits: string };

export async function setOrderPreference(secret: string, key: string, optedIn: boolean, copyVersion: string, source: "checkout" | "order_page") {
  return withDbRetry<{ result: "saved" | "unchanged" | "not_found"; opted_in?: boolean }>(async () => {
    const r = await getSupabase().rpc("whatsapp_set_order_preference", {
      p_gateway_key: secret, p_request_key: key, p_opted_in: optedIn, p_copy_version: copyVersion, p_source: source,
    });
    return { data: r.data ?? null, error: r.error };
  });
}

export async function getOrderPreference(secret: string, key: string) {
  return withDbRetry<PreferenceView | null>(async () => {
    const r = await getSupabase().rpc("whatsapp_order_preference", { p_gateway_key: secret, p_request_key: key });
    return { data: r.data ?? null, error: r.error };
  });
}
