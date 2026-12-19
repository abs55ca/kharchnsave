/*
 * Public support channels, shown when the contact form can't send (and on
 * Delivery & Returns). Only what the owner has deliberately made public is
 * shown, from server-side settings (set them on the host, never in code):
 *
 *   SUPPORT_WHATSAPP   the shop's PUBLIC WhatsApp business number, digits in
 *                      international form without "+", e.g. 923001234567
 *   SUPPORT_EMAIL      a PUBLIC support address, e.g. help@kharchnsave.pk
 *
 * Unset (the default): nothing is shown and the page says so plainly. Never
 * put a private number or the order-notification address here: both are
 * shown to everyone.
 */

import { isEmailAddress } from "./email-format";

export type SupportChannel = { kind: "whatsapp" | "email"; label: string; href: string; display: string };

const WHATSAPP = /^[1-9]\d{9,14}$/;

export function getPublicSupport(env: Record<string, string | undefined> = process.env): SupportChannel[] {
  const channels: SupportChannel[] = [];
  const wa = env.SUPPORT_WHATSAPP?.trim().replace(/^\+/, "");
  if (wa && WHATSAPP.test(wa)) {
    channels.push({ kind: "whatsapp", label: "Message us on WhatsApp", href: `https://wa.me/${wa}`, display: `+${wa}` });
  }
  const email = env.SUPPORT_EMAIL?.trim();
  if (email && isEmailAddress(email)) {
    channels.push({ kind: "email", label: "Email us", href: `mailto:${email}`, display: email });
  }
  return channels;
}

/** Why messages can't be sent, by setting name only (for the owner; never shown to shoppers). */
export function contactFormProblems(
  config: { turnstileSiteKey: string | null; turnstileSecret: string | null },
  emailConfigured: boolean,
): string[] {
  return [
    ...(config.turnstileSiteKey ? [] : ["TURNSTILE_SITE_KEY"]),
    ...(config.turnstileSecret ? [] : ["TURNSTILE_SECRET_KEY"]),
    ...(emailConfigured ? [] : ["RESEND_API_KEY / NOTIFY_EMAIL"]),
  ];
}
