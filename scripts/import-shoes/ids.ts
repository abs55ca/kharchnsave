import { createHash } from "node:crypto";

/*
 * Import identifiers, all from the photos' contents (SHA-256 of the original
 * files' bytes), so they don't depend on file names, dates or upload order:
 *
 * - productKey: one pair = its photos, in order. The same folder processed
 *   again has the same key; two physical pairs with identical details (same
 *   brand, name, size, grade and price) have different photos, so different keys.
 * - photoId: the database id of one photo of one product. It depends on the
 *   product's id too, so a product deleted in the admin and imported again
 *   gets new ids (the database keeps a record of every id it has seen).
 *   Finding a product's photos by these ids is how a rerun recognises a
 *   product even without the local state file.
 */

export const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

export function productKey(photoHashes: string[]) {
  return sha256(`kharchnsave-shoe-import:v1\n${photoHashes.join("\n")}`).slice(0, 32);
}

/** A UUID (version 4 layout, so every UUID check accepts it) derived from the text. */
export function uuidFrom(text: string) {
  const h = sha256(text);
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function photoId(productId: string, photoHash: string) {
  return uuidFrom(`kharchnsave-shoe-import-photo:v1\n${productId}\n${photoHash}`);
}
