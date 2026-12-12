/*
 * Bulk shoe uploader (scripts/import-shoes/README.md). From the project folder:
 *
 *   npm run import:shoes -- --dir "C:\path\to\photos" --dry-run
 *   npm run import:shoes -- --dir "C:\path\to\photos" --group "Adult Shoes"
 *
 * Options:
 *   --dir <folder>        photos to import (searched recursively; never changed)
 *   --dry-run             check everything and write the preview; nothing is uploaded and nobody signs in
 *   --group <name>        pricing group whose maximum the percentages apply to
 *   --group-max <rupees>  that group's maximum: estimates prices in a dry run; creates the group if it doesn't exist
 *   --no-pricing          import as unpriced drafts (price them later on the Pricing page)
 *   --only 1,3            just those product numbers (from the dry run)
 *   --details <file>      optional JSON: colour, styles, description, conditionNotes per product-information photo
 *   --state-dir <folder>  state, history and reports (default: ..\shoe-imports next to the project)
 *
 * The live run signs in as a verified admin (email, password, 6-digit code;
 * none are stored), shows the plan, and asks before creating anything.
 */
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import sharp from "sharp";
import { preparePhoto } from "@/lib/admin/photos";
import { getEditableProduct } from "@/lib/admin/products";
import { rupeesToPaisa } from "@/lib/admin/product-input";
import type { AdminSessionClient } from "@/lib/auth/admin";
import { PRODUCT_PHOTOS_BUCKET } from "@/lib/catalog/photos";
import { fullName } from "@/lib/catalog/product-utils";
import { formatPrice } from "@/lib/format";
import { DEFAULT_ENDING } from "@/lib/pricing/rules";
import { ask, ImportStopped, projectFromEnv, signInAdmin } from "../import-kids-shoes/session";
import { sha256 } from "./ids";
import { estimatePrice, makePlan, type Details, type PhotoCheck } from "./plan";
import { applyPrices, previewPrices, PricingStopped, resolveGroup, type Group, type PricingBackend } from "./price";
import { counts, csv, manifest, markdownTable, outcomeSection, previewRows, scanSection, type PriceInfo } from "./report";
import { runImport, type Backend, type ImportState } from "./run";
import { exifDateTaken, scanSource } from "./scan";

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const DRY_RUN = args.includes("--dry-run");
const NO_PRICING = args.includes("--no-pricing");
const DIR = option("--dir");
const GROUP = option("--group");
const GROUP_MAX = option("--group-max");
const ONLY = option("--only")?.split(",").map((n) => Number(n.trim())).filter(Number.isInteger);
const DETAILS = option("--details");
const STATE_DIR = resolve(option("--state-dir") ?? join(process.cwd(), "..", "shoe-imports"));
const STAMP = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

async function checkPhoto(path: string): Promise<PhotoCheck> {
  try {
    const bytes = await readFile(path);
    const type = /\.png$/i.test(path) ? "image/png" : /\.webp$/i.test(path) ? "image/webp" : "image/jpeg";
    const prepared = await preparePhoto(new File([bytes], basename(path), { type }));
    if (!prepared.ok) return { ok: false, error: prepared.error };
    return { ok: true, sha256: sha256(bytes), width: prepared.photo.width, height: prepared.photo.height, storedBytes: prepared.photo.data.length };
  } catch (error) {
    return { ok: false, error: `couldn't be read (${error instanceof Error ? error.message : String(error)})` };
  }
}

async function prepareFile(path: string) {
  const bytes = await readFile(path);
  const type = /\.png$/i.test(path) ? "image/png" : /\.webp$/i.test(path) ? "image/webp" : "image/jpeg";
  const prepared = await preparePhoto(new File([bytes], basename(path), { type }));
  if (!prepared.ok) throw new Error(`${basename(path)}: ${prepared.error}`);
  return prepared.photo;
}

const captureTime = async (path: string) => {
  try {
    return exifDateTaken((await sharp(path).metadata()).exif);
  } catch {
    return null;
  }
};

async function writeAtomic(path: string, text: string) {
  await writeFile(`${path}.tmp`, text);
  await rename(`${path}.tmp`, path);
}

