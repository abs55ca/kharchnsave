import { describe, expect, it } from "vitest";
import type { CustomerOrderView } from "@/lib/checkout/types";
import { orderNotification } from "./order-email";

const order: CustomerOrderView = {
  order_number: "KO-100042",
  status: "awaiting_confirmation",
  payment_status: "pending",
  placed_at: "2026-11-25T10:30:00Z",
  hold_expires_at: "2026-11-26T10:30:00Z",
  first_name: "Ayesha",
  phone_last_digits: "4567",
  city: "Lahore",
  courier: null,
  tracking_number: null,
  subtotal_paisa: 692500,
  discount_paisa: 69250,
  referral_code: "AGENT10",
  delivery_paisa: 0,
  total_paisa: 623250,
  items: [
    { name: "Avia Sneakers — Blush Pink", brand: "Avia", size_eu: 32, item_status: "new", condition: "new", quantity: 1, unit_price_paisa: 364125, line_total_paisa: 364125, discount_paisa: 0 },
    { name: "Princess High-Tops — White", brand: "Unbranded", size_eu: 30, item_status: "new", condition: "new", quantity: 1, unit_price_paisa: 328375, line_total_paisa: 328375, discount_paisa: 0 },
  ],
};
const customer = { name: "Ayesha Khan", phone: "+923001234567", city: "Lahore", address: "House 12, Street 4, Model Town", landmark: "Near the park", note: null };

describe("orderNotification", () => {
  const mail = orderNotification(order, customer, "https://kharchnsave.netlify.app/");

  it("has the order number, total and city in the subject, and is sent once per order", () => {
    expect(mail.subject).toBe("New order KO-100042: Rs. 6,232.50, Lahore");
    expect(mail.idempotencyKey).toBe("order-KO-100042");
  });

  it("has everything needed to confirm it: customer, items, money, hold time and the admin link", () => {
    expect(mail.text).toContain("Placed 25 Nov 2026, 3:30 pm (Pakistan time)");
    expect(mail.text).toContain("Phone: +923001234567");
    expect(mail.text).toContain("Address: House 12, Street 4, Model Town");
    expect(mail.text).toContain("Landmark: Near the park");
    expect(mail.text).not.toContain("Delivery note");
    // No brand repeated, no "Unbranded".
    expect(mail.text).toContain("- 1 × Avia Sneakers — Blush Pink, EU 32 (new): Rs. 3,641.25");
    expect(mail.text).toContain("- 1 × Princess High-Tops — White, EU 30 (new): Rs. 3,283.75");
    expect(mail.text).toContain("Referral discount (AGENT10): −Rs. 692.50");
    expect(mail.text).toContain("Delivery: Free");
    expect(mail.text).toContain("Total to collect: Rs. 6,232.50");
    expect(mail.text).toContain("Items are held until 26 Nov 2026, 3:30 pm.");
    expect(mail.text).toContain("https://kharchnsave.netlify.app/admin/orders");
  });
});
