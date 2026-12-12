import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";

/*
 * "Sold outside the website" end to end: the real admin product page and its
 * Server Action against a real PostgreSQL database with every migration
 * applied, through the local stand-in for Supabase's HTTP API
 * (scripts/e2e-checkout-local.mjs). Skipped otherwise.
 *
 * Not tested here: real Supabase (PostgREST, Auth).
 */

const ON = process.env.E2E_LOCAL_STACK === "1";
test.skip(!ON, "Run with: node scripts/e2e-checkout-local.mjs");
test.describe.configure({ mode: "serial" });

const db = ON ? new pg.Pool({ connectionString: process.env.E2E_DB_URL, max: 4 }) : null;
const ADMIN_ID = process.env.E2E_ADMIN_ID ?? "";
const suffix = randomBytes(3).toString("hex").toUpperCase();
const pair = { code: `E2E-SOLD-${suffix}`, id: "", slug: "" };
const held = { code: `E2E-HELD-${suffix}`, id: "", slug: "" };
const kids = { code: `E2E-KIDS-${suffix}`, id: "", slug: "" };
const repriced = { code: `E2E-REPR-${suffix}`, id: "", slug: "" };
const lost = { code: `E2E-LOST-${suffix}`, id: "", slug: "" };
let image = "";

const vis = (l: Locator) => l.filter({ visible: true }).first();
const b64url = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

async function signInAdmin(context: BrowserContext, base: string, ttl = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url({ alg: "HS256", typ: "JWT" });
  const payload = b64url({ sub: ADMIN_ID, email: "e2e-admin@test.invalid", role: "authenticated", aud: "authenticated", aal: "aal2", session_id: randomUUID(), iat: now - 60, exp: now + ttl });
  const token = `${header}.${payload}.${createHmac("sha256", process.env.E2E_AUTH_SECRET!).update(`${header}.${payload}`).digest("base64url")}`;
  const session = { access_token: token, token_type: "bearer", expires_in: ttl, expires_at: now + ttl, refresh_token: "none", user: { id: ADMIN_ID, email: "e2e-admin@test.invalid" } };
  await context.addCookies([{ name: "sb-127-auth-token", value: `base64-${b64url(session)}`, url: `${base}/admin`, httpOnly: true, sameSite: "Lax" }]);
}

/** A published product: a pre-loved pair (EU 42, stock 1) or a new style (EU 41, stock 5). */
async function insertProduct(code: string, preloved: boolean) {
  await db!.query(`
    insert into public.products (item_code, slug, name, brand, department, styles, item_status, condition,
      colour, description, price_paisa, publication_status, listed_at)
    values ($1, lower($1), 'Sold Sneakers ' || $1, 'Testbrand', $2, '{sneakers}', $3, $4, 'Blue', 'Test', 300000, 'draft', current_date)`,
    [code, preloved ? "unisex" : "kids", preloved ? "preloved" : "new", preloved ? "premium-plus" : "new"]);
  await db!.query(`insert into public.product_variants (product_id, item_status, sku, size_eu, stock)
    select id, item_status, $1 || '-' || $2::text, $2::numeric, $3::integer from public.products where item_code = $1`, [code, preloved ? 42 : 41, preloved ? 1 : 5]);
  await db!.query(`insert into public.product_images (product_id, src, alt, width, height)
    select id, $2, 'Test', 800, 800 from public.products where item_code = $1`, [code, image]);
  await db!.query("update public.products set publication_status = 'published' where item_code = $1", [code]);
  return (await db!.query<{ id: string; slug: string }>("select id, slug from public.products where item_code = $1", [code])).rows[0];
}

