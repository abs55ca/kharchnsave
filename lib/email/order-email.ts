import type { Customer } from "@/lib/checkout/input";
import type { CustomerOrderView } from "@/lib/checkout/types";
import { formatPrice } from "@/lib/format";
import type { EmailMessage } from "./resend";

/*
 * The owner's "new order" email: everything needed to call the customer and
 * confirm, in plain text. Sent once per order (its number is the idempotency
 * key), after the order is saved; it never holds an order up.
 */

const money = (paisa: number) => formatPrice(paisa / 100);

export function placedAt(iso: string): string {
  // e.g. "25 Nov 2026, 3:30 pm".
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso));
}

export function orderNotification(order: CustomerOrderView, customer: Customer, siteUrl: string): EmailMessage {
  const units = order.items.reduce((n, i) => n + i.quantity, 0);
  const lines = order.items.map((i) => {
    const brand = i.brand && i.brand.trim().toLowerCase() !== "unbranded" && !i.name.toLowerCase().startsWith(i.brand.toLowerCase()) ? `${i.brand} ` : "";
    return `- ${i.quantity} × ${brand}${i.name}, EU ${i.size_eu} (${i.item_status === "preloved" ? "pre-loved" : "new"}): ${money(i.line_total_paisa)}`;
  });
  const text = [
    `New order ${order.order_number}`,
    `Placed ${placedAt(order.placed_at)} (Pakistan time). Cash on delivery.`,
    "",
    "Customer",
    `Name: ${customer.name}`,
    `Phone: ${customer.phone}`,
    `City: ${customer.city}`,
    `Address: ${customer.address}`,
    ...(customer.landmark ? [`Landmark: ${customer.landmark}`] : []),
    ...(customer.note ? [`Delivery note: ${customer.note}`] : []),
    "",
    `Items (${units})`,
    ...lines,
    "",
    `Subtotal: ${money(order.subtotal_paisa)}`,
    ...(order.discount_paisa > 0 ? [`Referral discount${order.referral_code ? ` (${order.referral_code})` : ""}: −${money(order.discount_paisa)}`] : []),
    `Delivery: ${order.delivery_paisa > 0 ? money(order.delivery_paisa) : "Free"}`,
    `Total to collect: ${money(order.total_paisa)}`,
    "",
    ...(order.hold_expires_at ? [`Items are held until ${placedAt(order.hold_expires_at)}. Confirm the order before then.`] : []),
    `Open it in the admin: ${siteUrl.replace(/\/$/, "")}/admin/orders`,
  ].join("\n");
  return {
    subject: `New order ${order.order_number}: ${money(order.total_paisa)}, ${customer.city}`,
    text,
    idempotencyKey: `order-${order.order_number}`,
  };
}
