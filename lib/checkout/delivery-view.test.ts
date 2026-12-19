import { describe, expect, it } from "vitest";
import { deliveryView } from "./delivery-view";
import type { Quote } from "./types";

const quote = (over: Partial<Quote> = {}): Quote => ({
  lines: [],
  subtotal_paisa: 400000,
  discount_paisa: 0,
  merchandise_paisa: 400000,
  referral: null,
  delivery_status: "ok",
  delivery_paisa: 30000,
  total_paisa: 430000,
  free_delivery_min_paisa: 499900,
  orders_open: true,
  exact: true,
  ...over,
});

describe("cart delivery estimate", () => {
  it("shows the fee, the total to pay and what's left for free delivery, from the quote", () => {
    expect(deliveryView(200, { quote: quote() }, "Lahore")).toEqual({
      kind: "quoted",
      city: "Lahore",
      deliveryPaisa: 30000,
      discountPaisa: 0,
      totalPaisa: 430000,
      freeDeliveryRemainingPaisa: 99900,
      changed: false,
    });
  });

  it("says Free only when the quote says delivery costs nothing", () => {
    const free = deliveryView(200, { quote: quote({ delivery_paisa: 0, merchandise_paisa: 520000, total_paisa: 520000 }) }, "Karachi");
    expect(free).toMatchObject({ kind: "quoted", deliveryPaisa: 0, freeDeliveryRemainingPaisa: null });
  });

  it("shows no threshold when the rules have none", () => {
    expect(deliveryView(200, { quote: quote({ free_delivery_min_paisa: null }) }, "Lahore")).toMatchObject({ freeDeliveryRemainingPaisa: null });
  });

  it("keeps unknown delivery apart from free", () => {
    expect(deliveryView(503, { error: "disabled" }, "Lahore")).toEqual({ kind: "at_checkout" });
    expect(deliveryView(200, { quote: quote({ delivery_status: "not_configured", delivery_paisa: 0 }) }, "Lahore")).toEqual({ kind: "at_checkout" });
    expect(deliveryView(200, { quote: quote({ delivery_status: "not_served", delivery_paisa: 0 }) }, "Gilgit")).toEqual({ kind: "not_served", city: "Gilgit" });
    expect(deliveryView(429, { error: "rate_limited" }, "Lahore")).toEqual({ kind: "failed" });
    expect(deliveryView(503, { error: "unavailable" }, "Lahore")).toEqual({ kind: "failed" });
  });

  it("notices price or stock changes", () => {
    const line = { sku: "A", status: "sold_out", price_changed: false } as Quote["lines"][number];
    expect(deliveryView(200, { quote: quote({ lines: [line] }) }, "Lahore")).toMatchObject({ changed: true });
  });
});
