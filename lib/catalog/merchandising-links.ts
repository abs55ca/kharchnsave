import { catalogHref, type CatalogQuery } from "./query";

/* Links into scoped shop results. Client-safe (no catalogue reads). */

export type ShopSection = "men" | "women" | "kids";

/** The query a section shortcut opens: pre-loved pairs for men/women, the kids' range for kids, buyable only. */
export function sectionQuery(section: ShopSection, extra: Partial<CatalogQuery> = {}): Partial<CatalogQuery> {
  return section === "kids"
    ? { categories: ["kids"], inStock: true, ...extra }
    : { categories: [section], types: ["preloved"], inStock: true, ...extra };
}

/** That section, that exact EU size (EU 42.5 is never EU 42). */
export function sizeShortcutHref(section: ShopSection, size: number) {
  return catalogHref(sectionQuery(section, { sizes: [size] }));
}
