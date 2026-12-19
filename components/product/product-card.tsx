import Image from "next/image";
import Link from "next/link";
import { CONDITION_LABELS } from "@/lib/catalog/labels";
import { showsLightUpBadge } from "@/lib/catalog/light-up";
import { isInStock, productHref, sizeLabel } from "@/lib/catalog/product-utils";
import type { Product } from "@/lib/catalog/types";
import { kidsAgeLabel } from "@/lib/sizes";
import { LightUpBadge, SoldStamp, StatusBadge } from "./badges";
import { ProductPrice } from "./product-price";
import { sharpPhone } from "@/lib/image-sizes";

// Phones: two columns, each half the screen less the page padding and the gap (22px).
export const PRODUCT_GRID_SIZES = `(min-width: 1280px) 290px, (min-width: 1024px) 30vw, (min-width: 768px) 33vw, ${sharpPhone("50vw - 22px")}, calc(50vw - 22px)`;

/**
 * `eager`: the card is in the first row the page shows, where the largest
 * image (LCP) usually is: load its photo at once, at high priority, instead
 * of lazily. Every other card stays lazy.
 */
export function ProductCard({ product, eager = false }: { product: Product; eager?: boolean }) {
  const image = product.images[0];
  const inStock = isInStock(product);
  const kidsAge = product.department === "kids" ? kidsAgeLabel(product.variants.map((v) => v.size)) : null;

  return (
    <article className="group relative flex flex-col rounded-md has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-4 has-[a:focus-visible]:outline-forest">
      <div className="relative aspect-square overflow-hidden rounded-md bg-cream">
        <Image
          src={image.src}
          alt={image.alt}
          fill
          sizes={PRODUCT_GRID_SIZES}
          {...(eager ? { loading: "eager" as const, fetchPriority: "high" as const } : {})}
          className={`object-cover transition-transform duration-300 motion-safe:group-hover:scale-[1.03] ${
            inStock ? "" : "opacity-80"
          }`}
          style={image.focus ? { objectPosition: image.focus } : undefined}
        />
        {!inStock ? <SoldStamp /> : null}
        <div className="absolute left-2 top-2 flex flex-wrap gap-1">
          {/* The sale tag sits by the price. */}
          <StatusBadge status={product.status} />

          {showsLightUpBadge(product.lightUp) ? <LightUpBadge /> : null}
        </div>
      </div>
      <div className="mt-2.5 flex flex-1 flex-col gap-0.5">
        {/* "Unbranded" says nothing useful on a card; real brands still show. */}
        {product.brand.trim().toLowerCase() !== "unbranded" ? (
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
            {product.brand}
          </p>
        ) : null}
        {/* One line, cut with "…" when too long (the full name shows on hover and to screen readers),
            so sizes and prices line up across a row. */}
        <h3
          className={`truncate font-sans text-sm font-medium leading-snug ${inStock ? "" : "text-muted"}`}
          title={product.name}
        >
          <Link
            href={productHref(product)}
            className="after:absolute after:inset-0 after:rounded-md hover:underline focus-visible:outline-none"
          >
            {product.name}
          </Link>
        </h3>
        {/* New shoes have the tag on the photo; pre-loved shoes also show their condition here. */}
        <p className="text-xs text-muted">
          Size: <span className={`font-medium ${inStock ? "text-ink" : ""}`}>{sizeLabel(product)}</span>
          {kidsAge ? (
            <>
              <span aria-hidden="true"> · </span>
              {kidsAge}
            </>
          ) : null}
          {product.status === "new" ? null : (
            <>
              <span aria-hidden="true"> · </span>
              {CONDITION_LABELS[product.condition]}
            </>
          )}
        </p>
        {/* A sold pair's text is all in grey, so it reads as sold at a glance. */}
        <ProductPrice product={product} size="card" className="mt-1.5" sold={!inStock} />
      </div>
    </article>
  );
}

/** `eagerCount`: how many leading cards load their photo eagerly (see ProductCard). */
export function ProductGrid({ products, eagerCount = 0 }: { products: Product[]; eagerCount?: number }) {
  return (
    <ul className="grid grid-cols-2 gap-x-3 gap-y-7 sm:gap-x-4 md:grid-cols-3 xl:grid-cols-4">
      {products.map((product, index) => (
        <li key={product.id}>
          <ProductCard product={product} eager={index < eagerCount} />
        </li>
      ))}
    </ul>
  );
}
