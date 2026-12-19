"use client";

import Link from "next/link";
import { useCart } from "@/components/cart/cart-provider";
import type { Product } from "@/lib/catalog/types";
import { ProductGrid } from "./product-card";

/**
 * "More in EU 42": other buyable listings in exactly this size (never a
 * nearby one), ranked on the server (lib/catalog/merchandising.ts,
 * moreInSize). Anything already in the cart is left out here, on the device
 * that holds the cart. With no exact matches it says so and offers a way to
 * change size or a clearly labelled broader collection.
 */
export function MoreInSize({
  products,
  limit,
  title,
  viewAll,
  broader,
  changeSizeHref,
  headingId,
}: {
  products: Product[];
  limit: number;
  title: string;
  viewAll: { href: string; label: string };
  broader: { href: string; label: string };
  changeSizeHref: string;
  headingId: string;
}) {
  const { lines, hydrated } = useCart();
  const inCart = new Set(lines.map((l) => l.productId));
  const shown = (hydrated ? products.filter((p) => !inCart.has(p.id)) : products).slice(0, limit);

  return (
    <section aria-labelledby={headingId}>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <h2 id={headingId} className="text-xl font-bold md:text-2xl">
          {title}
        </h2>
        {shown.length > 0 ? (
          <Link href={viewAll.href} className="text-sm font-semibold text-forest link-underline">
            {viewAll.label}
          </Link>
        ) : null}
      </div>
      {shown.length > 0 ? (
        <ProductGrid products={shown} />
      ) : (
        <div className="rounded-lg border border-dashed border-line px-6 py-8 text-center">
          <p className="text-sm text-ink/85">Nothing else is available in this exact size right now.</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link href={changeSizeHref} className="btn btn-forest h-11">
              Change size
            </Link>
            <Link href={broader.href} className="btn btn-outline h-11">
              {broader.label}
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}
