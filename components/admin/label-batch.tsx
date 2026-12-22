"use client";

import Link from "@/components/admin/admin-link";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { DEPARTMENTS, STATUS_LABELS } from "@/lib/catalog/labels";
import type { LabelProduct } from "@/lib/admin/labels";
import { BATCH_MAX_LABELS, BATCH_MAX_PRODUCTS, batchLines, countLabels } from "@/lib/labels/batch";
import { labelSize } from "@/lib/labels/zpl";
import { pluralize } from "@/lib/format";
import { PublicationBadge } from "./publication-badge";

/*
 * The Print labels page's selection: tick products (one by one, a range with
 * Shift, or every one shown), change the filters to find more (the
 * selection is kept: it lives in the labels layout, which stays mounted),
 * then Download .zpl. The download route reads everything again and builds
 * the file (app/admin/labels/download/route.ts); the counts here are the
 * same rule (lib/labels/batch.ts) on what the page showed.
 */

type Selection = {
  selected: Map<string, LabelProduct>;
  setSelected: React.Dispatch<React.SetStateAction<Map<string, LabelProduct>>>;
  includeSoldOut: boolean;
  setIncludeSoldOut: (value: boolean) => void;
};

const SelectionContext = createContext<Selection | null>(null);

export function LabelSelectionProvider({ children }: { children: React.ReactNode }) {
  const [selected, setSelected] = useState<Map<string, LabelProduct>>(() => new Map());
  const [includeSoldOut, setIncludeSoldOut] = useState(false);
  return (
    <SelectionContext.Provider value={{ selected, setSelected, includeSoldOut, setIncludeSoldOut }}>
      {children}
    </SelectionContext.Provider>
  );
}

function useSelection() {
  const ctx = useContext(SelectionContext);
  if (!ctx) throw new Error("LabelBatch needs LabelSelectionProvider (app/admin/labels/layout.tsx).");
  return ctx;
}

type Outcome = { kind: "done"; message: string } | { kind: "error"; message: string } | null;

function filenameOf(response: Response) {
  return /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "labels.zpl";
}

export function LabelBatch({ products }: { products: LabelProduct[] }) {
  const { selected, setSelected, includeSoldOut, setIncludeSoldOut } = useSelection();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const lastIndex = useRef<number | null>(null);
  const shift = useRef(false);

  // Keep the selected copies of the products shown up to date (stock, names).
  useEffect(() => {
    setSelected((current) => {
      if (!products.some((p) => current.has(p.id))) return current;
      const next = new Map(current);
      for (const product of products) {
        if (next.has(product.id)) next.set(product.id, product);
      }
      return next;
    });
    lastIndex.current = null;
  }, [products, setSelected]);

  const shownSelected = products.filter((p) => selected.has(p.id)).length;
  const allShown = products.length > 0 && shownSelected === products.length;
  const elsewhere = selected.size - shownSelected;
  const labels = [...selected.values()].reduce((sum, p) => sum + countLabels(p, includeSoldOut), 0);
  const tooMany = labels > BATCH_MAX_LABELS || selected.size > BATCH_MAX_PRODUCTS;

  const setMany = (items: LabelProduct[], on: boolean) => {
    setOutcome(null);
    setSelected((current) => {
      const next = new Map(current);
      for (const item of items) {
        if (on) next.set(item.id, item);
        else next.delete(item.id);
      }
      return next;
    });
  };

  const toggleRow = (index: number, on: boolean) => {
    const from = shift.current && lastIndex.current !== null ? Math.min(lastIndex.current, index) : index;
    const to = shift.current && lastIndex.current !== null ? Math.max(lastIndex.current, index) : index;
    setMany(products.slice(from, to + 1), on);
    lastIndex.current = index;
    shift.current = false;
  };

  const download = async () => {
    setBusy(true);
    setOutcome(null);
    const ids = [...selected.keys()];
    try {
      const response = await fetch("/admin/labels/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, includeSoldOut }),
      });
      if (!response.ok) {
        setOutcome({ kind: "error", message: (await response.text()) || "The labels couldn’t be made. Try again." });
        return;
      }
      const filename = filenameOf(response);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);

      const count = Number(response.headers.get("x-label-count"));
      const productCount = Number(response.headers.get("x-product-count"));
      const skipped = Number(response.headers.get("x-skipped-count"));
      setOutcome({
        kind: "done",
        message: `Downloaded ${filename}: ${pluralize(count, "label")} for ${pluralize(productCount, "product")}.${
          skipped ? ` ${pluralize(skipped, "product")} had nothing on the shelf, so no label.` : ""
        } Check the roll has enough labels, then send the file to the printer.`,
      });
    } catch {
      setOutcome({ kind: "error", message: "No answer from the server. Check the connection and try again." });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="sticky top-0 z-20 mt-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-line bg-white/95 p-3 text-sm backdrop-blur">
        <label className="flex min-h-10 items-center gap-2 font-semibold">
          <input
            type="checkbox"
            className="size-5 accent-forest"
            checked={allShown}
            ref={(input) => {
              if (input) input.indeterminate = shownSelected > 0 && !allShown;
            }}
            disabled={busy || products.length === 0}
            onChange={(event) => setMany(products, event.target.checked)}
          />
          Select all {products.length} shown
        </label>
        <label className="flex min-h-10 items-center gap-2">
          <input
            type="checkbox"
            className="size-5 accent-forest"
            checked={includeSoldOut}
            disabled={busy}
            onChange={(event) => {
              setIncludeSoldOut(event.target.checked);
              setOutcome(null);
            }}
          />
          Include sold-out pairs
        </label>
        {selected.size > 0 ? (
          <button type="button" className="text-muted underline disabled:opacity-50" disabled={busy} onClick={() => setMany([...selected.values()], false)}>
            Clear selection
          </button>
        ) : null}
        <span className="ml-auto text-muted" aria-live="polite">
          {pluralize(selected.size, "product")} · {pluralize(labels, "label")}
          {elsewhere > 0 ? ` (${elsewhere} from other searches)` : ""}
        </span>
        <button type="button" className="btn btn-forest h-10 disabled:opacity-60" disabled={busy || labels === 0 || tooMany} onClick={download}>
          {busy ? "Making the file…" : "Download .zpl"}
        </button>
      </div>

      {tooMany ? (
        <p role="alert" className="mt-2 text-sm font-medium text-danger">
          Print at most {BATCH_MAX_LABELS} labels and {BATCH_MAX_PRODUCTS} products at a time. Untick some and print them next.
        </p>
      ) : null}
      {outcome ? (
        <p
          role={outcome.kind === "error" ? "alert" : "status"}
          className={`mt-2 rounded-md border p-3 text-sm font-medium ${outcome.kind === "error" ? "border-danger text-danger" : "border-forest text-forest"}`}
        >
          {outcome.message}
        </p>
      ) : null}

      <ul className="mt-3 divide-y divide-line border-y border-line">
        {products.map((product, index) => (
          <LabelRow
            key={product.id}
            product={product}
            checked={selected.has(product.id)}
            includeSoldOut={includeSoldOut}
            disabled={busy}
            onPointerDown={(event) => {
              shift.current = event.shiftKey;
              // Shift-click selects a range, not the text in between.
              if (event.shiftKey) event.preventDefault();
            }}
            onKeyDown={(event) => {
              shift.current = event.shiftKey;
            }}
            onToggle={(on) => toggleRow(index, on)}
          />
        ))}
      </ul>
    </>
  );
}

