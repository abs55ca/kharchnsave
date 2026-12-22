"use client";

import { useState } from "react";
import { ChatIcon } from "@/components/icons";
import { consentText } from "@/lib/whatsapp/consent";
import { trackingDraft, whatsappLink } from "@/lib/whatsapp/links";

export type OrderWhatsAppInfo = { chatDigits: string | null; updates: boolean; optedIn: boolean | null };

/**
 * The order page's main WhatsApp button: opens a chat with the shop's public
 * number and a ready message naming the order ("… order #KO-123456 …").
 * Only the public order reference: never this page's private link, the
 * name, phone or address. Nothing when chat links are off.
 */
export function TrackOnWhatsApp({ info, orderNumber }: { info: OrderWhatsAppInfo; orderNumber: string }) {
  const href = whatsappLink(info.chatDigits, trackingDraft(orderNumber));
  if (!href) return null;
  return (
    <div className="mt-5" data-testid="track-on-whatsapp">
      <a href={href} target="_blank" rel="noopener noreferrer" className="btn btn-forest h-12 w-full text-base sm:w-auto sm:px-6">
        <ChatIcon width={20} height={20} aria-hidden="true" />
        Track order on WhatsApp
      </a>
      <p className="mt-2 text-xs text-muted">Opens WhatsApp with your order number {orderNumber} already written. Just press send.</p>
    </div>
  );
}

/**
 * The WhatsApp updates switch on the customer's own order page (only while
 * customer messages are on). Saved with the wording shown (order-page-v1).
 */
export function OrderWhatsApp({ info, phoneEnding, orderKey }: { info: OrderWhatsAppInfo; phoneEnding: string; orderKey: string }) {
  const [optedIn, setOptedIn] = useState(info.optedIn === true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!info.updates) return null;

  async function change(next: boolean) {
    // Shown at once; put back if it doesn't save.
    setOptedIn(next);
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/checkout/order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: orderKey, action: "whatsapp", optIn: next }),
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      const body = (await response.json()) as { optedIn: boolean };
      setOptedIn(body.optedIn);
    } catch {
      setOptedIn(!next);
      setError("That didn’t save. Try again in a moment.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-5 rounded-md border border-line p-4 text-sm" data-testid="order-whatsapp">
      <p className="font-semibold">WhatsApp updates</p>
      <label className="mt-3 flex items-start gap-3 leading-relaxed">
        <input
          type="checkbox"
          className="mt-1 size-4 shrink-0 accent-forest"
          checked={optedIn}
          disabled={saving}
          onChange={(e) => void change(e.target.checked)}
        />
        <span>{consentText(`the number ending ${phoneEnding}`)}</span>
      </label>
      {error ? (
        <p className="mt-2 text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
