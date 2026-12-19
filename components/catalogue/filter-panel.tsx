"use client";

import Link from "next/link";
import { useId, useState } from "react";
import type { FacetOption, Facets } from "@/lib/catalog/catalog";
import { toggleValue, type PriceRangeId } from "@/lib/catalog/query";
import { useCatalogue } from "./catalogue-state";

function Fieldset({
  legend,
  aside,
  children,
}: {
  legend: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="py-4 first:pt-0">
      <fieldset className="relative">
        <legend className="float-left mb-2.5 w-full font-heading text-sm font-bold">
          {legend}
        </legend>
        {aside ? <div className="absolute right-0 top-0">{aside}</div> : null}
        <div className="clear-both">{children}</div>
      </fieldset>
    </div>
  );
}

/** Options that can narrow the results, plus any already chosen (so they can be cleared). */
function visible<T extends { count: number; value: unknown }>(options: T[], selected: unknown[]) {
  return options.filter((o) => o.count > 0 || selected.includes(o.value));
}

function CheckboxList<V extends string>({
  name,
  options,
  selected,
  onToggle,
  limit,
}: {
  name: string;
  options: FacetOption<V>[];
  selected: V[];
  onToggle: (value: V) => void;
  /** Show this many (plus any chosen) until "Show all" is pressed. */
  limit?: number;
}) {
  const id = useId();
  const [showAll, setShowAll] = useState(false);
  const all = visible(options, selected);
  const collapsed = limit !== undefined && !showAll && all.length > limit + 2;
  const shown = collapsed ? all.filter((o, i) => i < limit || selected.includes(o.value)) : all;
  return (
    <>
    <ul className="space-y-1">
      {shown.map((option) => {
        const checked = selected.includes(option.value);
        const disabled = option.count === 0 && !checked;
        const inputId = `${id}-${option.value}`;
        return (
          <li key={option.value}>
            <label
              htmlFor={inputId}
              className={`flex min-h-9 items-center gap-2.5 rounded-sm py-1 text-sm ${
                disabled ? "cursor-not-allowed text-muted/60" : "cursor-pointer hover:text-forest"
              }`}
            >
              <input
                id={inputId}
                type="checkbox"
                name={name}
                value={option.value}
                checked={checked}
                disabled={disabled}
                onChange={() => onToggle(option.value)}
                className="size-4 shrink-0 accent-forest"
              />
              <span className="flex-1">{option.label}</span>
              <span className="text-xs text-muted">{option.count}</span>
            </label>
          </li>
        );
      })}
    </ul>
    {limit !== undefined && all.length > limit + 2 ? (
      <button
        type="button"
        onClick={() => setShowAll((v) => !v)}
        aria-expanded={showAll}
        className="mt-1 min-h-9 text-sm font-semibold text-forest link-underline"
      >
        {showAll ? "Show fewer" : `Show all ${all.length}`}
      </button>
    ) : null}
    </>
  );
}

