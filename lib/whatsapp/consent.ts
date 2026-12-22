/*
 * The WhatsApp updates opt-in, exactly as shown. The version is saved with
 * each answer (whatsapp_order_preferences.copy_version): change the version
 * whenever the wording changes. It covers order confirmation and delivery
 * updates only, never marketing.
 */

export const CHECKOUT_CONSENT_VERSION = "checkout-v1";
export const ORDER_PAGE_CONSENT_VERSION = "order-page-v1";

export function consentText(number: string): string {
  return `Send me order confirmation and delivery updates from Kharch n Save on WhatsApp at ${number}. I can reply STOP anytime.`;
}

/** "+92 300 1234567" for a valid Pakistani mobile, else null. */
export function displayPakistanMobile(e164: string | null): string | null {
  const m = e164 ? /^\+92(3\d{2})(\d{7})$/.exec(e164) : null;
  return m ? `+92 ${m[1]} ${m[2]}` : null;
}
