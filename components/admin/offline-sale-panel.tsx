"use client";

import Link from "@/components/admin/admin-link";
import { useState } from "react";
import { recordOfflineSaleAction, type OfflineSaleState } from "@/app/admin/products/actions";
import { SubmitButton, useRequestAction } from "@/components/admin/agent-forms";
import { formatPrice } from "@/lib/format";

/*
 * "Sold outside the website" on a product's edit page: for a pair sold in
 * person, on WhatsApp or Instagram. It records the sale the way a sale in
 * the shop is recorded (recordOfflineSaleAction): a completed, paid order
 * under Orders, and the pair taken out of stock, so the website shows it as
 * sold straight away. The database checks the stock and the price again.
 */

export type OfflineSaleSize = { sku: string; size: string; stock: number; reserved: number };

const rupees = (paisa: number) => formatPrice(paisa / 100);

export function OfflineSalePanel({
  productId,
  itemCode,
  preloved,
  published,
  pricePaisa,
  sizes,
}: {
  productId: string;
  itemCode: string;
  preloved: boolean;
  published: boolean;
  /** What a customer pays now: the sale price while one is set, else the price. */
  pricePaisa: number;
  sizes: OfflineSaleSize[];
}) {
  const inStock = sizes.filter((s) => s.stock > 0);
  const held = sizes.reduce((n, s) => n + s.reserved, 0);
  const [sku, setSku] = useState(inStock[0]?.sku ?? "");
  const [quantity, setQuantity] = useState(1);
  const r = useRequestAction(recordOfflineSaleAction, { label: "Mark as sold", storageKey: `offline-sale:${productId}` });
  const state = r.state as OfflineSaleState;
  const price = state.currentPricePaisa ?? pricePaisa;
  const chosen = inStock.find((s) => s.sku === sku) ?? inStock[0];
  const count = Math.min(Math.max(1, quantity), chosen?.stock ?? 1);
  const total = price * count;

  const question = preloved
    ? `Mark ${itemCode} (EU ${chosen?.size}) as sold for ${rupees(price)}?`
    : `Record ${count} × EU ${chosen?.size} of ${itemCode} as sold, ${rupees(total)} in total?`;

  return (
    <section aria-labelledby="offline-sale-heading" className="rounded-lg border border-line p-4 md:p-5">
      <h2 id="offline-sale-heading" className="text-lg font-bold">Sold outside the website</h2>
      <p className="mt-1 text-sm">
        Sold in person, on WhatsApp or on Instagram? Record it here. It’s saved as a paid, completed order (listed under{" "}
        <Link href="/admin/orders" className="underline">Orders</Link> as an in-store sale), and the{" "}
        {preloved ? "pair comes" : "pairs come"} off the website straight away.
      </p>

      {chosen || r.unconfirmed ? (
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            if (!r.unconfirmed && !window.confirm(`${question}\n\nIt comes off the website, and the sale is recorded as an order. This can’t be undone here.`)) {
              e.preventDefault();
              return;
            }
            r.onSubmit(e);
          }}
        >
          <input type="hidden" name="requestId" value={r.requestId} />
          <input type="hidden" name="productId" value={productId} />
          <input type="hidden" name="sku" value={chosen?.sku ?? ""} />
          <input type="hidden" name="quantity" value={count} />
          <input type="hidden" name="unitPricePaisa" value={price} />

          {!preloved && chosen ? (
            <div className="flex flex-wrap gap-4">
              <div>
                <label htmlFor="offline-sale-size" className="mb-1 block text-sm font-semibold">Size</label>
                <select
                  id="offline-sale-size"
                  value={chosen.sku}
                  onChange={(e) => {
                    setSku(e.target.value);
                    setQuantity(1);
                  }}
                  className="h-11 rounded-md border border-line bg-white px-3 text-sm focus:border-forest focus:outline-none"
                >
                  {inStock.map((s) => (
                    <option key={s.sku} value={s.sku}>
                      EU {s.size} ({s.stock} in stock)
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="offline-sale-quantity" className="mb-1 block text-sm font-semibold">Pairs sold</label>
                <input
                  id="offline-sale-quantity"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={chosen.stock}
                  value={quantity}
                  onChange={(e) => setQuantity(Number(e.target.value) || 1)}
                  className="h-11 w-24 rounded-md border border-line bg-white px-3 text-sm focus:border-forest focus:outline-none"
                />
              </div>
            </div>
          ) : null}

          <p className="text-sm">
            Recorded at the website’s current price: <strong>{rupees(price)}</strong>
            {!preloved && count > 1 ? <> × {count} = <strong>{rupees(total)}</strong></> : null}.{" "}
            <span className="text-muted">Sold for a different amount? Change the price above and save it first.</span>
          </p>
          {!published ? (
            <p className="text-sm text-muted">
              This product isn’t published. It can only be recorded as sold if Settings → In-store sales → “Sell draft or archived
              products in the shop” is Yes.
            </p>
          ) : null}
          <SubmitButton
            r={r}
            label={preloved ? `Mark as sold (${rupees(price)})` : `Record sale (${rupees(total)})`}
            busy="Recording…"
            className="btn btn-forest h-11"
          />
        </form>
      ) : (
        <p role="status" className="mt-3 text-sm font-medium">
          {held > 0
            ? "Nothing to sell: it’s held for an online order. Cancel or complete that order under Orders first."
            : preloved
              ? "Sold: this pair is out of stock."
              : "Sold out: no size has stock."}
        </p>
      )}

      {state.message ? (
        <p aria-live="polite" className={`mt-3 text-sm ${state.ok ? "text-forest" : "font-medium text-danger"}`}>
          {state.message}
          {state.done && state.orderId ? (
            <>
              {" "}
              <Link href={`/admin/orders/${state.orderId}`} className="underline">Open the order</Link>
            </>
          ) : null}
        </p>
      ) : null}
    </section>
  );
}
