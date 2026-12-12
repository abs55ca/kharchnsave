import { join } from "node:path";
import { LIMITS, type ProductFields, type SizeRow } from "@/lib/admin/product-input";
import { recordUploadedPhoto } from "@/lib/admin/photo-registration";
import { photoObjectPath } from "@/lib/catalog/photos";
import { fullName } from "@/lib/catalog/product-utils";
import type { DbError, DbResult } from "@/lib/db/retry";
import { photoId } from "./ids";
import type { PlannedProduct } from "./plan";

/*
 * Creates each ready product as a DRAFT through the admin product functions
 * (admin_create_product), then uploads its photos one at a time, in the
 * source order, each recorded with admin_add_product_image (which gives it
 * the next display position: 0 is the main photo). Each upload is awaited
 * before the next starts, so the order can't change, and the product's
 * photos are compared with the source sequence at the end.
 *
 * Safe to run again:
 * - The state file (one per Supabase project) records each product's key,
 *   web address and id, saved after every step.
 * - Without it, a product is still recognised: its photos' database ids are
 *   derived from the product id and the photos' contents (ids.ts), so a
 *   product with the expected first photo is the earlier import.
 * - A product whose creation got no answer is looked up by the web address
 *   that was saved before asking.
 * A product that fails is recorded with the reason, and the run continues
 * with the next one; it stays an unpublished draft until a rerun completes it.
 */

export type ProductState = { version: number; slug: string; name: string; photoIds: string[] };

export type Backend = {
  /** id and web address of every product in the shop (drafts too). */
  listProducts(): Promise<{ id: string; slug: string }[]>;
  get(id: string): Promise<ProductState | null>;
  create(fields: ProductFields, sizes: SizeRow[]): Promise<DbResult<{ id: string }>>;
  /** The photo as stored (checked and re-encoded by the site's preparePhoto). */
  prepare(path: string): Promise<{ data: Buffer; width: number; height: number }>;
  /** An object already at the path (an earlier attempt, same id and file) counts as uploaded. */
  upload(path: string, data: Buffer): Promise<{ ok: true } | { ok: false; message: string }>;
  addImage(args: { productId: string; version: number; imageId: string; path: string; width: number; height: number; alt: string }): Promise<DbResult<number>>;
  removeUpload(path: string): Promise<void>;
  sleep?(ms: number): Promise<void>;
};

export type ImportEntry = {
  folder: string;
  metadata: string;
  slug?: string;
  productId?: string;
  photos?: number;
  done?: boolean;
  score?: number;
  priced?: { groupId: string; pricePaisa: number | null; at: string };
  lastError?: string;
  createdAt?: string;
  finishedAt?: string;
};

export type ImportState = { project: string; products: Record<string, ImportEntry> };

export type Outcome = {
  number: number;
  key: string;
  folder: string;
  result: "created" | "resumed" | "found" | "duplicate" | "failed";
  photosUploaded: number;
  productId?: string;
  message?: string;
};

export type Log = (line: string) => void;

const describe = (e: DbError | null | undefined) => [e?.code, e?.hint, e?.message].filter(Boolean).join(" ");
const UPLOAD_DELAYS = [1000, 3000, 8000];

class ProductFailed extends Error {}

