import { join } from "node:path";
import { EMPTY_PRODUCT, LIMITS, STYLES, suggestSlug, validateProduct, type ProductFields, type SizeRow } from "@/lib/admin/product-input";
import { DEPARTMENTS } from "@/lib/catalog/labels";
import type { Department, Style } from "@/lib/catalog/types";
import { DEFAULT_ENDING, scorePrice } from "@/lib/pricing/rules";
import { GENDERS, parseProductName, type ParsedName } from "./filename";
import { productKey } from "./ids";
import type { Group, ScanIssue } from "./scan";

/*
 * Turns each group of photos into a draft product, checked with the admin
 * form's own rules (validateProduct), or into a reason it can't be imported.
 * Nothing here writes anything.
 */

/** What's known about a photo after reading it (or why it can't be used). */
export type PhotoCheck = { ok: true; sha256: string; width: number; height: number; storedBytes: number } | { ok: false; error: string };

/** Optional extra details for a pair, keyed by its product-information photo's file name. */
export type Details = { colour?: string; styles?: Style[]; description?: string; conditionNotes?: string[] };

/** The colour isn't in the file name; shown until someone fills it in. */
export const UNKNOWN_COLOUR = "See photos";

export type PlannedPhoto = { name: string; sha256: string | null; width?: number; height?: number; storedBytes?: number; error?: string };

export type Status = "ready" | "duplicate" | "invalid";

export type PlannedProduct = {
  number: number;
  key: string | null;
  folder: string;
  dir: string;
  metadata: string;
  photos: PlannedPhoto[];
  parsed: ParsedName | null;
  fields: ProductFields | null;
  sizes: SizeRow[];
  /** The web address before any "-2", "-3" for a second pair with the same details. */
  slugBase: string;
  status: Status;
  errors: string[];
  warnings: string[];
  /** Set for a product an earlier run created (from the state file). */
  existing?: { productId: string; done: boolean };
};

export type PlanOptions = {
  checkPhoto: (path: string) => Promise<PhotoCheck>;
  /** Brand spellings already in the shop (reused case-insensitively). */
  existingBrands?: string[];
  /** Web addresses already taken (a new product gets the next free one). */
  takenSlugs?: Iterable<string>;
  /** Products from earlier runs, by product key. */
  known?: Map<string, { productId?: string; slug?: string; done?: boolean }>;
  details?: Record<string, Details>;
};

const brandKey = (b: string) => b.toLowerCase().replace(/\s+/g, " ").trim();

