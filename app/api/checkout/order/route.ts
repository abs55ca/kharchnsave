import { headers } from "next/headers";
import { after } from "next/server";
import { clientBucket, clientIp } from "@/lib/checkout/client-ip";
import { getCheckoutConfig } from "@/lib/checkout/config";
import { CHECKOUT_KEY_PATTERN } from "@/lib/checkout/input";
import { json, readJson } from "@/lib/checkout/route";
import { customerOrder, logDbError, registerAttempt, resolveCheckout } from "@/lib/checkout/server";
import { getWhatsAppConfig, publicWhatsApp } from "@/lib/whatsapp/config";
import { ORDER_PAGE_CONSENT_VERSION } from "@/lib/whatsapp/consent";
import { getOrderPreference, setOrderPreference } from "@/lib/whatsapp/preferences";
import { kickWhatsAppWorker } from "@/lib/whatsapp/runtime";

/**
 * POST /api/checkout/order  { key, action?: "view" | "settle" | "abandon" | "whatsapp" }
 *
 * The customer's own order, by the private key from their browser (the key
 * travels in the request body, never in a URL). Rate-limited per visitor.
 *
 *   view     the order, or { order: null }
 *   settle   what happened to a submission whose answer was lost:
 *            { state: "placed", order } | { state: "none" | "abandoned" }
 *   abandon  as settle, but if no order exists the key is given up for good,
 *            so no late request can ever place an order with it.
 *
 *   whatsapp { optIn: boolean }  turns WhatsApp order updates on or off for
 *            this order (only while that feature is on)
 *
 * Responses show only the order's own details: first name, the last three
 * digits of the phone number, the city, items and totals. Never the address.
 * "view" also carries the shop's public WhatsApp chat number (when chat links
 * are on) and whether this order gets WhatsApp updates.
 */
export async function POST(request: Request) {
  const config = getCheckoutConfig();
  if (!config.lookupsEnabled || !config.gatewaySecret) return json({ error: "disabled" }, 503);
  const secret = config.gatewaySecret;

  const body = await readJson(request, 1024);
  const key = typeof body?.key === "string" && CHECKOUT_KEY_PATTERN.test(body.key) ? body.key : null;
  const action = body?.action ?? "view";
  if (!key || !["view", "settle", "abandon", "whatsapp"].includes(action as string)) return json({ error: "bad_request" }, 400);
  const whatsapp = publicWhatsApp(getWhatsAppConfig());
  if (action === "whatsapp" && (typeof body?.optIn !== "boolean" || !whatsapp.customerUpdates)) return json({ error: "bad_request" }, 400);

  const attempt = await registerAttempt(secret, clientBucket(clientIp(await headers(), config.clientIp), secret), "lookup");
  if (attempt.error || !attempt.data) {
    logDbError("lookup limit", attempt.error);
    return json({ error: "unavailable" }, 503);
  }
  if (!attempt.data.allowed) return json({ error: "rate_limited" }, 429);

  if (action === "view") {
    const { data, error } = await customerOrder(secret, key);
    if (error) {
      logDbError("order lookup", error);
      return json({ error: "unavailable" }, 503);
    }
    if (!data) return json({ order: null });
    let optedIn: boolean | null = null;
    if (whatsapp.customerUpdates) {
      const preference = await getOrderPreference(secret, key);
      if (preference.error) logDbError("WhatsApp preference", preference.error);
      optedIn = preference.data?.opted_in ?? null;
    }
    return json({ order: data, whatsapp: { chatDigits: whatsapp.chatDigits, updates: whatsapp.customerUpdates, optedIn } });
  }

  if (action === "whatsapp") {
    const saved = await setOrderPreference(secret, key, body!.optIn as boolean, ORDER_PAGE_CONSENT_VERSION, "order_page");
    if (saved.error || !saved.data) {
      logDbError("WhatsApp preference", saved.error);
      return json({ error: "unavailable" }, 503);
    }
    if (saved.data.result === "not_found") return json({ error: "not_found" }, 404);
    // Agreeing may have queued a confirmation request: send it now.
    if (body!.optIn === true) after(kickWhatsAppWorker);
    return json({ optedIn: saved.data.opted_in ?? body!.optIn });
  }

  const { data, error } = await resolveCheckout(secret, key, null, action === "abandon");
  if (error || !data) {
    logDbError("settle", error);
    return json({ error: "unavailable" }, 503);
  }
  return json(data);
}
