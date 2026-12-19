import { slugify } from "./product-utils";

/*
 * Reads a size (and, when nothing else is typed, a brand) out of the search
 * box, so "Nike 42" becomes the Nike brand filter plus the exact EU 42 size
 * filter instead of a text search no listing can match.
 *
 *   "EU 42", "eu42", "size 42", "42 EU"   explicit: always a size
 *   "Nike 42", "Salomon 37.5"             a known brand plus one bare size: brand + size
 *   "42", "42.5"                          only a size: a size
 *   "Air Max 90", "Structure 25"          model numbers: kept as text
 *   "Running 42"                          ambiguous: kept as text, with a size suggestion
 *
 * Sizes are exact: EU 42.5 is never EU 42. A size is a whole or half EU size
 * between MIN_SIZE and MAX_SIZE ("42,5" is read as 42.5).
 */

const MIN_SIZE = 15;
const MAX_SIZE = 50;

/** Words that may sit next to a brand and size without making the search ambiguous. */
const FILLER = new Set(["shoe", "shoes", "pair", "pairs", "size", "sizes", "eu", "in", "the", "a"]);

export type SearchIntent = {
  /** Search text left after taking sizes (and a brand) out. */
  text: string;
  /** Exact EU sizes the search asked for. */
  sizes: number[];
  /** Brand filter value (slug), when the search was only a known brand plus a size. */
  brand: string | null;
  /** A bare number that may be a size, kept as text: offer it as a suggestion. */
  suggestedSize: number | null;
  /** The search text without that number, for the suggestion's link. */
  suggestionText: string;
};

function asSize(raw: string): number | null {
  if (!/^\d{2}(?:[.,]5|[.,]0)?$/.test(raw)) return null;
  const n = Number(raw.replace(",", "."));
  return n >= MIN_SIZE && n <= MAX_SIZE ? n : null;
}

function tokenize(q: string) {
  // Keep decimal points inside numbers ("37.5"); split "eu42" and "42eu".
  return q
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/\beu(?=\d)/g, "eu ")
    .replace(/(\d)eu\b/g, "$1 eu")
    .replace(/[^a-z0-9.,]+/g, " ")
    .replace(/(?<!\d)[.,]|[.,](?!\d)/g, " ")
    .split(" ")
    .filter(Boolean);
}

/** Finds which known brand the words name exactly, e.g. ["new", "balance"] → "new-balance". */
function brandFor(words: string[], brands: string[]) {
  const wanted = words.filter((w) => !FILLER.has(w)).join(" ");
  if (!wanted) return null;
  for (const brand of brands) {
    const name = slugify(brand).replace(/-/g, " ");
    if (name && name === wanted && brand.trim().toLowerCase() !== "unbranded") return slugify(brand);
  }
  return null;
}

export function parseSearchIntent(q: string, brands: string[]): SearchIntent {
  const tokens = tokenize(q);
  const sizes: number[] = [];
  const kept: string[] = [];
  const bare: { index: number; size: number }[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    const size = asSize(t);
    if ((t === "eu" || t === "size") && next && asSize(next) !== null) continue; // the number follows
    if (size !== null && (prev === "eu" || prev === "size")) {
      sizes.push(size);
      continue;
    }
    // "42 EU", unless the "EU" belongs to the next number ("Structure 25 EU 42").
    if (size !== null && next === "eu" && asSize(tokens[i + 2] ?? "") === null) {
      sizes.push(size);
      i++; // skip "eu"
      continue;
    }
    if (size !== null) bare.push({ index: kept.length, size });
    kept.push(t);
  }

  let brand: string | null = null;
  let suggestedSize: number | null = null;
  let suggestionText = "";
  const words = kept.filter((_, i) => !bare.some((b) => b.index === i));

  if (bare.length === 1) {
    const only = bare[0].size;
    const meaningful = words.filter((w) => !FILLER.has(w));
    if (meaningful.length === 0) {
      // Just a number (with "shoes" etc.): a size.
      sizes.push(only);
      kept.splice(bare[0].index, 1);
    } else if (sizes.length === 0 && brandFor(words, brands)) {
      // A brand and a size, nothing else.
      sizes.push(only);
      kept.splice(bare[0].index, 1);
    } else if (sizes.length === 0) {
      suggestedSize = only;
      suggestionText = words.join(" ");
    }
  }

  // An explicit size with only a brand left ("nike EU 42"): the brand filter too.
  if (sizes.length > 0) brand = brandFor(kept, brands);

  // Untouched searches keep their own wording; otherwise what's left after the size.
  const text = brand ? "" : sizes.length > 0 ? kept.filter((w) => !FILLER.has(w)).join(" ") : q.trim();
  return {
    text,
    sizes: [...new Set(sizes)].sort((a, b) => a - b),
    brand,
    suggestedSize,
    suggestionText,
  };
}
