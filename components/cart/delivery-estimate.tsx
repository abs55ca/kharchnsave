"use client";

import { useEffect, useId, useRef, useState } from "react";
import { orderLinesFromCart } from "@/lib/checkout/input";
import { deliveryView, readSavedCity, saveCity, type DeliveryView } from "@/lib/checkout/delivery-view";
import type { Quote } from "@/lib/checkout/types";
import { formatPrice } from "@/lib/format";
import { useCart } from "./cart-provider";

const rupees = (paisa: number) => formatPrice(paisa / 100);

/**
 * "Enter your city to check delivery": the same live quote checkout uses
 * (/api/checkout/quote), so the fee and the total to pay on delivery come
 * from the shop's own delivery rules, never from here. Re-checked when the
 * city or the cart changes; an older answer never replaces a newer one.
 * When quoting isn't available it says delivery is calculated at checkout,
 * which stays the final word. The city is carried into checkout.
 */
export function DeliveryEstimate() {
  const { lines, hydrated } = useCart();
  const inputId = useId();
  // Rendered only once the saved cart is read on this device (CartPageView), so storage is available here.
  const [city, setCity] = useState(readSavedCity);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ key: string; view: DeliveryView } | null>(null);
  const latest = useRef(0);

  const trimmed = city.trim();
  const linesJson = JSON.stringify(orderLinesFromCart(lines));
  const key = `${trimmed}|${linesJson}|${retry}`;
  const ready = hydrated && lines.length > 0 && trimmed.length >= 2;

  useEffect(() => {
    if (!ready) return;
    const request = ++latest.current;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch("/api/checkout/quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lines: JSON.parse(linesJson), city: trimmed, referral_code: null }),
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (response) => {
          const body = (await response.json().catch(() => null)) as { quote?: Quote; error?: string } | null;
          if (request !== latest.current) return; // a newer check is on its way
          setResult({ key, view: deliveryView(response.status, body, trimmed) });
        })
        .catch((error) => {
          if (request !== latest.current || (error as Error)?.name === "AbortError") return;
          setResult({ key, view: { kind: "failed" } });
        });
    }, 600);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [ready, key, linesJson, trimmed]);

  // Only an answer for exactly this city and cart is shown; anything older reads as "checking".
  const view: DeliveryView = !ready ? { kind: "enter_city" } : result?.key === key ? result.view : { kind: "checking" };

  return (
    <div className="space-y-2 border-t border-line pt-3">
      <label htmlFor={inputId} className="block text-sm font-semibold">
        Enter your city to check delivery
      </label>
      <input
        id={inputId}
        value={city}
        onChange={(e) => {
          setCity(e.target.value);
          saveCity(e.target.value);
        }}
        autoComplete="address-level2"
        maxLength={60}
        placeholder="e.g. Lahore"
        className="h-11 w-full rounded-md border border-line bg-white px-3 text-base focus:border-forest focus:outline-none"
      />
      <div aria-live="polite" className="min-h-5 text-sm">
        <Result view={view} onRetry={() => setRetry((n) => n + 1)} />
      </div>
    </div>
  );
}

function Result({ view, onRetry }: { view: DeliveryView; onRetry: () => void }) {
  switch (view.kind) {
    case "enter_city":
      return <p className="text-muted">Delivery depends on your city.</p>;
    case "checking":
      return <p className="text-muted">Checking delivery…</p>;
    case "at_checkout":
      return <p className="text-muted">Delivery is calculated at checkout.</p>;
    case "not_served":
      return <p className="font-medium text-danger">We don&apos;t deliver to {view.city} yet.</p>;
    case "failed":
      return (
        <p className="text-muted">
          We couldn&apos;t check delivery just now. It&apos;s shown at checkout.{" "}
          <button type="button" onClick={onRetry} className="font-semibold text-forest link-underline">
            Try again
          </button>
        </p>
      );
    case "quoted":
      return (
        <dl className="space-y-1.5">
          <div className="flex justify-between gap-3">
            <dt className="text-muted">Delivery to {view.city}</dt>
            <dd className="font-medium">{view.deliveryPaisa === 0 ? "Free" : rupees(view.deliveryPaisa)}</dd>
          </div>
          {view.discountPaisa > 0 ? (
            <div className="flex justify-between gap-3">
              <dt className="text-muted">Discount</dt>
              <dd>−{rupees(view.discountPaisa)}</dd>
            </div>
          ) : null}
          <div className="flex justify-between gap-3 border-t border-line pt-2 text-base font-bold">
            <dt>Pay on delivery</dt>
            <dd>{rupees(view.totalPaisa)}</dd>
          </div>
          {view.freeDeliveryRemainingPaisa !== null ? (
            <p className="text-xs text-forest">
              Add {rupees(view.freeDeliveryRemainingPaisa)} more for free delivery.
            </p>
          ) : null}
          {view.changed ? (
            <p className="text-xs text-danger">Something in your cart has changed. Checkout shows the updated order.</p>
          ) : null}
          <p className="text-xs text-muted">Checked just now. Checkout confirms the final amount; your cart doesn&apos;t hold stock.</p>
        </dl>
      );
  }
}
