import { randomBytes } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { photoId, sha256 } from "../scripts/import-shoes/ids";
import { makePlan, type PhotoCheck } from "../scripts/import-shoes/plan";
import { applyPrices, previewPrices, resolveGroup, type PricingBackend } from "../scripts/import-shoes/price";
import { runImport, type Backend, type ImportState } from "../scripts/import-shoes/run";
import type { Group } from "../scripts/import-shoes/scan";
import { asRole, createDatabase, type Claims, type TestDatabase } from "./lib/db";

/*
 * The bulk shoe import (scripts/import-shoes) and the new values it uses
 * (supabase/migrations/20261212120000_premium_conditions_and_unisex.sql) on
 * real PostgreSQL with every migration applied, through the same admin
 * functions, as a verified admin. Storage isn't PostgreSQL, so uploads are a
 * stand-in; everything the database does is real.
 */

const ADMIN = "a3100000-0000-4000-8000-0000000000a1";
const claims = (sub: string, aal: "aal1" | "aal2" = "aal1"): Claims => ({ sub, role: "authenticated", aal });
const ADMIN2 = claims(ADMIN, "aal2");
let db: TestDatabase;

type DbError = { code?: string; message?: string; hint?: string };
async function once<T>(who: Claims, sql: string, params: unknown[] = []): Promise<{ data: T | null; error: DbError | null }> {
  const c = await db.pool.connect();
  try {
    const r = await asRole<{ r: T }>(c as pg.PoolClient, who ? "authenticated" : "anon", who, sql, params);
    return { data: r.rows[0]?.r ?? null, error: null };
  } catch (e) {
    const err = e as DbError;
    return { data: null, error: { code: err.code, hint: err.hint, message: err.message } };
  } finally {
    c.release();
  }
}
async function admin<T>(sql: string, params: unknown[] = []): Promise<T> {
  const r = await once<T>(ADMIN2, sql, params);
  if (r.error) throw new Error(`${sql}: ${JSON.stringify(r.error)}`);
  return r.data as T;
}
const j = (v: unknown) => JSON.stringify(v);

const backend: Backend = {
  listProducts: async () => (await db.query<{ id: string; slug: string }>("select id, slug from public.products")).rows,
  async get(id) {
    const { rows } = await db.query("select version, slug, name from public.products where id = $1", [id]);
    if (!rows[0]) return null;
    const photos = await db.query<{ id: string }>("select id from public.product_images where product_id = $1 order by sort_order", [id]);
    return { version: rows[0].version, slug: rows[0].slug, name: rows[0].name, photoIds: photos.rows.map((p) => p.id) };
  },
  create: (fields, sizes) => once<{ id: string }>(ADMIN2, "select public.admin_create_product($1, $2) as r", [j(fields), j(sizes)]),
  prepare: async () => ({ data: Buffer.from("webp"), width: 1500, height: 2000 }),
  upload: async () => ({ ok: true }),
  addImage: (a) => once<number>(ADMIN2, "select public.admin_add_product_image($1, $2, $3, $4, $5, $6, $7) as r", [a.productId, a.version, a.imageId, a.path, a.width, a.height, a.alt]),
  removeUpload: async () => {},
  sleep: async () => {},
};

const pricing: PricingBackend = {
  groups: async () => (await admin<{ groups: { id: string; name: string; max_price_paisa: number }[] }>("select public.admin_pricing_overview() as r")).groups,
  createGroup: (requestId, name, max) => admin("select public.admin_create_pricing_group($1, $2, $3) as r", [requestId, name, max]),
  preview: (items) => admin("select public.admin_preview_product_pricing($1) as r", [j(items)]),
  apply: (requestId, items, token) => admin("select public.admin_apply_product_pricing($1, $2, $3) as r", [requestId, j(items), token]),
};

