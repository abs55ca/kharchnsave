/* Synthetic test data for the WhatsApp tests (no real people, numbers or ids). */

import type { OrderContext } from "./messages";

export const IDS = { wabaId: "102290129340398", phoneNumberId: "106540352242922" };

export function sampleOrder(over: Partial<OrderContext> = {}): OrderContext {
  return {
    id: "6f1f0d5e-0000-4000-8000-000000000001",
    order_number: "KO-100123",
    version: 3,
    status: "awaiting_confirmation",
    payment_status: "pending",
    source: "website",
    created_at: "2026-12-21T10:00:00.000Z",
    hold_expires_at: "2026-12-22T10:00:00.000Z",
    customer_name: "Ayesha Khan",
    customer_phone: "+923001234567",
    city: "Lahore",
    courier: null,
    tracking_number: null,
    tracking_url: null,
    dispatched_at: null,
    delivered_at: null,
    cancel_reason: null,
    subtotal_paisa: 500000,
    discount_paisa: 0,
    delivery_paisa: 30000,
    total_paisa: 530000,
    items: [{ name: "Air Max 90", brand: "Nike", sku: "KNS-1-42", size_eu: 42, item_status: "preloved", condition: "like_new", quantity: 1, unit_price_paisa: 500000, line_total_paisa: 500000 }],
    whatsapp_updates: true,
    proactive_allowed: true,
    confirm_prompted_at: null,
    ...over,
  };
}

/** A payload shaped like Meta's (synthetic numbers and ids). */
/** A synthetic business-scoped user ID (a customer whose number is hidden). */
export const HIDDEN = "PK.1a2b3c4d5e6f7a8b9c0d";

export function samplePayload(over: { waba?: string; phoneId?: string; messages?: unknown[]; statuses?: unknown[]; contacts?: unknown[] } = {}) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: over.waba ?? IDS.wabaId,
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "15550000000", phone_number_id: over.phoneId ?? IDS.phoneNumberId },
              contacts: over.contacts ?? [{ profile: { name: "Test Customer" }, wa_id: "923001234567" }],
              ...(over.messages ? { messages: over.messages } : {}),
              ...(over.statuses ? { statuses: over.statuses } : {}),
            },
          },
        ],
      },
    ],
  };
}
