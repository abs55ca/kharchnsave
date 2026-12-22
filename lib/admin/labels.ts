import "server-only";
import type { AdminSessionClient } from "@/lib/auth/admin";
import { PRODUCT_DEPARTMENTS, STYLE_LABELS } from "@/lib/catalog/labels";
import type { Department, ItemStatus, Style } from "@/lib/catalog/types";
import { BATCH_MAX_PRODUCTS, type BatchProduct, type BatchUnit } from "@/lib/labels/batch";
import { labelNameFor, shortenLabelName } from "@/lib/labels/name-fit";
import { readTimeout } from "@/lib/supabase/config";
import { adminPhotoSrc, AdminDataError, barcodeOf, cleanSearch, getProductRows, type ProductRow, type PublicationStatus } from "./products";

/*
 * Reads for the Print labels page (/admin/labels) and its download route,
 * through the verified admin's own session. Label names, held stock and
 * barcodes are internal, so they come through admin_get_products (at most
 * 100 products a call).
 */

/** "active": drafts and published products (the default; archived pairs have usually left the shop). */
export const LABEL_STATUSES = ["active", "published", "draft", "archived", "all"] as const;
export type LabelStatusFilter = (typeof LABEL_STATUSES)[number];

export type LabelFilters = {
  q: string;
  department: Department | null;
  style: Style | null;
  itemStatus: ItemStatus | null;
  status: LabelStatusFilter;
};

/** The page's filters from its search params; anything unknown is ignored. */
export function parseLabelFilters(params: Record<string, string | string[] | undefined>): LabelFilters {
  const one = (key: string) => (typeof params[key] === "string" ? (params[key] as string) : undefined);
  return {
    q: cleanSearch(one("q")),
    department: PRODUCT_DEPARTMENTS.find((d) => d === one("category")) ?? null,
    style: (Object.keys(STYLE_LABELS) as Style[]).find((s) => s === one("style")) ?? null,
    itemStatus: one("type") === "new" || one("type") === "preloved" ? (one("type") as ItemStatus) : null,
    status: LABEL_STATUSES.find((s) => s === one("status")) ?? "active",
  };
}

export function labelFiltersHref(filters: LabelFilters) {
  const search = new URLSearchParams();
  if (filters.q) search.set("q", filters.q);
  if (filters.department) search.set("category", filters.department);
  if (filters.style) search.set("style", filters.style);
  if (filters.itemStatus) search.set("type", filters.itemStatus);
  if (filters.status !== "active") search.set("status", filters.status);
  const query = search.toString();
  return query ? `/admin/labels?${query}` : "/admin/labels";
}

/** A product as the page shows it; plain data, passed to the browser. */
export type LabelProduct = BatchProduct & {
  id: string;
  /** Always printable here (problem null); shortened: cut down to fit. */
  name: BatchProduct["name"] & { source: "label-name" | "product-name"; shortened: boolean };
  productName: string;
  brand: string;
  department: Department;
  status: PublicationStatus;
  thumbnailSrc: string | null;
};

/**
 * The name to print: the label name (or product name), shortened to fit if
 * it's too long (lib/labels/name-fit.ts shortenLabelName), so every shoe gets
 * a label here. With nothing printable left, the item code.
 */
function printableName(row: ProductRow): LabelProduct["name"] {
  const name = labelNameFor({ labelName: row.label_name, name: row.name });
  if (!name.problem) return { text: name.text, problem: null, source: name.source, shortened: false };
  return { text: shortenLabelName(name.text) || row.item_code, problem: null, source: name.source, shortened: true };
}

function toLabelProduct(row: ProductRow): LabelProduct {
  const name = printableName(row);
  const units: BatchUnit[] = row.product_variants
    .map((v) => ({ size: Number(v.size_eu), onShelf: v.stock + v.reserved, barcode: barcodeOf(v.variant_barcodes) ?? null }))
    .sort((a, b) => a.size - b.size);
  const photo = [...row.product_images].sort((a, b) => a.sort_order - b.sort_order)[0];
  return {
    id: row.id,
    itemCode: row.item_code,
    name,
    productName: row.name,
    brand: row.brand,
    department: row.department as Department,
    itemStatus: row.item_status as ItemStatus,
    status: row.publication_status as PublicationStatus,
    thumbnailSrc: photo ? (photo.storage_path ? adminPhotoSrc(row.id, photo.id, "thumb") : photo.src) : null,
    units,
  };
}

/** The products with these ids that still exist, in the order of `ids`. */
export async function getLabelProducts(supabase: AdminSessionClient, ids: string[]): Promise<LabelProduct[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const rows = (await Promise.all(chunks.map((chunk) => getProductRows(supabase, chunk)))).flat();
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [toLabelProduct(row)] : [];
  });
}

/**
 * Products matching the filters, newest first (an import batch stays
 * together, in the order it was added), at most BATCH_MAX_PRODUCTS.
 * `total` is how many match in all.
 */
export async function listLabelProducts(supabase: AdminSessionClient, filters: LabelFilters) {
  let query = supabase
    .from("products")
    .select("id", { count: "exact" })
    .order("created_at", { ascending: false })
    .order("item_code", { ascending: false })
    .range(0, BATCH_MAX_PRODUCTS - 1);
  if (filters.department) query = query.eq("department", filters.department);
  if (filters.style) query = query.contains("styles", [filters.style]);
  if (filters.itemStatus) query = query.eq("item_status", filters.itemStatus);
  if (filters.status === "active") query = query.in("publication_status", ["draft", "published"]);
  else if (filters.status !== "all") query = query.eq("publication_status", filters.status);
  for (const word of filters.q.split(" ").filter(Boolean)) {
    const pattern = `%${word}%`;
    query = query.or(`name.ilike.${pattern},brand.ilike.${pattern},item_code.ilike.${pattern},slug.ilike.${pattern},colour.ilike.${pattern}`);
  }

  const { data, error, count } = await query.abortSignal(readTimeout());
  if (error) throw new AdminDataError(`Couldn't load products (${error.code || "no code"}).`, { cause: error });
  const items = await getLabelProducts(supabase, (data as { id: string }[]).map((row) => row.id));
  return { items, total: count ?? items.length };
}