const check = async (path: string): Promise<PhotoCheck> => ({ ok: true, sha256: sha256(path), width: 1500, height: 2000, storedBytes: 1 });
const G = (folder: string, meta: string): Group => ({ folder, dir: `/src/${folder}`, photos: ["20261206_115826.jpg", "20261206_115913.jpg", "20261206_120412.jpg", meta], metadata: meta });
const BATCH = [
  G("Folder 1", "PUMA - Rebound V6 Low - u - p - 50 - 43.jpg"),
  G("Folder 11", "ASICS - GEL COURT HUNTER 2 - m - p+ - 90 - 41-5.jpg"),
  G("Folder 9", "Tommy Hilfiger - TS Pro 2 - f - p+ - 85 - 37-5.jpg"),
  G("Folder 5", "ASICS - GT 2000 11 TR - m - g - 30 - 45.jpg"),
];
const plan = async (state: ImportState) =>
  (await makePlan(BATCH, [], { checkPhoto: check, known: new Map(Object.entries(state.products)), takenSlugs: (await backend.listProducts()).map((p) => p.slug), existingBrands: (await db.query<{ brand: string }>("select brand from public.products")).rows.map((r) => r.brand) })).products;

async function existingProduct() {
  const code = `OLD-${randomBytes(2).toString("hex").toUpperCase()}`;
  await db.exec(`
    insert into public.products (item_code, slug, name, brand, department, styles, item_status, condition, colour, description, price_paisa, publication_status, listed_at)
    values ('${code}', lower('${code}'), 'Old Runner', 'Asics', 'men', '{running}', 'preloved', 'excellent', 'Blue', 'Old', 450000, 'draft', current_date);
    insert into public.product_variants (product_id, item_status, sku, size_eu, stock) select id, item_status, '${code}-42', 42, 1 from public.products where item_code = '${code}';
    insert into public.product_images (product_id, src, alt, width, height) select id, '/images/test.jpg', 'Old', 800, 800 from public.products where item_code = '${code}';
    update public.products set publication_status = 'published' where item_code = '${code}';`);
  return code;
}
const snapshotOf = async (code: string) =>
  (await db.query(`select p.*, (select json_agg(v order by v.id) from public.product_variants v where v.product_id = p.id) as variants,
    (select json_agg(i order by i.sort_order) from public.product_images i where i.product_id = p.id) as images
    from public.products p where item_code = $1`, [code])).rows[0];

beforeAll(async () => {
  db = await createDatabase("shoe_import");
  await db.exec(`
    insert into auth.users (id, email) values ('${ADMIN}', 'si-admin@test.invalid');
    insert into public.admin_members (user_id) values ('${ADMIN}');`);
});
afterAll(async () => {
  await db?.close();
});

describe("new condition and department values", () => {
  it("accepts premium-plus, premium and unisex; refuses premium+ and other spellings", async () => {
    const insert = (condition: string, department: string) =>
      db.query(`insert into public.products (item_code, slug, name, brand, department, item_status, condition, colour, price_paisa)
        values ($1, lower($1), 'Test', 'Test', $2, 'preloved', $3, 'Black', 100000) returning id`, [`V-${randomBytes(3).toString("hex").toUpperCase()}`, department, condition]);
    for (const [condition, department] of [["premium-plus", "unisex"], ["premium", "men"], ["excellent", "women"], ["very-good", "unisex"], ["good", "men"]]) {
      await expect(insert(condition, department)).resolves.toBeTruthy();
    }
    for (const [condition, department] of [["premium+", "men"], ["Premium", "men"], ["premium plus", "men"], ["good", "Unisex"], ["good", "both"]]) {
      await expect(insert(condition, department)).rejects.toMatchObject({ code: "23514" });
    }
    // Brand-new stock is still only ever "new"; the new grades are pre-loved.
    await expect(db.query(`insert into public.products (item_code, slug, name, brand, department, item_status, condition, colour, price_paisa)
      values ('V-NEWPP', 'v-newpp', 'Test', 'Test', 'men', 'new', 'premium-plus', 'Black', 100000)`)).rejects.toMatchObject({ code: "23514" });
  });
});

