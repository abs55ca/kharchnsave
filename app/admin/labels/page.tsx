import type { Metadata } from "next";
import Form from "next/form";
import Link from "@/components/admin/admin-link";
import { Suspense } from "react";
import { AccessNotice } from "@/components/admin/access-notice";
import { AdminNav } from "@/components/admin/admin-nav";
import { LabelBatch } from "@/components/admin/label-batch";
import { labelFiltersHref, listLabelProducts, parseLabelFilters, type LabelFilters, type LabelStatusFilter } from "@/lib/admin/labels";
import { getAdminPageClient } from "@/lib/auth/admin";
import { DEPARTMENTS, PRODUCT_DEPARTMENTS, STATUS_LABELS, STYLE_LABELS } from "@/lib/catalog/labels";
import type { Style } from "@/lib/catalog/types";
import { BATCH_MAX_PRODUCTS } from "@/lib/labels/batch";
import { pluralize } from "@/lib/format";

export const metadata: Metadata = {
  title: "Print labels",
};

const STATUS_OPTIONS: Record<LabelStatusFilter, string> = {
  active: "Drafts and published",
  published: "Published",
  draft: "Drafts",
  archived: "Archived",
  all: "All",
};

const SELECT =
  "h-10 rounded-md border border-line bg-white px-3 text-sm focus:border-forest focus:outline-none focus-visible:outline-2 focus-visible:outline-forest";

export default function PrintLabelsPage({ searchParams }: PageProps<"/admin/labels">) {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading…</p>}>
      <PrintLabels searchParams={searchParams} />
    </Suspense>
  );
}

async function PrintLabels({ searchParams }: Pick<PageProps<"/admin/labels">, "searchParams">) {
  const filters = parseLabelFilters(await searchParams);
  const href = labelFiltersHref(filters);
  const { access, supabase } = await getAdminPageClient(href);
  if (!supabase) return <AccessNotice access={access} retryHref={href} />;

  let result: Awaited<ReturnType<typeof listLabelProducts>>;
  try {
    result = await listLabelProducts(supabase, filters);
  } catch (error) {
    console.error("[admin]", (error as Error).message);
    return (
      <>
        <AdminNav current="labels" email={access.email} />
        <p role="alert" className="text-sm font-medium text-danger">
          Products couldn&apos;t be loaded right now.{" "}
          <Link href={href} className="underline">
            Try again
          </Link>
        </p>
      </>
    );
  }
  const { items, total } = result;
  const filtered = href !== "/admin/labels";

  return (
    <>
      <AdminNav current="labels" email={access.email} />
      <h1 className="text-2xl font-extrabold tracking-tight md:text-3xl">Print labels</h1>
      <p className="mt-1 max-w-3xl text-sm text-muted">
        Labels for several shoes in one file. Choose a category (or search), tick the shoes, or tick every one shown,
        then <strong>Download .zpl</strong>. Hold Shift to tick a range. What you tick stays ticked when you change the
        filters. One label per pair on the shelf, including pairs held for an order.
      </p>

      {/* Keyed so the fields show the current filters after "Clear filters" or Back. */}
      <FilterForm key={href} filters={filters} />

      <p className="mt-4 text-sm text-muted">
        {total > items.length
          ? `Showing the newest ${items.length} of ${total} products. Narrow the filters to see the rest.`
          : `${pluralize(total, "product")}, newest first.`}
        {filtered ? (
          <>
            {" "}
            <Link href="/admin/labels" className="font-semibold text-forest underline">
              Clear filters
            </Link>
          </>
        ) : null}
      </p>

      {items.length === 0 ? (
        <p className="mt-6 text-sm">No products match. Try another category or search.</p>
      ) : (
        <LabelBatch products={items} />
      )}

      <aside className="mt-10 max-w-3xl space-y-3 text-sm">
        <h2 className="font-bold">Printing</h2>
        <ol className="list-decimal space-y-2 pl-5">
          <li>
            <strong>Download .zpl</strong>. The file has every label in the order shown, sizes in order within each
            shoe. At most {BATCH_MAX_PRODUCTS} products and 1000 labels a file.
          </li>
          <li>Open Zebra Setup Utilities and select the ZD888.</li>
          <li>Use its option to send a file to the printer, and choose the downloaded file.</li>
        </ol>
        <p className="text-muted">
          The labels are the same as on each product&apos;s own label page (name, EU size, barcode). A shoe whose label
          name is too long still gets a label here, with the name cut short to fit (the list shows what prints).
          For a better short name, set a label name on its product page.
        </p>
      </aside>
    </>
  );
}

function FilterForm({ filters }: { filters: LabelFilters }) {
  return (
    // Client-side navigation (next/form), so the layout and the selection in it stay.
    <Form action="/admin/labels" prefetch={false} scroll={false} className="mt-6 flex flex-wrap items-end gap-3">
      <div>
        <label htmlFor="label-category" className="mb-1.5 block text-sm font-semibold">
          Category
        </label>
        <select id="label-category" name="category" defaultValue={filters.department ?? ""} className={SELECT}>
          <option value="">All</option>
          {PRODUCT_DEPARTMENTS.map((department) => (
            <option key={department} value={department}>
              {department === "unisex" ? "Unisex (men and women)" : DEPARTMENTS[department].label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="label-style" className="mb-1.5 block text-sm font-semibold">
          Style
        </label>
        <select id="label-style" name="style" defaultValue={filters.style ?? ""} className={SELECT}>
          <option value="">Any</option>
          {(Object.keys(STYLE_LABELS) as Style[]).map((style) => (
            <option key={style} value={style}>
              {STYLE_LABELS[style]}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="label-type" className="mb-1.5 block text-sm font-semibold">
          New or pre-loved
        </label>
        <select id="label-type" name="type" defaultValue={filters.itemStatus ?? ""} className={SELECT}>
          <option value="">Both</option>
          <option value="preloved">{STATUS_LABELS.preloved}</option>
          <option value="new">{STATUS_LABELS.new}</option>
        </select>
      </div>
      <div>
        <label htmlFor="label-status" className="mb-1.5 block text-sm font-semibold">
          Status
        </label>
        <select id="label-status" name="status" defaultValue={filters.status} className={SELECT}>
          {(Object.keys(STATUS_OPTIONS) as LabelStatusFilter[]).map((status) => (
            <option key={status} value={status}>
              {STATUS_OPTIONS[status]}
            </option>
          ))}
        </select>
      </div>
      <div className="min-w-0 flex-1 sm:max-w-xs">
        <label htmlFor="label-search" className="mb-1.5 block text-sm font-semibold">
          Search
        </label>
        <input
          id="label-search"
          name="q"
          type="search"
          defaultValue={filters.q}
          placeholder="Name, brand, colour or item code"
          className={`${SELECT} w-full`}
        />
      </div>
      <button type="submit" className="btn btn-outline h-10">
        Show
      </button>
    </Form>
  );
}
