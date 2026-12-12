import { CONDITION_LABELS } from "@/lib/catalog/labels";
import type { Condition, Department } from "@/lib/catalog/types";

/*
 * The product-information photo's file name (the LAST photo of each pair):
 *
 *   BRAND - SHOE NAME - GENDER - CONDITION - PERCENTAGE - EU SIZE.jpg
 *   PUMA - Rebound V6 Low - u - p - 50 - 43.jpg
 *   ASICS - GEL-KAYANO 30 - m - g - 30 - 44-5.jpg
 *
 * Separators are hyphens (or en/em dashes) with a space on at least one side,
 * so hyphens inside a name ("GEL-KAYANO") or a size ("41-5") are kept. The
 * four coded fields are read from the RIGHT; the first part is the brand and
 * everything between is the shoe name (it may itself contain " - ").
 * Nothing is guessed: any field that doesn't parse makes the name invalid.
 */

export const IMAGE_EXTENSIONS = /\.(jpe?g|png|webp)$/i;

const SEPARATOR = /\s+[-–—]\s*|\s*[-–—]\s+/;

export const GENDERS: Record<string, { department: Department; label: string }> = {
  m: { department: "men", label: "Men" },
  f: { department: "women", label: "Women" },
  u: { department: "unisex", label: "Unisex" },
};

export const CONDITION_CODES: Record<string, Condition> = {
  "p+": "premium-plus",
  p: "premium",
  e: "excellent",
  vg: "very-good",
  g: "good",
};

export type ParsedName = {
  brand: string;
  model: string;
  genderCode: string;
  department: Department;
  conditionCode: string;
  condition: Condition;
  /** The pricing percentage, 0-100: the product's score (README, "Score pricing"). */
  percent: number;
  /** EU size, whole or half (41.5). */
  size: number;
};

export type NameResult = { ok: true; value: ParsedName; warnings: string[] } | { ok: false; errors: string[] };

/** The file name without its image extension. */
export function stemOf(fileName: string) {
  return fileName.replace(IMAGE_EXTENSIONS, "");
}

/** True for a name that is meant to carry product information (it has " - " separators). */
export function looksLikeProductName(fileName: string) {
  return SEPARATOR.test(stemOf(fileName).replace(/\s+/g, " "));
}

const tidy = (s: string) => s.replace(/\s+/g, " ").trim();

export function parseSize(text: string): number | null {
  const m = /^(\d{2})(?:\s*[.,-]\s*(5|0))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) + (m[2] === "5" ? 0.5 : 0);
}

export function parsePercent(text: string): number | null {
  const m = /^(\d{1,3})\s*%?$/.exec(text.trim());
  return m ? Number(m[1]) : null;
}

const conditionKey = (text: string) => text.replace(/\s+/g, "").toLowerCase();

export function parseProductName(fileName: string): NameResult {
  const stem = tidy(stemOf(fileName).replace(/ /g, " "));
  const parts = stem.split(SEPARATOR).map(tidy);
  const errors: string[] = [];
  const warnings: string[] = [];

  if (parts.length < 6) {
    return {
      ok: false,
      errors: [`Expected 6 parts "BRAND - SHOE NAME - GENDER - CONDITION - PERCENTAGE - EU SIZE", found ${parts.length}.`],
    };
  }
  if (parts.some((p) => p === "")) return { ok: false, errors: ["A part is empty (two separators in a row?)."] };

  const n = parts.length;
  const [sizeText, percentText, conditionText, genderText] = [parts[n - 1], parts[n - 2], parts[n - 3], parts[n - 4]];
  const brand = parts[0];
  const model = parts.slice(1, n - 4).join(" - ");

  const gender = GENDERS[genderText.toLowerCase()];
  if (!gender) errors.push(`Gender "${genderText}" isn't m, f or u.`);

  const condition = CONDITION_CODES[conditionKey(conditionText)];
  if (!condition) errors.push(`Condition "${conditionText}" isn't p+, p, e, vg or g.`);

  const percent = parsePercent(percentText);
  if (percent === null) {
    errors.push(/^\d+[.,]\d+\s*%?$/.test(percentText)
      ? `Pricing percentage "${percentText}" must be a whole number (scores are whole numbers).`
      : `Pricing percentage "${percentText}" isn't a number.`);
  } else if (percent > 100) errors.push(`Pricing percentage ${percent} is above 100.`);

  if (!condition && percent === null && CONDITION_CODES[conditionKey(percentText)] && parsePercent(conditionText) !== null) {
    errors.push(`The condition and the percentage look swapped ("… - ${conditionText} - ${percentText} - …"); rename the file to "… - ${percentText} - ${conditionText} - …" if so.`);
  }

  const size = parseSize(sizeText);
  if (size === null) errors.push(`EU size "${sizeText}" isn't a whole or half size (e.g. 42, 42-5 or 42.5).`);
  else if (size < 15 || size > 50) errors.push(`EU size ${size} is outside EU 15-50.`);
  else if (size < 35) warnings.push(`EU ${size} is a children's size, but this import is for adult shoes.`);

  if (model.toLowerCase().startsWith(`${brand.toLowerCase()} `)) {
    warnings.push(`The shoe name starts with the brand ("${model}"); the shop shows the brand separately.`);
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    warnings,
    value: {
      brand,
      model,
      genderCode: genderText.toLowerCase(),
      department: gender.department,
      conditionCode: conditionKey(conditionText),
      condition: condition!,
      percent: percent!,
      size: size!,
    },
  };
}

export const describeParsed = (p: ParsedName) =>
  `${p.brand} | ${p.model} | ${GENDERS[p.genderCode].label} | ${CONDITION_LABELS[p.condition]} | ${p.percent}% | EU ${p.size}`;
