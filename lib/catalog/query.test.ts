import { describe, expect, it } from "vitest";
import { catalogHref, parseCatalogQuery, SHOP_PAGE_SIZE, showAllHref, shownCount } from "./query";

describe("shop paging", () => {
  it("shows the first 24, or all when there are fewer", () => {
    expect(shownCount(undefined, 265)).toBe(SHOP_PAGE_SIZE);
    expect(shownCount(undefined, 7)).toBe(7);
    expect(shownCount(undefined, 0)).toBe(0);
  });

  it("reads `show` as whole pages, capped at the results", () => {
    expect(shownCount("48", 265)).toBe(48);
    expect(shownCount("30", 265)).toBe(48);
    expect(shownCount("96", 60)).toBe(60);
    expect(shownCount(["72", "24"], 265)).toBe(72);
  });

  it("ignores nonsense", () => {
    for (const bad of ["", "abc", "-48", "0", "12", "4.5", "1e9x"]) expect(shownCount(bad, 265)).toBe(SHOP_PAGE_SIZE);
  });

  it("show all keeps the filters and asks for every result", () => {
    const query = parseCatalogQuery({ category: "kids", size: "30", sort: "price-asc" });
    const href = showAllHref(query, 61);
    expect(href).toBe(`${catalogHref(query)}&show=61`);
    expect(shownCount("61", 61)).toBe(61);
    expect(showAllHref({}, 265)).toBe("/shop?show=265");
  });

  it("a filter change starts again from the first page", () => {
    // `show` isn't part of the query, so a URL built from filters never carries it.
    expect(catalogHref(parseCatalogQuery({ category: "kids", show: "96" }))).toBe("/shop?category=kids");
  });
});
