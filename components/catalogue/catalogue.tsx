import Link from "next/link";
import { redirect, RedirectType } from "next/navigation";
import { ProductGrid } from "@/components/product/product-card";
import { filterProducts, getAllProducts, getBrandNames, searchCatalog, type Facets } from "@/lib/catalog/catalog";
import { parseSearchIntent } from "@/lib/catalog/search-intent";
import { DEPARTMENTS, DEPARTMENT_ORDER, STYLE_LABELS } from "@/lib/catalog/labels";
import {
  activeFilterCount,
  catalogHref,
  parseCatalogQuery,
  showAllHref,
  shownCount,
  type CatalogQuery,
} from "@/lib/catalog/query";
import { pluralize } from "@/lib/format";
import { SOON_DEPARTMENTS } from "@/lib/site";
import { CatalogueStateProvider, ResultsRegion } from "./catalogue-state";
import { ActiveFilters, MobileFilters, SortSelect } from "./catalogue-toolbar";
import { FilterPanel } from "./filter-panel";
import { ShowAll } from "./show-all";

type RawSearchParams = Record<string, string | string[] | undefined>;

function catalogueTitle(query: CatalogQuery, raw: RawSearchParams, facets: Facets) {
  if (query.q) return `Results for “${query.q}”`;
  const brand = query.brands.length === 1 ? facets.brands.find((b) => b.value === query.brands[0])?.label : undefined;
  const sizeAndStock = query.sizes.length + (query.inStock ? 1 : 0) + query.categories.length + query.types.length;
  if (brand && query.sizes.length === 1 && activeFilterCount(query) - 1 === sizeAndStock) {
    return `${brand} in EU ${query.sizes[0]}`;
  }
  if (query.sizes.length === 1 && query.categories.length === 1 && activeFilterCount(query) === sizeAndStock) {
    return `${DEPARTMENTS[query.categories[0]].possessive} shoes in EU ${query.sizes[0]}`;
  }
  const onlyDept = query.categories.length === 1 ? query.categories[0] : null;
  const onlyStyle = query.styles.length === 1 ? query.styles[0] : null;
  const others =
    activeFilterCount(query) - query.categories.length - query.styles.length;
  if (others === 0) {
    if (onlyDept && !onlyStyle && query.styles.length === 0) return DEPARTMENTS[onlyDept].title;
    if (onlyDept && onlyStyle) return `${DEPARTMENTS[onlyDept].possessive} ${STYLE_LABELS[onlyStyle]}`;
    if (onlyStyle && query.categories.length === 0) return STYLE_LABELS[onlyStyle];
    if (activeFilterCount(query) === 0 && raw.sort === "newest") return "New Arrivals";
  }
  if (activeFilterCount(query) === 1 && query.sizes.length === 1) {
    return `Shoes in EU ${query.sizes[0]}`;
  }
  return "All Shoes";
}