function SizeGrid({ options }: { options: FacetOption<number>[] }) {
  const { query, update } = useCatalogue();
  const id = useId();
  const shown = visible(options, query.sizes);
  if (shown.length === 0) return <p className="text-sm text-muted">No sizes match the other filters.</p>;
  return (
    <ul className="grid grid-cols-5 gap-1.5">
      {shown.map((option) => {
        const checked = query.sizes.includes(option.value);
        const disabled = option.count === 0 && !checked;
        const inputId = `${id}-${option.value}`;
        return (
          <li key={option.value}>
            <input
              id={inputId}
              type="checkbox"
              name="size"
              value={option.value}
              checked={checked}
              disabled={disabled}
              onChange={() =>
                update({
                  sizes: toggleValue(query.sizes, option.value).sort((a, b) => a - b),
                })
              }
              className="peer sr-only"
            />
            <label
              htmlFor={inputId}
              title={`${option.count} ${option.count === 1 ? "item" : "items"}`}
              className="flex h-10 cursor-pointer items-center justify-center rounded-md border border-line text-[13px] font-medium peer-checked:border-forest peer-checked:bg-forest peer-checked:text-white peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-forest peer-disabled:cursor-not-allowed peer-disabled:border-dashed peer-disabled:text-muted/50 hover:border-forest"
            >
              <span className="sr-only">EU </span>
              {option.value}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

type Section = "category" | "type" | "size" | "price" | "brand" | "condition" | "style" | "offers" | "stock";

/**
 * The order shoppers decide in: kids by size, budget and light-up shoes;
 * adults by size, brand, price and grade. Options with nothing to show are
 * hidden (unless chosen, so they can be cleared); long brand lists collapse.
 */
function sectionOrder(query: ReturnType<typeof useCatalogue>["query"]): Section[] {
  const kidsOnly = query.categories.length > 0 && query.categories.every((c) => c === "kids");
  const adultOnly =
    (query.categories.length > 0 && query.categories.every((c) => c !== "kids")) ||
    (query.types.length === 1 && query.types[0] === "preloved");
  if (kidsOnly) return ["size", "price", "offers", "style", "stock", "category", "type", "condition", "brand"];
  if (adultOnly) return ["size", "brand", "price", "condition", "style", "offers", "stock", "category", "type"];
  return ["category", "size", "price", "brand", "condition", "type", "style", "offers", "stock"];
}

export function FilterPanel({ facets }: { facets: Facets }) {
  const { query, update } = useCatalogue();
  const priceId = useId();
  const kidsOnly = query.categories.length > 0 && query.categories.every((c) => c === "kids");

  const prices = [{ value: null, label: "Any price", count: null }, ...facets.prices].filter(
    (o) => o.count === null || o.count > 0 || query.price === o.value,
  );
  const offers = [
    ...(facets.lightUp > 0 || query.lightUp ? [{ value: "lights", label: "Light-up (lights tested)", count: facets.lightUp }] : []),
    ...(facets.onSale > 0 || query.onSale ? [{ value: "sale", label: "On sale", count: facets.onSale }] : []),
  ];
  const hasAny = (options: FacetOption<string>[], selected: string[]) => visible(options, selected).length > 0;

  const sections: Record<Section, React.ReactNode> = {
    category: (
      <Fieldset key="category" legend="Category">
        <CheckboxList
          name="category"
          options={facets.categories}
          selected={query.categories}
          onToggle={(v) => update({ categories: toggleValue(query.categories, v) })}
        />
      </Fieldset>
    ),
    // All kids' shoes are new and graded New: those filters only show if already chosen.
    type:
      !kidsOnly || query.types.length > 0 ? (
        <Fieldset key="type" legend="New or pre-loved">
          <CheckboxList
            name="type"
            options={facets.types}
            selected={query.types}
            onToggle={(v) => update({ types: toggleValue(query.types, v) })}
          />
        </Fieldset>
      ) : null,
    size: (
      <Fieldset
        key="size"
        legend="Size (EU)"
        aside={
          <Link href={kidsOnly ? "/size-guide#kids-sizes" : "/size-guide"} className="text-xs text-forest link-underline">
            Size guide
          </Link>
        }
      >
        <SizeGrid options={facets.sizes} />
      </Fieldset>
    ),
    price: (
      <Fieldset key="price" legend={kidsOnly ? "Budget" : "Price"}>
        <ul className="space-y-1">
          {prices.map((option) => {
            const inputId = `${priceId}-${option.value ?? "any"}`;
            const checked = query.price === option.value;
            return (
              <li key={inputId}>
                <label htmlFor={inputId} className="flex min-h-9 cursor-pointer items-center gap-2.5 py-1 text-sm hover:text-forest">
                  <input
                    id={inputId}
                    type="radio"
                    // Unique per panel: the desktop and mobile panels can both be in
                    // the DOM, and same-named radios outside a form share one group.
                    name={`price-${priceId}`}
                    checked={checked}
                    onChange={() => update({ price: option.value as PriceRangeId | null })}
                    className="size-4 shrink-0 accent-forest"
                  />
                  <span className="flex-1">{option.label}</span>
                  {option.count !== null ? <span className="text-xs text-muted">{option.count}</span> : null}
                </label>
              </li>
            );
          })}
        </ul>
      </Fieldset>
    ),
    brand: hasAny(facets.brands, query.brands) ? (
      <Fieldset key="brand" legend="Brand">
        <CheckboxList
          name="brand"
          options={facets.brands}
          selected={query.brands}
          limit={8}
          onToggle={(v) => update({ brands: toggleValue(query.brands, v) })}
        />
      </Fieldset>
    ) : null,
    condition:
      !kidsOnly || query.conditions.length > 0 ? (
        <Fieldset
          key="condition"
          legend="Condition"
          aside={
            <Link href="/condition-guide" className="text-xs text-forest link-underline">
              What do these mean?
            </Link>
          }
        >
          <CheckboxList
            name="condition"
            options={facets.conditions}
            selected={query.conditions}
            onToggle={(v) => update({ conditions: toggleValue(query.conditions, v) })}
          />
        </Fieldset>
      ) : null,
    style: hasAny(facets.styles, query.styles) ? (
      <Fieldset key="style" legend="Style">
        <CheckboxList
          name="style"
          options={facets.styles}
          selected={query.styles}
          onToggle={(v) => update({ styles: toggleValue(query.styles, v) })}
        />
      </Fieldset>
    ) : null,
    offers:
      offers.length > 0 ? (
        <Fieldset key="offers" legend={kidsOnly ? "Light-up and deals" : "Deals and features"}>
          <CheckboxList
            name="offers"
            options={offers}
            selected={[...(query.lightUp ? ["lights"] : []), ...(query.onSale ? ["sale"] : [])]}
            onToggle={(v) => update(v === "lights" ? { lightUp: !query.lightUp } : { onSale: !query.onSale })}
          />
        </Fieldset>
      ) : null,
    stock: (
      <Fieldset key="stock" legend="Availability">
        <CheckboxList
          name="stock"
          options={[{ value: "in", label: "In stock only", count: facets.inStock }]}
          selected={query.inStock ? ["in"] : []}
          onToggle={() => update({ inStock: !query.inStock })}
        />
      </Fieldset>
    ),
  };

  return <div className="divide-y divide-line">{sectionOrder(query).map((key) => sections[key])}</div>;
}
