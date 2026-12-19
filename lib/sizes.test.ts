import { describe, expect, it } from "vitest";
import { kidsAgeLabel, sizeAnchor, sizeGuideHref, sizeGuideRows } from "./sizes";

describe("kidsAgeLabel", () => {
  it("gives a typical age for one kids' size", () => {
    expect(kidsAgeLabel([30])).toBe("Age 5");
    expect(kidsAgeLabel([27])).toBe("Age 3–4");
    expect(kidsAgeLabel([35])).toBe("Age 9–10");
    expect(kidsAgeLabel([22])).toBe("18–24 months");
    expect(kidsAgeLabel([18])).toBe("6–12 months");
  });

  it("spans several sizes, smallest to largest", () => {
    expect(kidsAgeLabel([28, 30])).toBe("Age 4–5");
    expect(kidsAgeLabel([21, 25])).toBe("18 months–3 yrs");
  });

  it("treats a half size as the whole size below, and gives null off the table", () => {
    expect(kidsAgeLabel([30.5])).toBe("Age 5");
    expect(kidsAgeLabel([42])).toBeNull();
    expect(kidsAgeLabel([])).toBeNull();
  });
});

describe("sizeGuideRows", () => {
  it("lists every size in the shop, without inventing conversions", () => {
    const rows = sizeGuideRows("adult", [42.5, 47.5, 42]);
    const half = rows.find((r) => r.eu === 42.5)!;
    expect(half).toMatchObject({ uk: null, usMen: null, footCm: null, listed: true });
    expect(rows.find((r) => r.eu === 47.5)).toMatchObject({ footCm: null, listed: true });
    expect(rows.find((r) => r.eu === 42)).toMatchObject({ uk: 8, footCm: 26.5, listed: true });
    expect(rows.find((r) => r.eu === 36)).toMatchObject({ listed: false });
    expect(rows.map((r) => r.eu)).toEqual([...rows.map((r) => r.eu)].sort((a, b) => a - b));
  });

  it("gives kids' sizes above the table a typical age but no measurements", () => {
    const rows = sizeGuideRows("kids", [34, 36, 30.5]);
    expect(rows.find((r) => r.eu === 34)).toMatchObject({ footCm: null, us: null, age: "Age 8–9", listed: true });
    expect(rows.find((r) => r.eu === 30.5)).toMatchObject({ age: null, footCm: null });
  });

  it("links each product to its row", () => {
    expect(sizeGuideHref("men", 42.5)).toBe("/size-guide#adult-eu-42-5");
    expect(sizeGuideHref("kids", 30)).toBe("/size-guide#kids-eu-30");
    expect(sizeGuideHref("unisex")).toBe("/size-guide#adult-sizes");
    expect(sizeAnchor(42.5, "adult")).toBe("adult-eu-42-5");
  });
});
