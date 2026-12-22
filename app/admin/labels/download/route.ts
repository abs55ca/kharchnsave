import { getLabelProducts } from "@/lib/admin/labels";
import { AdminDataError } from "@/lib/admin/products";
import { getAdminClient } from "@/lib/auth/admin";
import { UUID_PATTERN } from "@/lib/catalog/photos";
import { BATCH_MAX_PRODUCTS, buildBatch } from "@/lib/labels/batch";

/**
 * POST /admin/labels/download   {"ids": [product ids], "includeSoldOut": false}
 *
 * One .zpl file with the labels of several products, for the Print labels
 * page (/admin/labels). Like a product's own download route, it checks the
 * verified admin and reads every name, size, stock count and barcode again
 * with their session; the request only chooses the products (in print
 * order) and whether sold-out sizes get a label (lib/labels/batch.ts).
 * Reading only: nothing is changed. JSON only, and refused from other sites
 * (Sec-Fetch-Site), so another page can't start a download. Never cached.
 */
const PRIVATE = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { ...PRIVATE, "Content-Type": "text/plain; charset=utf-8" } });

export async function POST(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return text("Not allowed", 403);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return text("Send JSON.", 415);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return text("Send JSON.", 400);
  }
  const { ids, includeSoldOut } = (body ?? {}) as { ids?: unknown; includeSoldOut?: unknown };
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > BATCH_MAX_PRODUCTS ||
    !ids.every((id) => typeof id === "string" && UUID_PATTERN.test(id)) ||
    typeof includeSoldOut !== "boolean"
  ) {
    return text(`Choose 1 to ${BATCH_MAX_PRODUCTS} products.`, 400);
  }
  const unique = [...new Set(ids as string[])];

  const { access, supabase } = await getAdminClient();
  if (!supabase) {
    const status = access.status === "signed-out" ? 401 : access.status === "unavailable" ? 503 : 403;
    return text("Your admin session has ended. Sign in again in a new tab, then download again.", status);
  }

  let products;
  try {
    products = await getLabelProducts(supabase, unique);
  } catch (error) {
    console.error("[admin] Label batch lookup failed:", error instanceof AdminDataError ? error.message : "unknown");
    return text("The products couldn't be loaded right now. Try again.", 503);
  }
  const missing = unique.length - products.length;
  if (missing > 0) {
    return text(`${missing === 1 ? "One selected product no longer exists" : `${missing} selected products no longer exist`}. Reload the page and choose again.`, 409);
  }

  const result = buildBatch(products, { includeSoldOut });
  if (!result.ok) return text(result.error, 409);

  return new Response(result.zpl, {
    headers: {
      ...PRIVATE,
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="labels-${result.products}-products-x${result.labels}.zpl"`,
      "X-Label-Count": String(result.labels),
      "X-Product-Count": String(result.products),
      "X-Skipped-Count": String(result.skipped.length),
    },
  });
}