/** An online order for one pre-loved pair: it holds the pair. */
async function placeOnlineOrder(code: string) {
  const lines = [{ sku: `${code}-42`, quantity: 1, unit_price_paisa: 300000 }];
  const secret = process.env.E2E_GATEWAY_SECRET!;
  const q = (await db!.query("select public.quote_order($1, $2, 'Lahore', null) as r", [secret, JSON.stringify(lines)])).rows[0].r;
  const placed = (await db!.query("select public.place_cod_order($1, $2, $3) as r", [secret, randomBytes(32).toString("base64url"), JSON.stringify({
    lines, delivery_paisa: q.delivery_paisa, total_paisa: q.total_paisa,
    customer: { name: "Held Test", phone: `+92305${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`, city: "Lahore", address: "House 6, Street 6, Test Town" },
  })])).rows[0].r;
  if (placed.result !== "placed") throw new Error(JSON.stringify(placed));
}

/** Loses the answer to the next form submission on these pages, after the server applied it. */
async function loseNextAnswer(page: Page, pattern: string) {
  await page.route(pattern, async (route) => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) {
      await route.fetch();
      await route.abort("connectionreset");
    } else {
      await route.continue();
    }
  });
}

const stockOf = async (sku: string) =>
  (await db!.query<{ stock: number; reserved: number }>("select stock, reserved from public.product_variants where sku = $1", [sku])).rows[0];

/** The in-store orders containing a SKU, with the ledger rows they wrote. */
async function salesOf(sku: string) {
  const { rows } = await db!.query<{ order_number: string; channel: string; status: string; payment_status: string; total_paisa: string; quantity: number; ledger: number }>(`
    select o.order_number, o.channel, o.status, o.payment_status, o.total_paisa::text, oi.quantity,
      (select count(*)::int from public.stock_movements m where m.order_id = o.id and m.reason = 'in_store_sale') as ledger
    from public.orders o join public.order_items oi on oi.order_id = o.id
    where oi.sku = $1 order by o.created_at`, [sku]);
  return rows;
}

async function openPanel(context: BrowserContext, id: string) {
  const page = await context.newPage();
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.accept();
  });
  await page.goto(`/admin/products/${id}`);
  const panel = vis(page.getByRole("region", { name: "Sold outside the website" }));
  await expect(panel).toBeVisible();
  return { page, panel, dialogs };
}

test.beforeAll(async () => {
  if (!db) return;
  image = (await db.query<{ src: string }>("select src from public.product_images where src is not null limit 1")).rows[0].src;
  Object.assign(pair, await insertProduct(pair.code, true));
  Object.assign(held, await insertProduct(held.code, true));
  Object.assign(kids, await insertProduct(kids.code, false));
  Object.assign(repriced, await insertProduct(repriced.code, true));
  Object.assign(lost, await insertProduct(lost.code, true));
  await placeOnlineOrder(held.code);
});
test.afterAll(async () => {
  await db?.end();
});

test("a pre-loved pair is marked as sold: a paid in-store order, out of stock, and sold out in the shop", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } }); // a phone
  await signInAdmin(context, baseURL!);
  const { page, panel, dialogs } = await openPanel(context, pair.id);

  await vis(panel.getByRole("button", { name: "Mark as sold (Rs. 3,000)" })).click();
  await expect(vis(panel.getByText(/^Marked as sold: order KO-\d+\./))).toBeVisible();
  expect(dialogs.at(-1)).toContain(`Mark ${pair.code} (EU 42) as sold for Rs. 3,000?`);

  const sales = await salesOf(`${pair.code}-42`);
  expect(sales).toHaveLength(1);
  expect(sales[0]).toMatchObject({ channel: "in_store", status: "completed", payment_status: "collected", total_paisa: "300000", quantity: 1, ledger: 1 });
  expect(await stockOf(`${pair.code}-42`)).toEqual({ stock: 0, reserved: 0 });

  // The page reloads its data: the pair is shown as sold, and the order opens.
  await expect(vis(panel.getByText("Sold: this pair is out of stock."))).toBeVisible();
  await vis(panel.getByRole("link", { name: "Open the order" })).click();
  await page.waitForURL(/\/admin\/orders\/[0-9a-f-]{36}$/);
  await expect(vis(page.getByText(/In-store sale/))).toBeVisible();

  // The shop shows it as sold out (the catalogue cache may serve one more stale load).
  let soldOut = false;
  for (let load = 1; load <= 5 && !soldOut; load++) {
    await page.goto(`/products/${pair.slug}`);
    soldOut = (await page.getByText(/sold out/i).count()) > 0;
    if (!soldOut) await page.waitForTimeout(1000);
  }
  expect(soldOut).toBe(true);
  await context.close();
});

