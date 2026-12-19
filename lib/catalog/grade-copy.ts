import { CONDITION_LABELS, CONDITIONS } from "./labels";
import type { Condition, Product } from "./types";

/*
 * One grade per pair: products.condition. Everything the shop shows (cards,
 * badge, product page, cart, metadata) reads that column.
 *
 * Imported descriptions used to repeat the grade in a templated sentence
 * ("Condition: Very Good.", scripts/import-shoes/plan.ts). When the grade was
 * later changed in the admin, the sentence went stale. The shop leaves that
 * one templated sentence out (the grade is already shown, from the column);
 * the stored description isn't changed. Anything else in a description or a
 * note that names a different grade is real copy: it's shown as written and
 * flagged for staff (findGradeConflicts, scripts/check-product-copy.mts).
 */

const LABELS = CONDITIONS.map((c) => c.label.replace("+", "\\+")).join("|");

/** The importer's sentence: "Condition: Very Good." (exactly, nothing else). */
const TEMPLATED = new RegExp(`\\s*\\bCondition:\\s*(?:${LABELS})\\.(?=\\s|$)`, "gi");

/** Grade words written as a grade: "Condition: Excellent", "excellent condition", "Grade: Good". */
const MENTION = new RegExp(
  `(?:\\b(?:condition|grade)\\s*[:-]?\\s*(${LABELS}|premium plus)(?![\\w+]))|(?:\\b(${LABELS}|premium plus)\\s+(?:condition|grade)\\b)`,
  "gi",
);

/** The description without the importer's templated grade sentence. */
export function shopDescription(description: string) {
  return description.replace(TEMPLATED, "").replace(/\s{2,}/g, " ").trim();
}

function toCondition(label: string): Condition | null {
  const l = label.toLowerCase().replace(/\s+/g, " ");
  if (l === "premium plus" || l === "premium+") return "premium-plus";
  return CONDITIONS.find((c) => c.label.toLowerCase() === l)?.value ?? null;
}

export type GradeConflict = { field: "description" | "condition notes"; says: string; grade: string };

/** Copy naming a grade other than the pair's own, for staff to review (never rewritten automatically). */
export function findGradeConflicts(product: Pick<Product, "condition" | "description" | "conditionNotes">): GradeConflict[] {
  const conflicts: GradeConflict[] = [];
  const check = (field: GradeConflict["field"], text: string) => {
    for (const match of text.matchAll(MENTION)) {
      const said = toCondition(match[1] ?? match[2] ?? "");
      if (said && said !== product.condition) {
        conflicts.push({ field, says: match[0].trim(), grade: CONDITION_LABELS[product.condition] });
      }
    }
  };
  check("description", product.description);
  for (const note of product.conditionNotes) check("condition notes", note);
  return conflicts;
}

/** A pre-loved pair without notes on its own wear (staff should add them). */
export function missingWearNotes(product: Pick<Product, "status" | "conditionNotes">) {
  return product.status === "preloved" && product.conditionNotes.every((n) => n.trim() === "");
}
