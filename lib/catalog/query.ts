import { CONDITIONS, DEPARTMENT_ORDER, STYLE_LABELS } from "./labels";
import type { Condition, Department, ItemStatus, Style } from "./types";

/**
 * Catalogue search/filter state. It lives in the URL so results can be
 * shared, bookmarked and restored with the back button.
 */
export type SortKey = "newest" | "price-asc" | "price-desc" | "condition";

export type CatalogQuery = {
  q: string;
  categories: Department[];
  types: ItemStatus[];
  styles: Style[];
  sizes: number[];
  brands: string[];
  conditions: Condition[];
  price: PriceRangeId | null;
  /** A budget: only prices strictly below this many rupees (`under=6000`). */
  under: number | null;
  inStock: boolean;
  /** Only listings on sale with a verified "was" price (`offer=sale`). */
  onSale: boolean;
  /** Only light-up shoes whose lights were checked and work in both shoes (`lights=working`). */
  lightUp: boolean;
  sort: SortKey;
};

export const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "price-asc", label: "Price: low–high" },
  { value: "price-desc", label: "Price: high–low" },
  { value: "condition", label: "Condition: best first" },
];

export const PRICE_RANGES = [
  { id: "under-3000", label: "Under Rs. 3,000", min: 0, max: 3000 },
  { id: "3000-6000", label: "Rs. 3,000 – 6,000", min: 3000, max: 6000 },
  { id: "6000-10000", label: "Rs. 6,000 – 10,000", min: 6000, max: 10000 },
  { id: "over-10000", label: "Over Rs. 10,000", min: 10000, max: Infinity },
] as const;

export type PriceRangeId = (typeof PRICE_RANGES)[number]["id"];

export const EMPTY_QUERY: CatalogQuery = {
  q: "",
  categories: [],
  types: [],
  styles: [],
  sizes: [],
  brands: [],
  conditions: [],
  price: null,
  under: null,
  inStock: false,
  onSale: false,
  lightUp: false,
  sort: "newest",
};

type RawParams =
  | URLSearchParams
  | Record<string, string | string[] | undefined>;

function getAll(params: RawParams, key: string): string[] {
  if (params instanceof URLSearchParams) return params.getAll(key);
  const value = params[key];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function oneOf<T extends string>(values: string[], allowed: readonly T[]): T[] {
  return [...new Set(values)].filter((v): v is T =>
    (allowed as readonly string[]).includes(v),
  );
}

const STYLES = Object.keys(STYLE_LABELS) as Style[];
const CONDITION_VALUES = CONDITIONS.map((c) => c.value);
const TYPES: ItemStatus[] = ["new", "preloved"];

export function parseCatalogQuery(params: RawParams): CatalogQuery {
  const sort = getAll(params, "sort")[0];
  const price = getAll(params, "price")[0];
  const under = Number(getAll(params, "under")[0]);
  return {
    q: (getAll(params, "q")[0] ?? "").trim().slice(0, 80),
    categories: oneOf(getAll(params, "category"), DEPARTMENT_ORDER),
    types: oneOf(getAll(params, "type"), TYPES),
    styles: oneOf(getAll(params, "style"), STYLES),
    sizes: [...new Set(getAll(params, "size").map(Number))]
      .filter((n) => Number.isFinite(n) && n > 10 && n < 60)
      .sort((a, b) => a - b),
    brands: [...new Set(getAll(params, "brand").map((b) => b.toLowerCase()))],
    conditions: oneOf(getAll(params, "condition"), CONDITION_VALUES),
    price: PRICE_RANGES.some((r) => r.id === price)
      ? (price as PriceRangeId)
      : null,
    under: Number.isInteger(under) && under > 0 && under <= 1_000_000 ? under : null,
    inStock: getAll(params, "stock")[0] === "in",
    onSale: getAll(params, "offer")[0] === "sale",
    lightUp: getAll(params, "lights")[0] === "working",
    sort: SORT_OPTIONS.some((o) => o.value === sort)
      ? (sort as SortKey)
      : "newest",
  };
}

export function catalogSearchParams(query: Partial<CatalogQuery>) {
  const full = { ...EMPTY_QUERY, ...query };
  const params = new URLSearchParams();
  if (full.q) params.set("q", full.q);
  full.categories.forEach((v) => params.append("category", v));
  full.types.forEach((v) => params.append("type", v));
  full.styles.forEach((v) => params.append("style", v));
  full.sizes.forEach((v) => params.append("size", String(v)));
  full.brands.forEach((v) => params.append("brand", v));
  full.conditions.forEach((v) => params.append("condition", v));
  if (full.price) params.set("price", full.price);
  if (full.under) params.set("under", String(full.under));
  if (full.inStock) params.set("stock", "in");
  if (full.onSale) params.set("offer", "sale");
  if (full.lightUp) params.set("lights", "working");
  if (full.sort !== "newest") params.set("sort", full.sort);
  return params;
}

export function catalogHref(query: Partial<CatalogQuery> = {}) {
  const search = catalogSearchParams(query).toString();
  return search ? `/shop?${search}` : "/shop";
}

/** Number of active filters, not counting search text or sort order. */
export function activeFilterCount(query: CatalogQuery) {
  return (
    query.categories.length +
    query.types.length +
    query.styles.length +
    query.sizes.length +
    query.brands.length +
    query.conditions.length +
    (query.price ? 1 : 0) +
    (query.under ? 1 : 0) +
    (query.inStock ? 1 : 0) +
    (query.onSale ? 1 : 0) +
    (query.lightUp ? 1 : 0)
  );
}

/** The filters only, for "Clear filters" (search text and sort stay). */
export const NO_FILTERS: Omit<CatalogQuery, "q" | "sort"> = {
  categories: [],
  types: [],
  styles: [],
  sizes: [],
  brands: [],
  conditions: [],
  price: null,
  under: null,
  inStock: false,
  onSale: false,
  lightUp: false,
};

export function toggleValue<T>(list: T[], value: T): T[] {
  return list.includes(value)
    ? list.filter((v) => v !== value)
    : [...list, value];
}

/**
 * The shop lists the first 24 results, so a phone on a slow connection
 * downloads and lays out one screenful of cards, not the whole catalogue.
 * "Show all" asks for the rest with `show` in the URL; changing a filter or
 * the sort order drops it, back to the first 24.
 */
export const SHOP_PAGE_SIZE = 24;

/** How many results to show: from the URL's `show`, never more than there are. */
export function shownCount(show: string | string[] | undefined, total: number) {
  const value = Number(Array.isArray(show) ? show[0] : show);
  const asked =
    Number.isInteger(value) && value > SHOP_PAGE_SIZE
      ? Math.ceil(value / SHOP_PAGE_SIZE) * SHOP_PAGE_SIZE
      : SHOP_PAGE_SIZE;
  return Math.min(asked, total);
}

/** The same results, all of them. */
export function showAllHref(query: Partial<CatalogQuery>, total: number) {
  const params = catalogSearchParams(query);
  params.set("show", String(total));
  return `/shop?${params.toString()}`;
}
