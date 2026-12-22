import "server-only";
import { getCheckoutConfig } from "@/lib/checkout/config";
import type { CustomerOrderView } from "@/lib/checkout/types";
import { orderNotification } from "@/lib/email/order-email";
import { getEmailConfig, sendEmail } from "@/lib/email/resend";
import { getWhatsAppConfig, workerEnabled, type WhatsAppConfig } from "./config";
import { supabaseWhatsAppDb } from "./db";
import type { OrderContext } from "./messages";
import { cloudProvider, guardRecipients, mockProvider, type WhatsAppProvider } from "./provider";
import { runWorker, type OwnerEmail, type WorkerSummary } from "./worker";

/*
 * Puts the worker together from the environment. Used by the worker route
 * (scheduled), the webhook (right after a message arrives) and checkout
 * (right after an order), so alerts and replies don't wait for the next
 * minute. Running it twice at once is safe: jobs are claimed.
 */

export function providerFor(config: WhatsAppConfig): WhatsAppProvider {
  const inner =
    config.provider === "cloud" && config.accessToken && config.phoneNumberId
      ? cloudProvider({
          baseUrl: config.graphBaseUrl,
          version: config.graphVersion,
          phoneNumberId: config.phoneNumberId,
          accessToken: config.accessToken,
        })
      : mockProvider();
  return guardRecipients(inner, config);
}

/** The same email checkout sends (same idempotency key, so Resend sends it at most once a day). */
export function emailView(o: OrderContext & { address?: string; landmark?: string | null; delivery_note?: string | null }) {
  const order: CustomerOrderView = {
    order_number: o.order_number,
    status: o.status,
    payment_status: o.payment_status as CustomerOrderView["payment_status"],
    placed_at: o.created_at,
    hold_expires_at: o.hold_expires_at,
    first_name: o.customer_name.split(" ")[0] ?? "",
    phone_last_digits: o.customer_phone.slice(-3),
    city: o.city,
    courier: o.courier,
    tracking_number: o.tracking_number,
    subtotal_paisa: o.subtotal_paisa,
    discount_paisa: o.discount_paisa,
    referral_code: null,
    delivery_paisa: o.delivery_paisa,
    total_paisa: o.total_paisa,
    items: o.items.map((i) => ({ ...i, discount_paisa: 0 })),
  };
  const customer = {
    name: o.customer_name,
    phone: o.customer_phone,
    city: o.city,
    address: o.address ?? "",
    landmark: o.landmark ?? null,
    note: o.delivery_note ?? null,
  };
  return { order, customer };
}

export const ownerEmailFallback: OwnerEmail = async (o) => {
  const email = getEmailConfig();
  if (!email) return "none_configured";
  const { order, customer } = emailView(o);
  const message = orderNotification(order, customer, process.env.URL ?? getWhatsAppConfig().publicOrigin);
  const sent = await sendEmail(email, { ...message, idempotencyKey: message.idempotencyKey ?? `order-${o.order_number}` });
  return sent.ok ? "email_sent" : "email_failed";
};

export async function runWhatsAppWorker(budgetMs = 15_000): Promise<WorkerSummary | null> {
  const config = getWhatsAppConfig();
  if (!workerEnabled(config) || !config.workerSecret) return null;
  const db = supabaseWhatsAppDb(config.workerSecret, getCheckoutConfig().gatewaySecret);
  const summary = await runWorker({ db, provider: providerFor(config), config, ownerEmail: ownerEmailFallback, budgetMs });
  if (summary.failed || summary.uncertain || summary.eventErrors) {
    console.error(
      `[whatsapp] worker: ${summary.sent} sent, ${summary.failed} failed, ${summary.uncertain} uncertain, ${summary.eventErrors} event errors`,
    );
  }
  return summary;
}

/** Best effort, after a response: never throws. */
export async function kickWhatsAppWorker(): Promise<void> {
  try {
    await runWhatsAppWorker(8_000);
  } catch {
    console.error("[whatsapp] worker run failed");
  }
}
