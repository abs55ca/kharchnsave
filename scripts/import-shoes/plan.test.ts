import { describe, expect, it } from "vitest";
import { sha256 } from "./ids";
import { estimatePrice, makePlan, UNKNOWN_COLOUR, type PhotoCheck } from "./plan";
import type { Group } from "./scan";

/** Photos are "read" by name: the hash is of the name unless `same` says otherwise. */
const check = (same: Record<string, string> = {}, bad: string[] = []) => async (path: string): Promise<PhotoCheck> => {
  const name = path.split(/[\\/]/).pop()!;
  if (bad.includes(name)) return { ok: false, error: "That file couldn’t be read as a photo." };
  return { ok: true, sha256: sha256(same[name] ?? path), width: 1500, height: 2000, storedBytes: 200_000 };
};
const group = (folder: string, meta: string, extra = ["a.jpg", "b.jpg"]): Group => ({ folder, dir: `/src/${folder}`, photos: [...extra, meta], metadata: meta });

describe("makePlan", () => {
  it("builds a pre-loved draft from the file name, using the shop's conventions", async () => {
    const { products } = await makePlan([group("Folder 1", "PUMA - Rebound V6 Low - u - p - 50 - 43.jpg")], [], { checkPhoto: check() });
    const p = products[0];
    expect(p.status).toBe("ready");
    expect(p.fields).toMatchObject({
      name: "Rebound V6 Low",
      brand: "PUMA",
      department: "unisex",
      item_status: "preloved",
      condition: "premium",
      colour: UNKNOWN_COLOUR,
      price_paisa: 0,
      auto_item_code: true,
      item_code: null,
      slug: "puma-rebound-v6-low-eu43",
    });
    expect(p.fields!.name).not.toContain("PUMA");
    expect(p.sizes).toEqual([{ size: 43, stock: 1 }]);
    expect(p.fields!.description).toBe("Pre-loved PUMA Rebound V6 Low, unisex (men's and women's), in EU 43. Condition: Premium. The photos show this exact pair.");
    expect(p.photos.map((x) => x.name)).toEqual(["a.jpg", "b.jpg", "PUMA - Rebound V6 Low - u - p - 50 - 43.jpg"]);
    expect(p.key).toMatch(/^[0-9a-f]{32}$/);
  });

  it("keeps half sizes (41.5, never 41 or 42) and gives each identical pair its own web address", async () => {
    const meta = "NIKE - Air Max 90 - m - p+ - 65 - 41-5.jpg";
    const { products } = await makePlan([group("A", meta, ["1.jpg"]), group("B", meta, ["2.jpg"])], [], { checkPhoto: check() });
    expect(products.map((p) => p.sizes[0].size)).toEqual([41.5, 41.5]);
    expect(products.map((p) => p.fields!.slug)).toEqual(["nike-air-max-90-eu41-5", "nike-air-max-90-eu41-5-2"]);
    expect(products.map((p) => p.status)).toEqual(["ready", "ready"]);
    expect(products[0].key).not.toBe(products[1].key);
  });

  it("reuses the shop's brand spelling and unifies spellings within the batch", async () => {
    const { products } = await makePlan(
      [group("A", "NIKE - Zoom 2K - f - vg - 55 - 41.jpg", ["1.jpg"]), group("B", "nike - Air Max - m - g - 30 - 42.jpg", ["2.jpg"]), group("C", "ASICS - GT - m - g - 30 - 45.jpg", ["3.jpg"]), group("D", "Asics - GT 2 - m - g - 30 - 45.jpg", ["4.jpg"])],
      [],
      { checkPhoto: check(), existingBrands: ["Nike"] },
    );
    expect(products.map((p) => p.fields!.brand)).toEqual(["Nike", "Nike", "ASICS", "ASICS"]);
    expect(products[3].warnings.join(" ")).toMatch(/stored as "ASICS"/);
  });

  it("skips a pair with an invalid name or an unreadable photo, with the reason, and keeps the others", async () => {
    const { products } = await makePlan(
      [group("7", "ASICS - GEL CONTEND 7 - f - 35 - vg - 39.jpg"), group("8", "Nike - Zoom 2K - f - vg - 55 - 41.jpg", ["broken.jpg"]), group("9", "Nike - Zoom - f - vg - 55 - 41.jpg", ["fine.jpg"])],
      [],
      { checkPhoto: check({}, ["broken.jpg"]) },
    );
    expect(products.map((p) => p.status)).toEqual(["invalid", "invalid", "ready"]);
    expect(products[0].errors.join(" ")).toMatch(/look swapped/);
    expect(products[1].errors.join(" ")).toMatch(/broken\.jpg/);
  });

  it("refuses the same photo in two pairs", async () => {
    const { products } = await makePlan(
      [group("A", "Nike - Zoom - f - vg - 55 - 41.jpg", ["x.jpg"]), group("B", "Nike - Zoom - f - vg - 55 - 41.jpg", ["y.jpg"])],
      [],
      { checkPhoto: check({ "x.jpg": "same", "y.jpg": "same" }) },
    );
    expect(products.map((p) => p.status)).toEqual(["invalid", "invalid"]);
    expect(products[0].errors.join(" ")).toMatch(/identical to one in product #2/);
  });

  it("marks a pair an earlier run finished as a duplicate, and keeps its web address", async () => {
    const g = group("A", "Nike - Zoom - f - vg - 55 - 41.jpg");
    const first = await makePlan([g], [], { checkPhoto: check() });
    const key = first.products[0].key!;
    const again = await makePlan([g], [], { checkPhoto: check(), takenSlugs: ["nike-zoom-eu41"], known: new Map([[key, { productId: "p1", slug: "nike-zoom-eu41", done: true }]]) });
    expect(again.products[0]).toMatchObject({ status: "duplicate", existing: { productId: "p1", done: true } });
    expect(again.products[0].fields!.slug).toBe("nike-zoom-eu41");
  });

  it("warns when the folder name and the file name disagree on gender (the file name wins)", async () => {
    const { products } = await makePlan([group("Women", "Nike - Zoom - m - vg - 55 - 41.jpg")], [], { checkPhoto: check() });
    expect(products[0].fields!.department).toBe("men");
    expect(products[0].warnings.join(" ")).toMatch(/folder name suggests Women/);
  });

  it("takes colour, styles and a description from an optional details file", async () => {
    const meta = "Nike - Zoom - f - vg - 55 - 41.jpg";
    const { products } = await makePlan([group("A", meta)], [], { checkPhoto: check(), details: { [meta]: { colour: "White/Pink", styles: ["sneakers", "running"], description: "Light runners." } } });
    expect(products[0].fields).toMatchObject({ colour: "White/Pink", styles: ["sneakers", "running"], description: "Light runners." });
  });

  it("refuses more than 12 photos for one pair", async () => {
    const extra = Array.from({ length: 12 }, (_, i) => `${i}.jpg`);
    const { products } = await makePlan([group("A", "Nike - Zoom - f - vg - 55 - 41.jpg", extra)], [], { checkPhoto: check() });
    expect(products[0].errors.join(" ")).toMatch(/13 photos; the shop allows at most 12/);
  });
});

describe("estimatePrice (the shop's score rule)", () => {
  it("is floor(max × score / 100), then the Rs. …95 ending", () => {
    expect(estimatePrice(1_000_000, 50)).toBe(499_500); // Rs. 10,000 × 50% = 5,000 → 4,995
    expect(estimatePrice(1_000_000, 100)).toBe(999_500);
    expect(estimatePrice(1_000_000, 0)).toBeNull(); // needs pricing
    expect(estimatePrice(null, 50)).toBeNull();
  });
});