describe("the bulk import, end to end", () => {
  const state: ImportState = { project: "db-tests", products: {} };

  it("creates one draft per pair with the parsed values, half sizes, SKUs and photos in source order", async () => {
    const old = await existingProduct();
    const before = await snapshotOf(old);
    const products = await plan(state);
    expect(products.map((p) => p.status)).toEqual(["ready", "ready", "ready", "ready"]);
    // The shop already spells the brand "Asics": the import reuses it.
    expect(products.map((p) => p.fields!.brand)).toEqual(["PUMA", "Asics", "Tommy Hilfiger", "Asics"]);

    const outcomes = await runImport(products, backend, state, async () => {}, () => {});
    expect(outcomes.map((o) => o.result)).toEqual(["created", "created", "created", "created"]);

    const { rows } = await db.query(`select p.id, p.name, p.brand, p.department, p.condition, p.item_status, p.publication_status, p.item_code, p.price_paisa,
        v.size_eu::text as size, v.sku, v.stock
      from public.products p join public.product_variants v on v.product_id = p.id where p.id = any($1) order by p.created_at`,
      [outcomes.map((o) => o.productId)]);
    expect(rows.map((r) => [r.name, r.department, r.condition, r.size, r.stock, r.publication_status, r.item_status])).toEqual([
      ["Rebound V6 Low", "unisex", "premium", "43.0", 1, "draft", "preloved"],
      ["GEL COURT HUNTER 2", "men", "premium-plus", "41.5", 1, "draft", "preloved"],
      ["TS Pro 2", "women", "premium-plus", "37.5", 1, "draft", "preloved"],
      ["GT 2000 11 TR", "men", "good", "45.0", 1, "draft", "preloved"],
    ]);
    for (const r of rows) {
      expect(r.item_code).toMatch(/^ITEM-\d+$/);
      expect(r.sku.startsWith(r.item_code)).toBe(true);
    }

    for (const [i, p] of products.entries()) {
      const id = outcomes[i].productId!;
      const images = await db.query("select id, sort_order, alt from public.product_images where product_id = $1 order by sort_order", [id]);
      expect(images.rows.map((x) => x.id)).toEqual(p.photos.map((ph) => photoId(id, ph.sha256!)));
      expect(images.rows.map((x) => x.sort_order)).toEqual([0, 1, 2, 3]);
      expect(images.rows[0].alt).toMatch(/photo 1 of 4$/);
    }
    // The shop's existing product is untouched.
    expect(await snapshotOf(old)).toEqual(before);
  });

  it("running again creates nothing, even without the state file", async () => {
    const count = async () => (await db.query<{ n: number }>("select (select count(*) from public.products)::int + (select count(*) from public.product_images)::int as n")).rows[0].n;
    const before = await count();
    const again = await plan(state);
    expect(again.map((p) => p.status)).toEqual(["duplicate", "duplicate", "duplicate", "duplicate"]);
    const lost: ImportState = { project: "db-tests", products: {} };
    const outcomes = await runImport(await plan(lost), backend, lost, async () => {}, () => {});
    expect(outcomes.map((o) => o.result)).toEqual(["duplicate", "duplicate", "duplicate", "duplicate"]);
    expect(await count()).toBe(before);
  });

  it("prices each pair with the shop's score rule: floor(group maximum × percentage / 100), ending …95", async () => {
    const group = await resolveGroup(pricing, "Adult Test Shoes", 1_000_000, () => {}); // Rs. 10,000
    const pairs = Object.values(state.products).map((e) => ({ productId: e.productId!, score: e.score! }));
    const { rows, items, token } = await previewPrices(pricing, pairs, group.id);
    expect(rows.map((r) => [r.score, r.action, r.pricePaisa])).toEqual([
      [50, "apply", 499_500], // Rs. 5,000 → Rs. 4,995
      [90, "apply", 899_500],
      [85, "apply", 849_500],
      [30, "apply", 299_500],
    ]);
    expect(await applyPrices(pricing, items, token)).toBe(4);
    const { rows: prices } = await db.query("select price_paisa, publication_status from public.products where id = any($1) order by created_at", [pairs.map((p) => p.productId)]);
    expect(prices).toEqual([499_500, 899_500, 849_500, 299_500].map((price_paisa) => ({ price_paisa, publication_status: "draft" })));
  });

  it("a published unisex pair is readable by shoppers like any other", async () => {
    const id = Object.values(state.products)[0].productId!;
    await db.exec(`update public.products set publication_status = 'published', listed_at = current_date, description = 'Test', styles = '{sneakers}' where id = '${id}'`);
    const r = await once<{ department: string; condition: string }>(null, "select to_jsonb(p) as r from (select department, condition from public.products where id = $1) p", [id]);
    expect(r.data).toEqual({ department: "unisex", condition: "premium" });
  });

  it("an unknown pricing group is refused with the existing names, before anything changes", async () => {
    await expect(resolveGroup(pricing, "No Such Group", null, () => {})).rejects.toThrow(/no pricing group "No Such Group".*Adult Test Shoes/);
  });
});
