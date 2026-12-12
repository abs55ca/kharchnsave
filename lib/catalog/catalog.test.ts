import { beforeEach, describe, expect, it, vi } from "vitest";
import { sizeConversion } from "@/lib/sizes";
import { CONDITIONS, CONDITION_LABELS, inDepartment, PRODUCT_DEPARTMENTS } from "./labels";
import { catalogSearchParams, parseCatalogQuery, type CatalogQuery } from "./query";
import type { Condition, Department, Product } from "./types";

/*
 * Premium+ / Premium grades and unisex pairs in the shop's search, filters
 * and sorting (catalog.ts), over a stand-in for the published catalogue.
 */

let published: Product[] = [];
vi.mock("./supabase-catalog", () => ({ fetchPublishedProducts: async () => published }));
const { getNewestProducts, getRelatedProducts, getSizeRange, searchCatalog } = await import("./catalog");

let n = 0;
function product(department: Department, condition: Condition, size: number, extra: Partial<Product> = {}): Product {
  n++;
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    itemCode: `ITEM-${n}`,
    slug: `shoe-${n}`,
    name: `Shoe ${n}`,
    brand: "PUMA",
    department,
    styles: ["sneakers"],
    status: condition === "new" ? "new" : "preloved",
    condition,
    conditionNotes: [],
    colour: "White",
    price: 4995,
    regularPrice: null,
    description: "",
    lightUp: null,
    images: [{ src: "/x.jpg", alt: "x", width: 1, height: 1, showsDefect: false }],
    variants: [{ sku: `S-${n}`, size, stock: 1 }],
    listedAt: `2026-12-${String(n).padStart(2, "0")}`,
    ...extra,
  };
}

const query = (params: Record<string, string | string[]>): CatalogQuery => parseCatalogQuery(params);
const names = (list: Product[]) => list.map((p) => p.name);

let men: Product, women: Product, unisex: Product, kids: Product;
beforeEach(() => {
  n = 0;
  men = product("men", "good", 44.5, { name: "Men pair" });
  women = product("women", "premium", 38.5, { name: "Women pair" });
  unisex = product("unisex", "premium-plus", 41.5, { name: "Unisex pair" });
  kids = product("kids", "new", 30, { name: "Kids pair" });
  published = [men, women, unisex, kids];
});

describe("unisex pairs", () => {
  it("are listed under Men and under Women, as one product, and not under Kids", async () => {
    expect(names((await searchCatalog(query({ category: "men" }))).results)).toEqual(["Unisex pair", "Men pair"]);
    expect(names((await searchCatalog(query({ category: "women" }))).results)).toEqual(["Unisex pair", "Women pair"]);
    expect(names((await searchCatalog(query({ category: "kids" }))).results)).toEqual(["Kids pair"]);
    // Both sections at once: still one result per product.
    expect(names((await searchCatalog(query({ category: ["men", "women"] }))).results)).toEqual(["Unisex pair", "Women pair", "Men pair"]);
  });

  it("count in both the Men and the Women filter, and the total stays one per product", async () => {
    const { facets, total } = await searchCatalog(query({}));
    expect(facets.categories.map((c) => [c.value, c.count])).toEqual([["men", 2], ["women", 2], ["kids", 1]]);
    expect(total).toBe(4);
  });

  it("appear in both sections' tabs, sizes and related products", async () => {
    expect(names(await getNewestProducts(10, "men"))).toContain("Unisex pair");
    expect(names(await getNewestProducts(10, "women"))).toContain("Unisex pair");
    expect(await getSizeRange("women")).toEqual({ min: 38.5, max: 41.5 });
    expect(names(await getRelatedProducts(unisex))).toEqual(["Women pair", "Men pair"]);
    expect(names(await getRelatedProducts(men))).toEqual(["Unisex pair"]);
  });

  it("are found by men's and women's search words, and by 'unisex'", async () => {
    for (const q of ["unisex", "ladies", "mens"]) expect(names((await searchCatalog(query({ q }))).results)).toContain("Unisex pair");
  });

  it("show both US sizes", () => {
    expect(sizeConversion(43, "unisex")).toBe("UK 9 · US M 9.5 / W 11");
    expect(sizeConversion(43, "men")).toBe("UK 9 · US 9.5");
  });

  it("aren't a shopping section of their own", () => {
    expect(query({ category: "unisex" }).categories).toEqual([]);
    expect(PRODUCT_DEPARTMENTS).toContain("unisex");
    expect(inDepartment("unisex", "men") && inDepartment("unisex", "women") && !inDepartment("unisex", "kids")).toBe(true);
    expect(inDepartment("men", "women")).toBe(false);
  });
});

describe("Premium+ and Premium", () => {
  it("rank above Excellent, Very Good and Good (after New)", () => {
    expect(CONDITIONS.map((c) => c.label)).toEqual(["New", "Premium+", "Premium", "Excellent", "Very Good", "Good"]);
    expect(CONDITION_LABELS["premium-plus"]).toBe("Premium+");
  });

  it("filter by the URL-safe value (a '+' in a query string reads as a space)", async () => {
    const params = catalogSearchParams({ conditions: ["premium-plus"] });
    expect(params.toString()).toBe("condition=premium-plus");
    expect(names((await searchCatalog(parseCatalogQuery(params))).results)).toEqual(["Unisex pair"]);
    expect(parseCatalogQuery(new URLSearchParams("condition=premium+")).conditions).toEqual([]);
    expect(names((await searchCatalog(query({ condition: "premium" }))).results)).toEqual(["Women pair"]);
  });

  it("have filter counts", async () => {
    const { facets } = await searchCatalog(query({}));
    expect(facets.conditions.map((c) => [c.label, c.count])).toEqual([["New", 1], ["Premium+", 1], ["Premium", 1], ["Excellent", 0], ["Very Good", 0], ["Good", 1]]);
  });

  it("are found by search: 'premium' finds both, 'premium plus' only Premium+", async () => {
    expect(names((await searchCatalog(query({ q: "premium" }))).results).sort()).toEqual(["Unisex pair", "Women pair"]);
    expect(names((await searchCatalog(query({ q: "premium plus" }))).results)).toEqual(["Unisex pair"]);
    expect(names((await searchCatalog(query({ q: "premium+" }))).results).sort()).toEqual(["Unisex pair", "Women pair"]);
  });

  it("sort first with 'Condition: best first'", async () => {
    expect(names((await searchCatalog(query({ sort: "condition" }))).results)).toEqual(["Kids pair", "Unisex pair", "Women pair", "Men pair"]);
  });
});

describe("half sizes", () => {
  it("filter exactly (41.5 is not 41 or 42)", async () => {
    expect(names((await searchCatalog(query({ size: "41.5" }))).results)).toEqual(["Unisex pair"]);
    expect(names((await searchCatalog(query({ size: "41" }))).results)).toEqual([]);
    const { facets } = await searchCatalog(query({}));
    expect(facets.sizes.map((s) => s.label)).toEqual(["EU 30", "EU 38.5", "EU 41.5", "EU 44.5"]);
  });
});
