import type { LightUp } from "./light-up";

/**
 * Where a product is listed. "unisex" adult pairs appear in both the men's and
 * the women's sections (labels.ts, inDepartment) from one product record.
 */
export type Department = "men" | "women" | "unisex" | "kids";

export type Style =
  | "sneakers"
  | "running"
  | "casual"
  | "formal"
  | "heels"
  | "boots"
  | "sandals";

/** Whether an item is brand new or has been worn before. */
export type ItemStatus = "new" | "preloved";

/** Highest to lowest after "new": premium-plus (shown "Premium+"), premium, excellent, very-good, good. */
export type Condition = "new" | "premium-plus" | "premium" | "excellent" | "very-good" | "good";

export type ProductImage = {
  src: string;
  alt: string;
  width: number;
  height: number;
  /** CSS object-position used when the photo is cropped to a square. */
  focus?: string;
  /** Close-up of wear or a flaw on a pre-loved pair. */
  showsDefect: boolean;
};

/**
 * A purchasable size. A pre-loved pair is a single variant with stock 0 or 1;
 * new styles can have several sizes, each with its own stock count.
 */
export type ProductVariant = {
  sku: string;
  /** EU size. */
  size: number;
  stock: number;
};

export type Product = {
  /** Database ID (UUID). Not shown to shoppers. */
  id: string;
  /** Human-readable item code shown on the product page, e.g. "PL-M-1001". */
  itemCode: string;
  slug: string;
  name: string;
  brand: string;
  department: Department;
  styles: Style[];
  status: ItemStatus;
  condition: Condition;
  /** Specific wear notes for pre-loved pairs. */
  conditionNotes: string[];
  colour: string;
  /**
   * What a shopper pays now, in Pakistani rupees: the sale price while there
   * is one, otherwise the regular price. Sorting, price filters, the cart and
   * checkout all use it. The database stores paisa (`price_paisa`,
   * `sale_price_paisa`); lib/catalog/pricing.ts converts them, and nothing
   * else should.
   */
  price: number;
  /**
   * The supported "was" price while on sale (higher than `price`), from
   * genuine price history (lib/catalog/pricing.ts, shopPrices); null when not
   * on sale, or on sale without a supported reference (then no badge or
   * crossed-out price is shown).
   */
  regularPrice: number | null;
  /** Referral-code discounts don't apply to this item (a clearance sale said so). */
  referralExcluded?: boolean;
  description: string;
  /** Light-up soles and whether they work; null if it has none or it isn't recorded. */
  lightUp: LightUp | null;
  images: ProductImage[];
  variants: ProductVariant[];
  /** ISO date the listing went live, used for "newest" sorting. */
  listedAt: string;
};