function EmptyState({ query, facets, total }: { query: CatalogQuery; facets: Facets; total: number }) {
  // Men's or women's shoes with no other filter: that department isn't open yet.
  const soonDept =
    query.categories.length === 1 && activeFilterCount(query) === 1 && !query.q
      ? SOON_DEPARTMENTS.find((d) => d === query.categories[0])
      : undefined;
  if (soonDept) {
    return (
      <div className="rounded-lg border border-dashed border-line px-6 py-12 text-center">
        <p className="eyebrow text-muted">Coming soon</p>
        <h2 className="mt-2 text-lg font-bold">{DEPARTMENTS[soonDept].possessive} shoes are coming soon</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-muted">
          We&apos;re getting {DEPARTMENTS[soonDept].label.toLowerCase()}&apos;s pairs ready. In the meantime, have a look at our kids&apos; shoes.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Link href={DEPARTMENTS.kids.href} className="btn btn-forest">
            {DEPARTMENTS.kids.title}
          </Link>
          <Link href="/coming-soon" className="btn btn-outline">
            What else is coming
          </Link>
        </div>
      </div>
    );
  }
  if (total === 0) {
    return (
      <div className="rounded-lg border border-dashed border-line px-6 py-12 text-center">
        <h2 className="text-lg font-bold">No shoes are listed right now</h2>
        <p className="mx-auto mt-2 max-w-md text-sm text-muted">
          New pairs are added regularly. Please check back soon.
        </p>
      </div>
    );
  }

  const clearFilters = catalogHref({ q: query.q, sort: query.sort });
  // Suggest the nearest sizes that do have stock under the other filters.
  const nearbySizes =
    query.sizes.length > 0
      ? facets.sizes
          .filter((s) => s.count > 0 && !query.sizes.includes(s.value))
          .sort(
            (a, b) =>
              Math.min(...query.sizes.map((x) => Math.abs(x - a.value))) -
              Math.min(...query.sizes.map((x) => Math.abs(x - b.value))),
          )
          .slice(0, 4)
          .sort((a, b) => a.value - b.value)
      : [];

  return (
    <div className="rounded-lg border border-dashed border-line px-6 py-12 text-center">
      <h2 className="text-lg font-bold">No shoes match {query.q ? "this search" : "these filters"}</h2>
      <p className="mx-auto mt-2 max-w-md text-sm text-muted">
        Pre-loved pairs are one-offs, so stock changes often. Try removing a filter or
        browsing a nearby size.
      </p>
      {nearbySizes.length > 0 ? (
        <div className="mt-6">
          <p className="text-sm font-medium">Nearby sizes with pairs available</p>
          <ul className="mt-2 flex flex-wrap justify-center gap-2">
            {nearbySizes.map((size) => (
              <li key={size.value}>
                <Link
                  href={catalogHref({ ...query, sizes: [size.value] })}
                  className="inline-flex h-9 items-center rounded-md border border-line px-3 text-sm font-medium hover:border-forest"
                >
                  EU {size.value}
                  <span className="ml-1.5 text-xs text-muted">({size.count})</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {activeFilterCount(query) > 0 ? (
          <Link href={clearFilters} className="btn btn-forest">
            Clear filters
          </Link>
        ) : null}
        {query.q ? (
          <Link href={catalogHref({ ...query, q: "" })} className="btn btn-outline">
            Clear search
          </Link>
        ) : null}
        {DEPARTMENT_ORDER.map((dept) => (
          <Link key={dept} href={DEPARTMENTS[dept].href} className="btn btn-outline">
            {DEPARTMENTS[dept].title}
          </Link>
        ))}
      </div>
    </div>
  );
}

/**
 * A size typed into search ("Nike 42", "EU 42.5", "Salomon 37.5") becomes
 * the exact size filter (and the brand filter, when only a brand was typed),
 * at a shareable URL. Model numbers stay text ("Air Max 90").
 */
async function readSearch(query: CatalogQuery) {
  if (!query.q) return null;
  const intent = parseSearchIntent(query.q, await getBrandNames());
  if (intent.sizes.length > 0) {
    redirect(
      catalogHref({
        ...query,
        q: intent.text,
        sizes: [...new Set([...query.sizes, ...intent.sizes])].sort((a, b) => a - b),
        brands: intent.brand && !query.brands.includes(intent.brand) ? [...query.brands, intent.brand] : query.brands,
      }),
      RedirectType.replace,
    );
  }
  if (intent.suggestedSize === null || query.sizes.length > 0) return null;
  // "Running 42": kept as text; offer the size too, if it leads anywhere.
  const sized = { ...query, q: intent.suggestionText, sizes: [intent.suggestedSize] };
  const count = filterProducts(await getAllProducts(), sized).length;
  return count > 0 ? { size: intent.suggestedSize, count, href: catalogHref(sized) } : null;
}

export async function Catalogue({ searchParams }: { searchParams: Promise<RawSearchParams> }) {
  const raw = await searchParams;
  const query = parseCatalogQuery(raw);
  const suggestion = await readSearch(query);
  const { results, facets, total } = await searchCatalog(query);
  const title = catalogueTitle(query, raw, facets);
  // One page of cards at a time: the whole catalogue is megabytes of HTML on a phone.
  const shown = shownCount(raw.show, results.length);

  return (
    <CatalogueStateProvider query={query}>
      <div className="mb-5 border-b border-line pb-5">
        <nav aria-label="Breadcrumb" className="text-xs text-muted">
          <ol className="flex gap-1.5">
            <li>
              <Link href="/" className="hover:text-forest hover:underline">
                Home
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page">Shop</li>
          </ol>
        </nav>
        <h1 className="mt-2 text-2xl font-extrabold tracking-tight md:text-3xl">{title}</h1>
        <p className="mt-1 text-sm text-muted" role="status">
          {pluralize(results.length, "item")}
        </p>
      </div>

      <div className="lg:grid lg:grid-cols-[232px_1fr] lg:gap-10">
        <aside aria-label="Filters" className="hidden lg:block">
          <FilterPanel facets={facets} />
        </aside>

        <div className="min-w-0">
          {/* Phones and tablets: Filters, the result count and Sort stay in reach while scrolling. */}
          <div className="sticky top-0 z-20 -mx-4 mb-4 flex min-w-0 items-center justify-between gap-3 border-b border-line bg-white/95 px-4 py-2 backdrop-blur md:-mx-6 md:px-6 lg:static lg:mx-0 lg:justify-end lg:border-0 lg:bg-transparent lg:p-0 lg:backdrop-blur-none">
            <MobileFilters facets={facets} total={results.length} />
            <p className="shrink-0 text-sm font-medium text-muted lg:hidden" aria-hidden="true">
              {pluralize(results.length, "item")}
            </p>
            <SortSelect />
          </div>
          {suggestion ? (
            <p className="mb-4 rounded-md bg-forest-soft px-4 py-3 text-sm">
              Looking for size EU {suggestion.size}?{" "}
              <Link href={suggestion.href} className="font-semibold text-forest link-underline">
                Show {pluralize(suggestion.count, "pair")} in EU {suggestion.size}
              </Link>
            </p>
          ) : null}
          <ActiveFilters facets={facets} />
          <ResultsRegion>
            {results.length > 0 ? (
              <>
                <h2 className="sr-only">Products</h2>
                {/* The first row on a phone (two columns) holds the largest image. */}
                <ProductGrid products={results.slice(0, shown)} eagerCount={2} />
                {shown < results.length ? (
                  <ShowAll href={showAllHref(query, results.length)} shown={shown} total={results.length} />
                ) : null}
              </>
            ) : (
              <EmptyState query={query} facets={facets} total={total} />
            )}
          </ResultsRegion>
        </div>
      </div>
    </CatalogueStateProvider>
  );
}

export function CatalogueSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading shoes…</span>
      <div className="mb-5 border-b border-line pb-5">
        <div className="h-3 w-24 rounded bg-cream" />
        <div className="mt-3 h-8 w-56 rounded bg-cream" />
        <div className="mt-2 h-4 w-16 rounded bg-cream" />
      </div>
      <div className="lg:grid lg:grid-cols-[232px_1fr] lg:gap-10">
        <div className="hidden space-y-3 lg:block">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="h-5 rounded bg-cream" />
          ))}
        </div>
        <ul className="grid grid-cols-2 gap-x-3 gap-y-7 sm:gap-x-4 md:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <li key={i}>
              <div className="aspect-square rounded-md bg-cream" />
              <div className="mt-3 h-3 w-1/3 rounded bg-cream" />
              <div className="mt-2 h-4 w-3/4 rounded bg-cream" />
              <div className="mt-2 h-4 w-1/4 rounded bg-cream" />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