async function main() {
  if (!DIR) throw new ImportStopped('Give the photos\' folder: --dir "C:\\path\\to\\photos". Add --dry-run to check it first.');
  const root = resolve(DIR);
  if (!existsSync(root)) throw new ImportStopped(`Folder not found: ${root}`);
  const groupMaxPaisa = GROUP_MAX ? rupeesToPaisa(GROUP_MAX) : null;
  if (GROUP_MAX && (groupMaxPaisa === null || groupMaxPaisa < 10000)) throw new ImportStopped(`--group-max "${GROUP_MAX}" isn't a price in rupees (at least Rs. 100).`);
  const details: Record<string, Details> = DETAILS ? JSON.parse(await readFile(resolve(DETAILS), "utf8")) : {};

  const { url, key, project } = projectFromEnv();
  await mkdir(join(STATE_DIR, "reports"), { recursive: true });
  const statePath = join(STATE_DIR, `state-${project}.json`);
  const state: ImportState = existsSync(statePath) ? JSON.parse(await readFile(statePath, "utf8")) : { project, products: {} };
  if (state.project !== project) throw new ImportStopped(`${statePath} belongs to ${state.project}, not ${project}.`);
  const save = (s: ImportState) => writeAtomic(statePath, JSON.stringify(s, null, 2));
  const known = new Map(Object.entries(state.products));

  console.log(`Photos:       ${root}`);
  console.log(`Supabase:     ${project}${DRY_RUN ? " (not contacted in a dry run)" : ""}`);
  console.log(`State/report: ${STATE_DIR}\n`);
  console.log("Scanning and checking every photo (nothing is uploaded yet)…");
  const scan = await scanSource(root, captureTime);

  // A live run reads the shop first: brand spellings, web addresses, the pricing group.
  let supabase: Awaited<ReturnType<typeof signInAdmin>> | null = null;
  const catalogue: { id: string; slug: string; brand: string }[] = [];
  let group: Group | null = null;
  let ending = DEFAULT_ENDING;
  let spreadBp = 0;
  let pricing: PricingBackend | null = null;
  if (!DRY_RUN) {
    supabase = await signInAdmin(url, key);
    const sb = supabase;
    const rpc = async <T,>(fn: string, params: Record<string, unknown> = {}) => {
      const { data, error } = await sb.rpc(fn, params);
      if (error) throw new ImportStopped(`${fn} failed: ${[error.code, error.hint, error.message].filter(Boolean).join(" ")}`);
      return data as T;
    };
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from("products").select("id, slug, brand").order("created_at").range(from, from + 999);
      if (error) throw new ImportStopped(`Couldn't read the products (${error.code || error.message}).`);
      catalogue.push(...(data as typeof catalogue));
      if (data.length < 1000) break;
    }
    pricing = {
      groups: async () => (await rpc<{ groups: Group[] }>("admin_pricing_overview")).groups,
      createGroup: (requestId, name, max) => rpc("admin_create_pricing_group", { p_request_id: requestId, p_name: name, p_max_price_paisa: max }),
      preview: (items) => rpc("admin_preview_product_pricing", { p_items: items }),
      apply: (requestId, items, token) => rpc("admin_apply_product_pricing", { p_request_id: requestId, p_items: items, p_token: token }),
    };
    if (!NO_PRICING) {
      if (!GROUP) throw new ImportStopped('Give the pricing group: --group "<name>" (or --no-pricing to import unpriced drafts).');
      const overview = await rpc<{ settings: { price_ending_rupees: number; price_spread_bp?: number }; groups: Group[] }>("admin_pricing_overview");
      ending = overview.settings.price_ending_rupees;
      spreadBp = overview.settings.price_spread_bp ?? 0;
      group = overview.groups.find((g) => g.name.trim().toLowerCase() === GROUP.trim().toLowerCase()) ?? null;
      if (group && groupMaxPaisa !== null && group.max_price_paisa !== groupMaxPaisa) {
        throw new ImportStopped(`The pricing group "${group.name}" has a maximum of Rs. ${group.max_price_paisa / 100}, not Rs. ${groupMaxPaisa / 100}. Change it on the Pricing page, or leave out --group-max.`);
      }
      if (!group && groupMaxPaisa === null) {
        throw new ImportStopped(`There is no pricing group "${GROUP}". Existing: ${overview.groups.map((g) => `"${g.name}" (max Rs. ${g.max_price_paisa / 100})`).join(", ") || "none"}. Add --group-max <rupees> to create it.`);
      }
    }
  }

  const plan = await makePlan(scan.groups, scan.issues, {
    checkPhoto,
    existingBrands: catalogue.map((p) => p.brand),
    takenSlugs: [...catalogue.map((p) => p.slug), ...Object.values(state.products).flatMap((e) => (e.slug ? [e.slug] : []))],
    known,
    details,
  });
  const products = ONLY ? plan.products.filter((p) => ONLY.includes(p.number)) : plan.products;

  const maxForEstimate = group?.max_price_paisa ?? groupMaxPaisa;
  const priceInfo: PriceInfo | null = maxForEstimate && !NO_PRICING ? { label: `${GROUP ?? "group"} (max Rs. ${maxForEstimate / 100})`, estimate: (s) => estimatePrice(maxForEstimate, s, ending) } : null;
  const rows = previewRows(products, priceInfo);
  const c = counts(products);

  // The preview, on screen and as files.
  const md = [
    `# Shoe import ${DRY_RUN ? "dry run" : "plan"}: ${STAMP}`,
    "",
    `Source: \`${root}\`  `,
    `Supabase project: ${project}  `,
    priceInfo
      ? `Prices: score × ${priceInfo.label} ÷ 100, ending Rs. …${ending}${spreadBp ? `, then up to ${spreadBp / 100}% lower per product (price spread)` : ""}. Final prices come from the database's preview after the drafts are created.`
      : "Prices: no pricing group maximum given, so no estimate. The percentage is each pair's score (0-100) under a pricing group's maximum.",
    "",
    "## Scan",
    "",
    scanSection(scan),
    `- Ready: ${c.ready} product(s), ${c.readyPhotos} photo(s) · Already imported: ${c.duplicate} · Invalid (skipped): ${c.invalid}`,
    "",
    "## Products",
    "",
    markdownTable(rows),
    "## Image order per product",
    "",
    manifest(products),
  ].join("\n");
  const base = join(STATE_DIR, "reports", `${STAMP}-${DRY_RUN ? "dry-run" : "import"}`);
  await writeFile(`${base}.md`, md);
  await writeFile(`${base}.csv`, csv(rows));

  for (const r of rows) {
    console.log(`  #${r["#"].padEnd(3)} ${r.Status.padEnd(24)} ${r.Folder.padEnd(12)} ${[r.Brand, r["Shoe name"], r.Gender, r.Condition, r["%"], r["EU size"] && `EU ${r["EU size"]}`, r.Price].filter(Boolean).join(" · ")}  (${r.Images} photos)`);
    for (const p of products.find((x) => String(x.number) === r["#"])!.errors) console.log(`        ERROR: ${p}`);
  }
  for (const i of scan.issues) console.log(`  REVIEW ${i.folder || "."}: ${i.reason}`);
  console.log(`\nFolders ${scan.folders} · images ${scan.images} · products ${scan.groups.length} · ready ${c.ready} (${c.readyPhotos} photos) · already imported ${c.duplicate} · invalid ${c.invalid} · photos in no product ${scan.issues.reduce((n, i) => n + i.files.length, 0)}`);
  console.log(`Preview: ${base}.md (and .csv)`);

  const history = (entry: Record<string, unknown>) => appendFile(join(STATE_DIR, "history.jsonl"), JSON.stringify({ at: new Date().toISOString(), project, source: root, ...entry }) + "\n");

  if (DRY_RUN) {
    await history({ mode: "dry-run", report: `${base}.md`, folders: scan.folders, images: scan.images, products: scan.groups.length, ...c });
    console.log("\nDry run: nothing was uploaded or changed.");
    return;
  }

  // ---- Live run ----
  const sb = supabase!;
  try {
    const todo = products.filter((p) => p.status === "ready");
    if (todo.length === 0) {
      console.log("\nNothing to import.");
    } else {
      const answer = await ask(`\nCreate/complete ${todo.length} DRAFT product(s) with ${todo.reduce((n, p) => n + p.photos.length, 0)} photo(s) in ${project}? Type "yes": `);
      if (answer.toLowerCase() !== "yes") {
        console.log("Nothing was changed.");
        return;
      }
      const client = sb as unknown as AdminSessionClient;
      const bucket = sb.storage.from(PRODUCT_PHOTOS_BUCKET);
      const backend: Backend = {
        listProducts: async () => {
          const { data, error } = await sb.from("products").select("id, slug").limit(10000);
          if (error) throw new Error(`couldn't read the products (${error.code || error.message})`);
          return data as { id: string; slug: string }[];
        },
        async get(id) {
          const p = await getEditableProduct(client, id);
          return p ? { version: p.version, slug: p.values.slug, name: p.values.name, photoIds: p.photos.map((x) => x.id) } : null;
        },
        async create(fields, sizes) {
          const { data, error } = await sb.rpc("admin_create_product", { p_fields: fields, p_sizes: sizes });
          return { data: (data as { id: string } | null) ?? null, error };
        },
        prepare: prepareFile,
        async upload(path, data) {
          const { error } = await bucket.upload(path, data, { contentType: "image/webp", upsert: false });
          if (!error || /exists|duplicate/i.test(error.message)) return { ok: true };
          return { ok: false, message: error.message };
        },
        async addImage(a) {
          const { data, error } = await sb.rpc("admin_add_product_image", {
            p_product_id: a.productId, p_expected_version: a.version, p_image_id: a.imageId,
            p_storage_path: a.path, p_width: a.width, p_height: a.height, p_alt: a.alt,
          });
          return { data: typeof data === "number" ? data : null, error };
        },
        async removeUpload(path) {
          const { error } = await bucket.remove([path]);
          if (error) console.warn(`  (couldn't remove the refused upload ${path}: ${error.message}; it stays private and unused)`);
        },
      };
      console.log("");
      const outcomes = await runImport(todo, backend, state, save, (l) => console.log(l));
      const summary = outcomeSection(outcomes, products);
      await appendFile(`${base}.md`, `\n## Import result\n\n${summary}`);
      await history({ mode: "import", report: `${base}.md`, outcomes: outcomes.map((o) => ({ n: o.number, folder: o.folder, result: o.result, photos: o.photosUploaded, productId: o.productId, message: o.message })) });
      console.log(`\n${summary}`);
    }

    // ---- Pricing ----
    if (NO_PRICING || !pricing || !GROUP) return;
    const pairs = products
      .filter((p) => p.key && state.products[p.key]?.done && state.products[p.key].productId && !state.products[p.key].priced && (p.parsed?.percent ?? 0) > 0)
      .map((p) => ({ productId: state.products[p.key!].productId!, score: p.parsed!.percent, product: p }));
    if (pairs.length === 0) {
      console.log("No imported pairs waiting for a price.");
      return;
    }
    const resolved = group ?? (await resolveGroup(pricing, GROUP, groupMaxPaisa, console.log));
    const { rows: priceRows, items, token } = await previewPrices(pricing, pairs, resolved.id);
    console.log(`\nPrices from the database's preview ("${resolved.name}", max Rs. ${resolved.max_price_paisa / 100}):`);
    for (const r of priceRows) {
      const p = pairs.find((x) => x.productId === r.productId)!.product;
      console.log(`  #${String(p.number).padEnd(3)} ${fullName({ brand: p.fields!.brand, name: p.fields!.name }).padEnd(44)} score ${String(r.score).padStart(3)}  →  ${r.action === "skip" ? `SKIPPED: ${r.reason}` : r.pricePaisa === null ? "(no price)" : formatPrice(r.pricePaisa / 100)}`);
    }
    const applying = priceRows.filter((r) => r.action === "apply");
    if (applying.length === 0) return;
    const yes = await ask(`\nApply these prices to ${applying.length} draft(s)? They stay drafts. Type "yes": `);
    if (yes.toLowerCase() !== "yes") {
      console.log("No prices applied. Run the same command again to price them.");
      return;
    }
    const applied = await applyPrices(pricing, items, token);
    for (const r of priceRows) {
      if (r.action === "skip") continue;
      const entry = Object.values(state.products).find((e) => e.productId === r.productId)!;
      entry.priced = { groupId: resolved.id, pricePaisa: r.pricePaisa, at: new Date().toISOString() };
    }
    await save(state);
    await appendFile(`${base}.md`, `\n## Pricing\n\n${priceRows.map((r) => `- ${r.productId}: score ${r.score} → ${r.action === "skip" ? `skipped (${r.reason})` : formatPrice((r.pricePaisa ?? 0) / 100)}`).join("\n")}\n`);
    await history({ mode: "pricing", group: resolved.name, applied });
    console.log(`\nPriced ${applied} draft(s). Review them in Admin → Products, then publish.`);
  } finally {
    await sb.auth.signOut();
  }
}

main().catch((error) => {
  const known = error instanceof ImportStopped || error instanceof PricingStopped;
  console.error(known ? `\nStopped: ${error.message}` : error);
  process.exitCode = 1;
});

