import type { Quote } from "./types";

/*
 * What the cart says about delivery, from the checkout quote
 * (/api/checkout/quote). Unknown is never shown as free: only a quote that
 * says delivery costs 0 is "Free". The free-delivery threshold and the
 * remaining amount come from the quote (the database's delivery rules).
 */

export type DeliveryView =
  | { kind: "enter_city" }
  | { kind: "checking" }
  | { kind: "at_checkout" }
  | { kind: "failed" }
  | { kind: "not_served"; city: string }
  | {
      kind: "quoted";
      city: string;
      deliveryPaisa: number;
      discountPaisa: number;
      totalPaisa: number;
      /** How much more for free delivery, or null when there's no threshold or it's already free. */
      freeDeliveryRemainingPaisa: number | null;
      /** A price or stock change since the item was added: checkout shows the update. */
      changed: boolean;
    };

export function deliveryView(status: number, body: { quote?: Quote; error?: string } | null, city: string): DeliveryView {
  // Checkout is switched off: the quote isn't available, so delivery is worked out at checkout.
  if (status === 503 && body?.error === "disabled") return { kind: "at_checkout" };
  const quote = status >= 200 && status < 300 ? body?.quote : undefined;
  if (!quote) return { kind: "failed" };
  switch (quote.delivery_status) {
    case "not_configured":
      return { kind: "at_checkout" };
    case "city_required":
      return { kind: "enter_city" };
    case "not_served":
      return { kind: "not_served", city };
    case "ok": {
      const min = quote.free_delivery_min_paisa;
      const remaining = min !== null && quote.delivery_paisa > 0 ? min - quote.merchandise_paisa : 0;
      return {
        kind: "quoted",
        city,
        deliveryPaisa: quote.delivery_paisa,
        discountPaisa: quote.discount_paisa,
        totalPaisa: quote.total_paisa,
        freeDeliveryRemainingPaisa: remaining > 0 ? remaining : null,
        changed: quote.lines.some((l) => l.status !== "ok" || l.price_changed),
      };
    }
    default:
      return { kind: "failed" };
  }
}

/* The city typed in the cart, carried into checkout on this device (this tab only). */
const CITY_KEY = "kns-delivery-city";

export function readSavedCity(): string {
  try {
    return window.sessionStorage.getItem(CITY_KEY) ?? "";
  } catch {
    return "";
  }
}

export function saveCity(city: string) {
  try {
    if (city.trim()) window.sessionStorage.setItem(CITY_KEY, city.slice(0, 60));
    else window.sessionStorage.removeItem(CITY_KEY);
  } catch {
    // Storage unavailable: the city just isn't carried over.
  }
}
