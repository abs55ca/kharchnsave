import { describe, expect, it } from "vitest";
import { BATCH_MAX_LABELS, BATCH_MAX_PRODUCTS, batchLines, buildBatch, countLabels, type BatchProduct } from "./batch";
import { buildLabel } from "./zpl";

const NAME = { text: "Nike Air Max", problem: null };

const preloved = (itemCode: string, onShelf: number, barcode = "KNS00000013"): BatchProduct => ({
  itemCode,
  name: NAME,
  itemStatus: "preloved",
  units: [{ size: 42.5, onShelf, barcode }],
});

const kids: BatchProduct = {
  itemCode: "KID-1",
  name: { text: "Light-up Runner", problem: null },
  itemStatus: "new",
  units: [
    { size: 30, onShelf: 3, barcode: "KNS00000021" },
    { size: 28, onShelf: 0, barcode: "KNS12345671" },
    { size: 29, onShelf: 1, barcode: "KNS99999992" },
  ],
};

/** The ^PQ quantities in a file, in order. */
const quantities = (zpl: string) => [...zpl.matchAll(/\^PQ(\d+),/g)].map((match) => Number(match[1]));

describe("batchLines", () => {
  it("gives a pre-loved pair one label, and nothing once it's sold", () => {
    expect(batchLines(preloved("A", 1), false)).toEqual([{ size: 42.5, barcode: "KNS00000013", quantity: 1 }]);
    expect(batchLines(preloved("A", 0), false)).toEqual([]);
  });

  it("gives new shoes one label per pair on the shelf, sizes in order, skipping sold-out sizes", () => {
    expect(batchLines(kids, false)).toEqual([
      { size: 29, barcode: "KNS99999992", quantity: 1 },
      { size: 30, barcode: "KNS00000021", quantity: 3 },
    ]);
  });

  it("prints one label for each sold-out size when asked", () => {
    expect(batchLines(kids, true).map((line) => [line.size, line.quantity])).toEqual([
      [28, 1],
      [29, 1],
      [30, 3],
    ]);
    expect(countLabels(preloved("A", 0), true)).toBe(1);
  });

  it("caps a size at 100 labels and skips sizes without a barcode", () => {
    const big: BatchProduct = { ...kids, units: [{ size: 30, onShelf: 250, barcode: "KNS00000021" }, { size: 31, onShelf: 2, barcode: null }] };
    expect(batchLines(big, false)).toEqual([{ size: 30, barcode: "KNS00000021", quantity: 100 }]);
  });
});

describe("buildBatch", () => {
  it("puts every product's labels in one file, in the order given, each marked with its item code", () => {
    const result = buildBatch([kids, preloved("PL-1", 1)], { includeSoldOut: false });
    if (!result.ok) throw new Error(result.error);
    expect(result).toMatchObject({ labels: 5, products: 2, skipped: [] });
    expect(quantities(result.zpl)).toEqual([1, 3, 1]);
    expect(result.zpl.match(/\^FX .*/g)).toEqual(["^FX KID-1 EU 29", "^FX KID-1 EU 30", "^FX PL-1 EU 42.5"]);
    expect(result.zpl.endsWith("^XZ\n")).toBe(true);
  });

  it("makes each label exactly as the product's own label page does", () => {
    const result = buildBatch([preloved("PL-1", 1)], { includeSoldOut: false });
    if (!result.ok) throw new Error(result.error);
    expect(result.zpl).toBe(
      `${buildLabel({ name: NAME.text, size: 42.5, barcode: "KNS00000013", quantity: 1 }, { comment: "PL-1 EU 42.5" })}\n`,
    );
  });

  it("lists products with nothing on the shelf as skipped", () => {
    const result = buildBatch([preloved("SOLD", 0), preloved("PL-1", 1)], { includeSoldOut: false });
    expect(result).toMatchObject({ ok: true, labels: 1, products: 1, skipped: ["SOLD"] });
  });

  it("refuses when every selected pair is sold, and says how to print them", () => {
    const result = buildBatch([preloved("SOLD", 0)], { includeSoldOut: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/Include sold-out pairs/);
  });

  it("refuses the whole file if a name doesn't fit, naming the products", () => {
    const long = { ...preloved("LONG-1", 1), name: { text: "x", problem: "Too long." } };
    const result = buildBatch([preloved("PL-1", 1), long], { includeSoldOut: false });
    expect(result).toEqual({ ok: false, error: expect.stringContaining("LONG-1") });
  });

  it("refuses an empty selection, too many products and too many labels", () => {
    expect(buildBatch([], { includeSoldOut: false }).ok).toBe(false);
    const many = Array.from({ length: BATCH_MAX_PRODUCTS + 1 }, (_, i) => preloved(`P-${i}`, 1));
    expect(buildBatch(many, { includeSoldOut: false }).ok).toBe(false);
    const heavy = Array.from({ length: BATCH_MAX_LABELS / 100 + 1 }, (_, i) => ({
      ...kids,
      itemCode: `K-${i}`,
      units: [{ size: 30, onShelf: 100, barcode: "KNS00000021" }],
    }));
    expect(buildBatch(heavy, { includeSoldOut: false })).toEqual({ ok: false, error: expect.stringContaining("at most 1000") });
  });
});