/** The department a folder's name suggests ("Women", "Mens shoes"), if any. */
export function departmentFromPath(folder: string): Department | null {
  if (/\bunisex\b/i.test(folder)) return "unisex";
  if (/\b(women|womens|women's|ladies|female)\b/i.test(folder)) return "women";
  if (/\b(men|mens|men's|gents|male)\b/i.test(folder)) return "men";
  if (/\b(kids?|children)\b/i.test(folder)) return "kids";
  return null;
}

/**
 * A short factual description from the file name only (nothing invented).
 * The grade isn't repeated here: the shop shows it from the product's
 * condition, so a later regrade can't leave the description saying another
 * grade (lib/catalog/grade-copy.ts).
 */
export function describePair(p: ParsedName, brand: string) {
  const who = p.department === "unisex" ? "unisex (men's and women's)" : DEPARTMENTS[p.department].possessive.toLowerCase();
  return `Pre-loved ${brand} ${p.model}, ${who}, in EU ${p.size}. The photos show this exact pair.`;
}

export async function makePlan(groups: Group[], scanIssues: ScanIssue[], options: PlanOptions) {
  const brands = new Map<string, string>();
  for (const b of options.existingBrands ?? []) if (!brands.has(brandKey(b))) brands.set(brandKey(b), b);
  const taken = new Set(options.takenSlugs ?? []);
  const products: PlannedProduct[] = [];

  for (const [i, group] of groups.entries()) {
    const product: PlannedProduct = {
      number: i + 1,
      key: null,
      folder: group.folder,
      dir: group.dir,
      metadata: group.metadata,
      photos: [],
      parsed: null,
      fields: null,
      sizes: [],
      slugBase: "",
      status: "invalid",
      errors: [],
      warnings: [],
    };
    products.push(product);

    for (const name of group.photos) {
      const check = await options.checkPhoto(join(group.dir, name));
      product.photos.push(check.ok ? { name, sha256: check.sha256, width: check.width, height: check.height, storedBytes: check.storedBytes } : { name, sha256: null, error: check.error });
      if (!check.ok) product.errors.push(`${name}: ${check.error}`);
    }
    if (group.photos.length > LIMITS.photos) product.errors.push(`${group.photos.length} photos; the shop allows at most ${LIMITS.photos} per product.`);
    if (group.photos.length < 2) product.warnings.push("Only the product-information photo: no other photos of this pair.");
    if (product.photos.every((p) => p.sha256)) product.key = productKey(product.photos.map((p) => p.sha256!));

    const name = parseProductName(group.metadata);
    if (!name.ok) {
      product.errors.push(...name.errors);
      continue;
    }
    product.warnings.push(...name.warnings);
    const parsed = (product.parsed = name.value);

    const folderSays = departmentFromPath(group.folder);
    if (folderSays && folderSays !== parsed.department) {
      product.warnings.push(`The folder name suggests ${DEPARTMENTS[folderSays].label}; the file name's "${parsed.genderCode}" (${GENDERS[parsed.genderCode].label}) is used.`);
    }

    // One spelling per brand: the shop's, else the first in this batch.
    const brand = brands.get(brandKey(parsed.brand)) ?? parsed.brand;
    if (!brands.has(brandKey(parsed.brand))) brands.set(brandKey(parsed.brand), parsed.brand);
    if (brand !== parsed.brand) product.warnings.push(`Brand "${parsed.brand}" is stored as "${brand}" (the spelling already in use).`);

    if (parsed.percent === 0) product.warnings.push("Percentage 0: a score of 0 means \"needs pricing\"; it's imported as an unpriced draft.");

    const details = options.details?.[group.metadata] ?? options.details?.[`${group.folder}/${group.metadata}`] ?? {};
    const colour = details.colour?.trim() || UNKNOWN_COLOUR;
    if (colour === UNKNOWN_COLOUR) product.warnings.push(`Colour isn't in the file name: set to "${UNKNOWN_COLOUR}" until you fill it in.`);
    const styles = (details.styles ?? []).filter((s) => (STYLES as string[]).includes(s));
    if (styles.length === 0) product.warnings.push("No style (sneakers, running, …): add one before publishing.");

    // A rerun keeps the web address the earlier run used.
    const known = product.key ? options.known?.get(product.key) : undefined;
    const base = suggestSlug({ brand, name: parsed.model, itemStatus: "preloved", sizes: [{ size: String(parsed.size), stock: "1" }] });
    product.slugBase = base;
    let slug = known?.slug ?? base;
    for (let n = 2; !known?.slug && taken.has(slug); n++) slug = `${base.slice(0, LIMITS.slug - String(n).length - 1)}-${n}`;
    taken.add(slug);

    const checked = validateProduct({
      ...EMPTY_PRODUCT,
      name: parsed.model,
      brand,
      colour,
      department: parsed.department,
      styles,
      itemStatus: "preloved",
      condition: parsed.condition,
      conditionNotes: (details.conditionNotes ?? []).join("\n"),
      description: details.description?.trim() || describePair(parsed, brand),
      // An unpriced draft; the score pricing sets the price after the import.
      price: "0",
      autoItemCode: true,
      slug,
      sizes: [{ size: String(parsed.size), stock: "1" }],
    });
    if (!checked.ok) {
      product.errors.push(...Object.entries(checked.errors).map(([field, message]) => `${field}: ${message}`));
      continue;
    }
    product.fields = checked.fields;
    product.sizes = checked.sizes;
    if (product.errors.length === 0) {
      product.status = "ready";
      if (known?.productId) {
        product.existing = { productId: known.productId, done: !!known.done };
        if (known.done) product.status = "duplicate";
      }
    }
  }

  // The same photo in two pairs: neither is imported until that's sorted out.
  const owners = new Map<string, PlannedProduct[]>();
  for (const p of products) for (const photo of p.photos) if (photo.sha256) owners.set(photo.sha256, [...(owners.get(photo.sha256) ?? []), p]);
  for (const [, list] of owners) {
    if (list.length < 2) continue;
    for (const p of new Set(list)) {
      const others = [...new Set(list)].filter((o) => o !== p);
      const message = others.length
        ? `A photo is identical to one in product ${others.map((o) => `#${o.number} (${o.folder})`).join(", ")}.`
        : "The same photo appears twice in this pair.";
      if (!p.errors.includes(message)) p.errors.push(message);
      p.status = "invalid";
    }
  }

  return { products, scanIssues };
}

/** The price the score gives under a group maximum, before the per-product spread. */
export function estimatePrice(maxPaisa: number | null, score: number, ending = DEFAULT_ENDING): number | null {
  if (!maxPaisa || score <= 0) return null;
  const r = scorePrice(maxPaisa, score, ending);
  return r.status === "ok" ? r.pricePaisa : null;
}
