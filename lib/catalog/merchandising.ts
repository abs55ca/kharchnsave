import { inDepartment } from "./labels";
import { sectionQuery, sizeShortcutHref, type ShopSection } from "./merchandising-links";
import { fetchPublishedProducts } from "./supabase-catalog";
import type { Product } from "./types";

/*
 * Product-page recommendations, worked out from the live catalogue only:
 * nothing here hardcodes products, sizes or counts.
 */

export { sectionQuery, sizeShortcutHref, type ShopSection };

/** The shopping sections a product belongs to. */
export function sectionsOf(product: Pick<Product, "department">): ShopSection[] {
  return (["men", "women", "kids"] as const).filter((s) => inDepartment(product.department, s));
}

/**
 * "More in EU 42": other buyable listings in the same section with an EXACT
 * size match (never a nearby size), most similar first: shared styles, then
 * the closest price, then the newest. `exclude` is product ids to leave out
 * (anything already in the cart). Kids' styles with several sizes match on
 * any size they share with this product.
 */
export function moreInSize(products: Product[], product: Product, limit: number, exclude: string[] = []) {
  const sizes = new Set(product.variants.map((v) => v.size));
  const sections = sectionsOf(product);
  const skip = new Set([product.id, ...exclude]);
  const shared = (p: Product) => p.styles.filter((s) => product.styles.includes(s)).length;
  return products
    .filter(
      (p) =>
        !skip.has(p.id) &&
        p.status === product.status &&
        sections.some((s) => inDepartment(p.department, s)) &&
        p.variants.some((v) => v.stock > 0 && sizes.has(v.size)),
    )
    .sort(
      (a, b) =>
        shared(b) - shared(a) ||
        Math.abs(a.price - product.price) - Math.abs(b.price - product.price) ||
        b.listedAt.localeCompare(a.listedAt),
    )
    .slice(0, limit);
}

export async function getMoreInSize(product: Product, limit: number) {
  // A few extra, so the page can leave out what's already in the cart and still fill the row.
  return moreInSize(await fetchPublishedProducts(), product, limit + 4);
}
