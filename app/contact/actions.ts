"use server";

import { headers } from "next/headers";
import { clientIp } from "@/lib/checkout/client-ip";
import { getCheckoutConfig } from "@/lib/checkout/config";
import { CHECKOUT_KEY_PATTERN } from "@/lib/checkout/input";
import { CONTACT_TURNSTILE_ACTION, verifyTurnstile } from "@/lib/checkout/turnstile";
import { contactEmail, validateContact, type ContactErrors, type ContactInput } from "@/lib/contact/input";
import { placedAt } from "@/lib/email/order-email";
import { getEmailConfig, sendEmail } from "@/lib/email/resend";

/*
 * Sends a contact-form message to the shop's inbox (lib/email/resend.ts). A
 * Server Action is a public endpoint, so everything is checked again here:
 * the fields, the Cloudflare check (its own action, bound to this form's key)
 * and a hidden field people never fill in. The form's key is also the email's
 * idempotency key, so a retry never sends it twice. Nothing personal is logged.
 */

export type ContactResult =
  | { status: "sent" }
  | { status: "invalid"; errors: ContactErrors }
  | { status: "verify_again" | "verify_failed" | "unavailable" | "error" };

export async function sendContactMessage(input: Partial<ContactInput> & { key?: unknown; token?: unknown; website?: unknown }): Promise<ContactResult> {
  const config = getCheckoutConfig();
  const email = getEmailConfig();
  if (!email || !config.turnstileSiteKey || !config.turnstileSecret) return { status: "unavailable" };

  const key = typeof input.key === "string" && CHECKOUT_KEY_PATTERN.test(input.key) ? input.key : null;
  if (!key) return { status: "error" };
  // The hidden field: only bots fill it in. They're told it worked, and nothing is sent.
  if (typeof input.website === "string" && input.website.trim() !== "") return { status: "sent" };

  const checked = validateContact(input);
  if (!checked.ok) return { status: "invalid", errors: checked.errors };

  const token = typeof input.token === "string" ? input.token : "";
  const verified = await verifyTurnstile(token, {
    secret: config.turnstileSecret,
    checkoutKey: key,
    remoteIp: config.clientIp ? clientIp(await headers(), config.clientIp) : null,
    hostnames: config.turnstileHostnames,
    allowTestingKeys: config.turnstileTestingKeys,
    action: CONTACT_TURNSTILE_ACTION,
  });
  if (!verified.ok) {
    return { status: verified.reason === "expired" ? "verify_again" : verified.reason === "invalid" ? "verify_failed" : "unavailable" };
  }

  const sent = await sendEmail(email, { ...contactEmail(checked.message, placedAt(new Date().toISOString())), idempotencyKey: `contact-${key}` });
  if (!sent.ok) {
    console.error("[contact] email not sent:", sent.reason);
    return { status: sent.reason === "rejected" ? "unavailable" : "error" };
  }
  return { status: "sent" };
}
