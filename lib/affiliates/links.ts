import { CONDITION_LABELS } from "@/lib/catalog/labels";
import { fullName } from "@/lib/catalog/product-utils";
import type { Product } from "@/lib/catalog/types";

/*
 * Affiliate catalogue links (supabase/migrations/20261216120000_affiliate_links.sql):
 * the token format, the discount input, the affiliate's price and the text
 * sent with a shoe on WhatsApp.
 */

/** A link's secret: 64 lower-case hex characters. */
export const AFFILIATE_TOKEN_PATTERN = /^[0-9a-f]{64}$/;

export const AFFILIATE_MAX_DISCOUNT_BP = 9000;

/** "25" or "12.5" (percent, at most two decimals, 0-90) -> basis points (2500, 1250). */
export function affiliatePercentToBp(input: string): number | null {
  const value = input.trim().replace(/%$/, "").trim();
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const bp = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return bp <= AFFILIATE_MAX_DISCOUNT_BP ? bp : null;
}

/** The affiliate's price: the shop price less the link's discount, to the nearest rupee. */
export function affiliatePrice(shopPrice: number, discountBp: number): number {
  return Math.round((shopPrice * (10000 - discountBp)) / 10000);
}

/** The sizes that can still be sold, smallest first. */
export function sizesInStock(product: Pick<Product, "variants">): number[] {
  return product.variants.filter((v) => v.stock > 0).map((v) => v.size).sort((a, b) => a - b);
}

/**
 * The text sent with a shoe's photos: brand and name, condition, size.
 * No price: affiliates set their own.
 *   ASICS GEL CUMULUS 24
 *   Condition: Very Good
 *   Size: EU 42.5
 */
export function whatsappText(product: Pick<Product, "brand" | "name" | "condition" | "variants">): string {
  const sizes = sizesInStock(product);
  const sizeLine = sizes.length > 1 ? `Sizes: EU ${sizes.join(", ")}` : sizes.length === 1 ? `Size: EU ${sizes[0]}` : null;
  return [fullName(product), `Condition: ${CONDITION_LABELS[product.condition]}`, sizeLine].filter(Boolean).join("\n");
}