export async function runImport(
  products: PlannedProduct[],
  backend: Backend,
  state: ImportState,
  save: (s: ImportState) => Promise<void>,
  log: Log,
): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  const sleep = backend.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // Read once, when the first pair needs it (assigned in the closure, so typed with `as`).
  let catalogue = null as { id: string; slug: string }[] | null;
  const allProducts = async () => (catalogue ??= await backend.listProducts());

  for (const item of products) {
    if (item.status === "invalid" || !item.key || !item.fields) continue;
    const key = item.key;
    const label = `#${item.number} ${item.folder || "."} · ${fullName({ brand: item.fields.brand, name: item.fields.name })} · EU ${item.sizes[0].size}`;
    const entry = (state.products[key] ??= { folder: item.folder, metadata: item.metadata });
    entry.folder = item.folder;
    entry.metadata = item.metadata;
    entry.score = item.parsed?.percent;
    const outcome: Outcome = { number: item.number, key, folder: item.folder, result: "created", photosUploaded: 0 };
    outcomes.push(outcome);

    try {
      if (entry.done && entry.productId) {
        const existing = await backend.get(entry.productId);
        outcome.productId = entry.productId;
        outcome.result = existing ? "duplicate" : "failed";
        outcome.message = existing ? "already imported" : `imported earlier as ${entry.productId}, which no longer exists (deleted?). Remove its entry from the state file to import it again.`;
        log(`${label}: ${outcome.message}`);
        continue;
      }

      // 1. The product: earlier, found, or new.
      if (!entry.productId) {
        const found = await findEarlierImport(item, entry, await allProducts(), backend);
        if (found) {
          entry.productId = found;
          entry.slug = (await backend.get(found))?.slug ?? entry.slug;
          outcome.result = "found";
          log(`${label}: found from an earlier run (${found})`);
        } else {
          entry.slug = item.fields.slug;
          await save(state); // the web address is saved before asking, to find it if the answer is lost
          const created = await backend.create({ ...item.fields, slug: entry.slug }, item.sizes);
          if (created.error || !created.data?.id) {
            const again = (await backend.listProducts()).find((p) => p.slug === entry.slug)?.id;
            if (!again) throw new ProductFailed(`couldn't create the product (${describe(created.error) || "no answer"}).`);
            entry.productId = again;
          } else {
            entry.productId = created.data.id;
          }
          entry.createdAt = new Date().toISOString();
          catalogue?.push({ id: entry.productId, slug: entry.slug });
          log(`${label}: draft created`);
        }
        await save(state);
      } else {
        outcome.result = "resumed";
      }
      const productId = (outcome.productId = entry.productId);

      // 2. Its photos, strictly in order.
      const expected = item.photos.map((p) => photoId(productId, p.sha256!));
      let current = await backend.get(productId);
      if (!current) throw new ProductFailed(`product ${productId} no longer exists (deleted?). Remove its entry from the state file to import it again.`);
      if (current.name !== item.fields.name) throw new ProductFailed(`product ${productId} is now named "${current.name}", not "${item.fields.name}"; stopping rather than guessing.`);
      if (!current.photoIds.every((id, i) => id === expected[i])) {
        throw new ProductFailed(`product ${productId} has photos that aren't this pair's source sequence (changed in the admin?). Check it in Admin → Products.`);
      }
      let version = current.version;
      for (let n = current.photoIds.length; n < item.photos.length; n++) {
        const photo = item.photos[n];
        const imageId = expected[n];
        const path = photoObjectPath(productId, imageId);
        const prepared = await backend.prepare(join(item.dir, photo.name));
        let uploaded = await backend.upload(path, prepared.data);
        for (const delay of UPLOAD_DELAYS) {
          if (uploaded.ok) break;
          log(`${label}: upload of ${photo.name} failed (${uploaded.message}); retrying in ${delay / 1000} s`);
          await sleep(delay);
          uploaded = await backend.upload(path, prepared.data);
        }
        if (!uploaded.ok) throw new ProductFailed(`couldn't upload ${photo.name} (${uploaded.message}). Run the import again to continue.`);
        const alt = `${fullName({ brand: item.fields.brand, name: item.fields.name })}, photo ${n + 1} of ${item.photos.length}`.slice(0, LIMITS.alt);
        const recorded = await recordUploadedPhoto(
          () => backend.addImage({ productId, version, imageId, path, width: prepared.width, height: prepared.height, alt }),
          () => backend.removeUpload(path),
        );
        if (recorded.kind === "unknown") throw new ProductFailed(`no answer when recording ${photo.name}. Run the import again: it checks and continues (never records it twice).`);
        if (recorded.kind === "refused") throw new ProductFailed(`${photo.name} was refused (${describe(recorded.error)}).`);
        version = recorded.version;
        entry.photos = n + 1;
        outcome.photosUploaded++;
        await save(state);
      }

      // 3. The result must be exactly the source sequence.
      current = await backend.get(productId);
      if (!current || current.photoIds.length !== expected.length || current.photoIds.some((id, i) => id !== expected[i])) {
        throw new ProductFailed("after uploading, the product's photos don't match the source sequence. Check it in Admin → Products.");
      }
      if (outcome.result === "found" && outcome.photosUploaded === 0) {
        outcome.result = "duplicate";
        outcome.message = "already imported (recognised by its photos)";
      }
      entry.done = true;
      entry.photos = expected.length;
      entry.finishedAt = new Date().toISOString();
      delete entry.lastError;
      await save(state);
      log(`${label}: ${expected.length} photos in order ✓`);
    } catch (error) {
      outcome.result = "failed";
      outcome.message = error instanceof ProductFailed ? error.message : `unexpected error: ${error instanceof Error ? error.message : String(error)}`;
      entry.lastError = outcome.message;
      await save(state);
      log(`${label}: FAILED: ${outcome.message}`);
    }
  }
  return outcomes;
}

/**
 * A product an earlier run created for this pair: the web address saved
 * before an unanswered creation, or a product at this pair's address (or
 * "-2", "-3", …) whose first photo has the id this pair's first photo would
 * get there. A product without photos is only claimed by its saved address.
 */
async function findEarlierImport(item: PlannedProduct, entry: ImportEntry, catalogue: { id: string; slug: string }[], backend: Backend) {
  if (entry.slug) {
    const bySaved = catalogue.find((p) => p.slug === entry.slug);
    if (bySaved) {
      const state = await backend.get(bySaved.id);
      if (state && (state.photoIds.length === 0 ? state.name === item.fields!.name : state.photoIds[0] === photoId(bySaved.id, item.photos[0].sha256!))) return bySaved.id;
    }
  }
  const base = item.slugBase;
  const numbered = (slug: string) => slug.startsWith(`${base}-`) && /^\d+$/.test(slug.slice(base.length + 1));
  const candidates = catalogue.filter((p) => p.slug === base || p.slug === item.fields!.slug || numbered(p.slug));
  for (const c of candidates) {
    const state = await backend.get(c.id);
    if (state?.photoIds[0] && state.photoIds[0] === photoId(c.id, item.photos[0].sha256!)) return c.id;
  }
  return null;
}
