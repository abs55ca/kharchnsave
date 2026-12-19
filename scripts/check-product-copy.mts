/**
 * READ-ONLY check of published product copy, for staff:
 *
 *   npm run check:copy                  (reads .env.local)
 *   npm run check:copy -- --env <path>
 *
 * Lists (1) descriptions or condition notes that name a grade other than the
 * pair's own (e.g. the grade says Excellent but the description says
 * "Condition: Very Good"), and (2) pre-loved pairs with no wear notes. It
 * only reads, with the publishable key (what any shopper's browser can see),
 * and never changes a product: decide the grade and fix the copy in the admin.
 * The importer's templated "Condition: X." sentence is already hidden on the
 * shop (lib/catalog/grade-copy.ts), but is listed here so it can be tidied.
 */
import { existsSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { findGradeConflicts, missingWearNotes } from "../lib/catalog/grade-copy";
import { CONDITION_LABELS } from "../lib/catalog/labels";
import type { Condition, ItemStatus } from "../lib/catalog/types";

const args = process.argv.slice(2);
const envAt = args.indexOf("--env");
const envFile = envAt >= 0 ? args[envAt + 1] : ".env.local";
if (!envFile || !existsSync(envFile)) {
  console.error(`No ${envFile ?? "env file"}: copy .env.example to .env.local and fill it in.`);
  process.exit(1);
}
process.loadEnvFile(envFile);
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
if (!url || !key) {
  console.error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY must be set.");
  process.exit(1);
}

type Row = {
  item_code: string;
  slug: string;
  name: string;
  brand: string;
  condition: Condition;
  item_status: ItemStatus;
  description: string;
  condition_notes: string[];
};

const { data, error } = await createClient(url, key, { auth: { persistSession: false } })
  .from("products")
  .select("item_code, slug, name, brand, condition, item_status, description, condition_notes")
  .eq("publication_status", "published")
  .order("item_code");
if (error) {
  console.error(`Couldn't read the catalogue (${error.code || "no code"}).`);
  process.exit(1);
}

const rows = data as Row[];
const conflicts = rows
  .map((r) => ({
    r,
    found: findGradeConflicts({ condition: r.condition, description: r.description, conditionNotes: r.condition_notes }),
  }))
  .filter((x) => x.found.length > 0);
const noNotes = rows.filter((r) => missingWearNotes({ status: r.item_status, conditionNotes: r.condition_notes }));

console.log(`Checked ${rows.length} published products (read-only).\n`);
console.log(`Copy naming a different grade: ${conflicts.length}`);
for (const { r, found } of conflicts) {
  console.log(`  ${r.item_code}  ${r.brand} ${r.name}  (grade: ${CONDITION_LABELS[r.condition]})  /products/${r.slug}`);
  for (const f of found) console.log(`      ${f.field}: "${f.says}"`);
}
console.log(`\nPre-loved pairs without wear notes: ${noNotes.length}`);
for (const r of noNotes) console.log(`  ${r.item_code}  ${r.brand} ${r.name}  /products/${r.slug}`);
console.log("\nNothing was changed. Review the grade against the photos, then edit the copy in the admin.");