function sizesText(product: LabelProduct, includeSoldOut: boolean) {
  const lines = batchLines(product, includeSoldOut);
  const onShelf = new Map(product.units.map((unit) => [unit.size, unit.onShelf]));
  if (product.itemStatus === "preloved") {
    const unit = product.units[0];
    if (!unit) return "No size yet";
    return `${labelSize(unit.size)} · ${unit.onShelf > 0 ? "1 label" : includeSoldOut ? "sold, 1 label" : "sold, no label"}`;
  }
  if (lines.length === 0) return product.units.length ? "All sizes sold out, no labels" : "No sizes yet";
  return lines.map((line) => `${labelSize(line.size)} ×${line.quantity}${(onShelf.get(line.size) ?? 0) > 0 ? "" : " (sold out)"}`).join(", ");
}

function LabelRow({
  product,
  checked,
  includeSoldOut,
  disabled,
  onPointerDown,
  onKeyDown,
  onToggle,
}: {
  product: LabelProduct;
  checked: boolean;
  includeSoldOut: boolean;
  disabled: boolean;
  onPointerDown: (event: React.PointerEvent) => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
  onToggle: (on: boolean) => void;
}) {
  const count = countLabels(product, includeSoldOut);
  return (
    <li>
      <label
        onPointerDown={onPointerDown}
        className={`flex cursor-pointer items-center gap-4 py-3 hover:bg-cream/60 ${checked ? "bg-cream/60" : ""}`}
      >
        <input
          type="checkbox"
          aria-label={`Select ${product.itemCode} ${product.productName}`}
          className="size-5 shrink-0 accent-forest"
          checked={checked}
          disabled={disabled}
          onKeyDown={onKeyDown}
          onChange={(event) => onToggle(event.target.checked)}
        />
        <div className="size-14 shrink-0 overflow-hidden rounded bg-cream">
          {product.thumbnailSrc ? (
            // Admin previews of private photos: never through next/image's shared cache.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={product.thumbnailSrc} alt="" className="size-full object-cover" loading="lazy" />
          ) : (
            <span className="flex size-full items-center justify-center text-[10px] text-muted">No photo</span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
            {product.brand} · <span className="font-mono normal-case">{product.itemCode}</span> · {DEPARTMENTS[product.department].label} ·{" "}
            {STATUS_LABELS[product.itemStatus]}
          </p>
          <p className="truncate text-sm font-semibold">{product.productName}</p>
          {product.name.shortened ? (
            <p className="text-xs font-semibold text-ink">
              Name too long, shortened to “{product.name.text}”.{" "}
              <Link href={`/admin/products/${product.id}#label-name`} className="underline">
                Set a label name
              </Link>
            </p>
          ) : null}
          <p className="text-xs text-muted">
            {product.name.source === "label-name" && !product.name.shortened ? <>Prints “{product.name.text}” · </> : null}
            {sizesText(product, includeSoldOut)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1 text-right">
          <PublicationBadge status={product.status} />
          <span className={`text-xs font-semibold ${count === 0 ? "text-muted" : ""}`}>{pluralize(count, "label")}</span>
        </div>
      </label>
    </li>
  );
}