test("a pair held for an online order can't be marked as sold", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  await signInAdmin(context, baseURL!);
  const { panel } = await openPanel(context, held.id);
  await expect(vis(panel.getByText(/held for an online order/))).toBeVisible();
  await expect(panel.getByRole("button", { name: /Mark as sold/ })).toHaveCount(0);
  await context.close();
});

test("a new style with several pairs: a size and a quantity are sold", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  await signInAdmin(context, baseURL!);
  const { panel, dialogs } = await openPanel(context, kids.id);
  await expect(vis(panel.getByLabel("Size"))).toHaveValue(`${kids.code}-41`);
  await vis(panel.getByLabel("Pairs sold")).fill("2");
  await vis(panel.getByRole("button", { name: "Record sale (Rs. 6,000)" })).click();
  await expect(vis(panel.getByText(/^Marked as sold: order KO-\d+\./))).toBeVisible();
  expect(dialogs.at(-1)).toContain(`Record 2 × EU 41 of ${kids.code} as sold, Rs. 6,000 in total?`);
  expect(await stockOf(`${kids.code}-41`)).toEqual({ stock: 3, reserved: 0 });
  const sales = await salesOf(`${kids.code}-41`);
  expect(sales).toHaveLength(1);
  expect(sales[0]).toMatchObject({ total_paisa: "600000", quantity: 2, ledger: 1 });
  // The page reloads its data: the size now has 3 left.
  await expect(vis(panel.getByLabel("Size"))).toContainText("EU 41 (3 in stock)");
  await context.close();
});

test("a price that changed since the page loaded is shown and confirmed before anything is recorded", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  await signInAdmin(context, baseURL!);
  const { panel } = await openPanel(context, repriced.id);
  await db!.query("update public.products set price_paisa = 350000 where item_code = $1", [repriced.code]);

  await vis(panel.getByRole("button", { name: "Mark as sold (Rs. 3,000)" })).click();
  await expect(vis(panel.getByText(/Its price changed to Rs\. 3,500 since this page loaded\. Nothing was recorded/))).toBeVisible();
  expect(await salesOf(`${repriced.code}-42`)).toHaveLength(0);
  expect(await stockOf(`${repriced.code}-42`)).toEqual({ stock: 1, reserved: 0 });

  await vis(panel.getByRole("button", { name: "Mark as sold (Rs. 3,500)" })).click();
  await expect(vis(panel.getByText(/^Marked as sold: order KO-\d+\./))).toBeVisible();
  const sales = await salesOf(`${repriced.code}-42`);
  expect(sales).toHaveLength(1);
  expect(sales[0].total_paisa).toBe("350000");
  await context.close();
});

test("a lost answer is retried with the same request and recorded once", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  await signInAdmin(context, baseURL!);
  const { page, panel } = await openPanel(context, lost.id);

  await loseNextAnswer(page, `**/admin/products/${lost.id}`);
  await vis(panel.getByRole("button", { name: "Mark as sold (Rs. 3,000)" })).click();
  await expect(vis(panel.getByText(/No answer, so we can’t tell whether this was saved/))).toBeVisible();
  expect(await salesOf(`${lost.code}-42`)).toHaveLength(1);
  await page.unrouteAll({ behavior: "ignoreErrors" });

  await vis(panel.getByRole("button", { name: "Retry unconfirmed save" })).click();
  await expect(vis(panel.getByText(/^Already recorded earlier: order KO-\d+\./))).toBeVisible();
  expect(await salesOf(`${lost.code}-42`)).toHaveLength(1);
  expect(await stockOf(`${lost.code}-42`)).toEqual({ stock: 0, reserved: 0 });
  await context.close();
});
