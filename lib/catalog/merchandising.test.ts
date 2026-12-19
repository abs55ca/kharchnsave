import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeProduct } from "./test-fixtures";
import type { Product } from "./types";

let published: Product[] = [];
vi.mock("./supabase-catalog", () => ({ fetchPublishedProducts: async () => published }));
const { moreInSize, sizeShortcutHref } = await import("./merchandising");
const { filterProducts } = await import("./catalog");
const { parseCatalogQuery, catalogSearchParams, EMPTY_QUERY } = await import("./query");

beforeEach(() => {
  published = [];
});

describe("size links", () => {
  it("opens scoped, exact-size results: an adult EU 36 never lists a child's shoe", () => {
    const products = [makeProduct({ department: "men", size: 36 }), makeProduct({ department: "kids", size: 36 })];
    const href = sizeShortcutHref("men", 36);
    expect(href).toBe("/shop?category=men&type=preloved&size=36&stock=in");
    const results = filterProducts(products, parseCatalogQuery(new URLSearchParams(href.split("?")[1])));
    expect(results.map((p) => p.department)).toEqual(["men"]);
    // The shared size-only URL is unchanged: it still lists both.
    expect(filterProducts(products, parseCatalogQuery(new URLSearchParams("size=36")))).toHaveLength(2);
  });

  it("keeps the homepage's adult size shortcut to adult pre-loved pairs", () => {
    const products = [makeProduct({ department: "women", size: 36 }), makeProduct({ department: "kids", size: 36 })];
    const query = parseCatalogQuery(new URLSearchParams("category=men&category=women&type=preloved&size=36"));
    expect(filterProducts(products, query).map((p) => p.department)).toEqual(["women"]);
  });

  it("matches sizes exactly: EU 42.5 isn't EU 42", () => {
    const products = [makeProduct({ size: 42 }), makeProduct({ size: 42.5 })];
    const results = filterProducts(products, { ...EMPTY_QUERY, sizes: [42.5] });
    expect(results.map((p) => p.variants[0].size)).toEqual([42.5]);
  });
});

describe("budget and feature filters", () => {
  it("are strict: Rs. 3,000 is not under Rs. 3,000", () => {
    const products = [
      makeProduct({ department: "kids", price: 2999.5 }),
      makeProduct({ department: "kids", price: 3000 }),
      makeProduct({ department: "kids", price: 3001 }),
    ];
    expect(filterProducts(products, { ...EMPTY_QUERY, under: 3000 })).toHaveLength(1);
  });

  it("list light-up shoes only when the lights were checked and work", () => {
    const products = [
      makeProduct({ department: "kids", lightUp: { condition: "both_work", activation: null } }),
      makeProduct({ department: "kids", lightUp: { condition: "not_checked", activation: null } }),
    ];
    expect(filterProducts(products, { ...EMPTY_QUERY, lightUp: true })).toHaveLength(1);
  });

  it("list sales only with a verified was-price", () => {
    const products = [
      makeProduct({ department: "kids", price: 2400, regularPrice: 3000 }),
      makeProduct({ department: "kids", price: 2400, regularPrice: null }),
    ];
    expect(filterProducts(products, { ...EMPTY_QUERY, onSale: true })).toHaveLength(1);
  });
});

describe("more in this size", () => {
  const current = makeProduct({ department: "men", size: 42, price: 6000, styles: ["running"] });

  it("lists only exact-size, buyable, same-section pairs, most similar first", () => {
    const sameStyle = makeProduct({ department: "men", size: 42, price: 9000, styles: ["running"] });
    const closePrice = makeProduct({ department: "men", size: 42, price: 6100, styles: ["casual"] });
    const unisex = makeProduct({ department: "unisex", size: 42, price: 6050, styles: ["casual"] });
    const products = [
      current,
      sameStyle,
      closePrice,
      unisex,
      makeProduct({ department: "men", size: 43 }),
      makeProduct({ department: "men", size: 42.5 }),
      makeProduct({ department: "women", size: 42 }),
      makeProduct({ department: "men", size: 42, stock: 0 }),
      makeProduct({ department: "kids", size: 42 }),
    ];
    expect(moreInSize(products, current, 4).map((p) => p.id)).toEqual([sameStyle.id, unisex.id, closePrice.id]);
  });

  it("leaves out what's in the cart and never substitutes another size", () => {
    const other = makeProduct({ department: "men", size: 42 });
    expect(moreInSize([current, other], current, 4, [other.id])).toEqual([]);
    expect(moreInSize([current, makeProduct({ department: "men", size: 41 })], current, 4)).toEqual([]);
  });
});

describe("shop filters added for merchandising", () => {
  it("round-trip in the URL", () => {
    const query = parseCatalogQuery(new URLSearchParams("category=kids&under=3000&offer=sale&lights=working"));
    expect(query).toMatchObject({ under: 3000, onSale: true, lightUp: true });
    expect(catalogSearchParams(query).toString()).toBe("category=kids&under=3000&offer=sale&lights=working");
    expect(parseCatalogQuery(new URLSearchParams("under=abc")).under).toBeNull();
  });
});
