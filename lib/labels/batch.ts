import type { ItemStatus } from "@/lib/catalog/types";
import { buildLabel, defaultQuantity, labelSize } from "./zpl";

/*
 * Labels for several products in one .zpl file (the Print labels page,
 * /admin/labels). Pure: the page counts with it in the browser, and the
 * download route builds the file with it from a fresh database read.
 *
 * Which labels: every size that is on the shelf (stock + held for orders),
 * one per pre-loved pair and one per pair in stock for new shoes, as on a
 * product's own label page. Sold-out sizes get one label each only when asked.
 * A product whose name doesn't fit refuses the whole file: a label quietly
 * left out of a long print run would go unnoticed.
 */

/** Products in one file; also the most the page lists at once. */
export const BATCH_MAX_PRODUCTS = 500;
/** Labels in one file: a long run, but small enough to reprint if it jams. */
export const BATCH_MAX_LABELS = 1000;

export type BatchUnit = {
  size: number;
  /** stock + reserved: pairs in the shop, including those held for an order. */
  onShelf: number;
  barcode: string | null;
};

export type BatchProduct = {
  itemCode: string;
  /** labelNameFor(product): the name to print, or why it can't be printed. */
  name: { text: string; problem: string | null };
  itemStatus: ItemStatus;
  units: BatchUnit[];
};

export type BatchLine = { size: number; barcode: string; quantity: number };

/** One product's labels, sizes in order; empty if nothing is on the shelf (and sold-out sizes aren't wanted). */
export function batchLines(product: Pick<BatchProduct, "itemStatus" | "units">, includeSoldOut: boolean): BatchLine[] {
  return [...product.units]
    .sort((a, b) => a.size - b.size)
    .flatMap((unit) => {
      if (!unit.barcode) return [];
      const quantity = unit.onShelf > 0 ? defaultQuantity(product.itemStatus, unit.onShelf) : includeSoldOut ? 1 : 0;
      return quantity > 0 ? [{ size: unit.size, barcode: unit.barcode, quantity }] : [];
    });
}

export function countLabels(product: Pick<BatchProduct, "itemStatus" | "units">, includeSoldOut: boolean) {
  return batchLines(product, includeSoldOut).reduce((sum, line) => sum + line.quantity, 0);
}

export type BatchResult =
  | { ok: true; zpl: string; labels: number; products: number; skipped: string[] }
  | { ok: false; error: string };

/**
 * One file for the products, in the order given. Products with nothing to
 * print are listed in `skipped` (item codes); a name that doesn't fit, or
 * too many labels, refuses the file.
 */
export function buildBatch(products: BatchProduct[], { includeSoldOut }: { includeSoldOut: boolean }): BatchResult {
  if (products.length === 0) return { ok: false, error: "Choose at least one product." };
  if (products.length > BATCH_MAX_PRODUCTS) {
    return { ok: false, error: `Choose at most ${BATCH_MAX_PRODUCTS} products at a time.` };
  }

  const tooLong = products.filter((product) => product.name.problem).map((product) => product.itemCode);
  if (tooLong.length > 0) {
    return {
      ok: false,
      error: `${tooLong.length === 1 ? "This product needs" : "These products need"} a shorter label name before printing: ${tooLong.join(", ")}. Change it on the product page, or untick ${tooLong.length === 1 ? "it" : "them"}.`,
    };
  }

  const labels: string[] = [];
  const skipped: string[] = [];
  let total = 0;
  let printed = 0;
  for (const product of products) {
    const lines = batchLines(product, includeSoldOut);
    if (lines.length === 0) {
      skipped.push(product.itemCode);
      continue;
    }
    printed += 1;
    for (const line of lines) {
      total += line.quantity;
      labels.push(
        buildLabel(
          { name: product.name.text, size: line.size, barcode: line.barcode, quantity: line.quantity },
          { comment: `${product.itemCode} ${labelSize(line.size)}` },
        ),
      );
    }
  }

  if (total === 0) {
    return {
      ok: false,
      error: includeSoldOut
        ? "None of these products has a size with a barcode."
        : "Nothing to print: every selected pair is sold out. Tick “Include sold-out pairs” to print them anyway.",
    };
  }
  if (total > BATCH_MAX_LABELS) {
    return { ok: false, error: `That’s ${total} labels; print at most ${BATCH_MAX_LABELS} at a time. Untick some products and print them next.` };
  }
  return { ok: true, zpl: `${labels.join("\n")}\n`, labels: total, products: printed, skipped };
}
