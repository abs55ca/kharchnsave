import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";

/*
 * Printing labels for several products at once (/admin/labels), on the local
 * stack (scripts/e2e-checkout-local.mjs; skipped otherwise): filter by
 * category, tick every one shown or a range with Shift, keep the selection
 * while changing filters, and download one .zpl with the right labels.
 */

const ON = process.env.E2E_LOCAL_STACK === "1";
test.skip(!ON, "Run with: node scripts/e2e-checkout-local.mjs");

const db = ON ? new pg.Pool({ connectionString: process.env.E2E_DB_URL, max: 4 }) : null;
const ADMIN_ID = process.env.E2E_ADMIN_ID ?? "";
const tag = `E2E-LB-${randomBytes(3).toString("hex").toUpperCase()}`;
const vis = (l: Locator) => l.filter({ visible: true });
const b64url = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

async function signInAdmin(context: BrowserContext, base: string, ttl = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url({ alg: "HS256", typ: "JWT" });
  const payload = b64url({ sub: ADMIN_ID, email: "e2e-admin@test.invalid", role: "authenticated", aud: "authenticated", aal: "aal2", session_id: randomUUID(), iat: now - 60, exp: now + ttl });
  const token = `${header}.${payload}.${createHmac("sha256", process.env.E2E_AUTH_SECRET!).update(`${header}.${payload}`).digest("base64url")}`;
  const session = { access_token: token, token_type: "bearer", expires_in: ttl, expires_at: now + ttl, refresh_token: "none", user: { id: ADMIN_ID, email: "e2e-admin@test.invalid" } };
  await context.addCookies([{ name: "sb-127-auth-token", value: `base64-${b64url(session)}`, url: `${base}/admin`, httpOnly: true, sameSite: "Lax" }]);
}

const code = (name: string) => `${tag}-${name}`;
const ids: Record<string, string> = {};

/** Inserted in this order, so the page (newest first) lists them in reverse. */
const SEED: { name: string; department: string; itemStatus: "new" | "preloved"; labelName?: string; sizes: [number, number][] }[] = [
  { name: "M1", department: "men", itemStatus: "preloved", sizes: [[42, 1]] },
  { name: "M2", department: "men", itemStatus: "preloved", sizes: [[43, 1]] },
  { name: "MSOLD", department: "men", itemStatus: "preloved", sizes: [[44, 0]] },
  { name: "MLONG", department: "men", itemStatus: "preloved", labelName: "WWWWWWWWWWWWWWWWWWWW", sizes: [[41, 1]] },
  { name: "M3", department: "men", itemStatus: "preloved", sizes: [[45, 1]] },
  { name: "W1", department: "women", itemStatus: "preloved", sizes: [[38, 1]] },
  { name: "K1", department: "kids", itemStatus: "new", sizes: [[28, 2], [29, 0], [30, 1]] },
];

test.beforeAll(async () => {
  if (!db) return;
  for (const shoe of SEED) {
    const item = code(shoe.name);
    const condition = shoe.itemStatus === "new" ? "new" : "excellent";
    const { rows } = await db.query<{ id: string }>(
      `insert into public.products (item_code, slug, name, brand, department, styles, item_status, condition, colour, description, price_paisa, publication_status, label_name)
       values ($1, lower($1), 'Label Test ' || $2, 'Unbranded', $3, '{sneakers}', $4, $5, 'Blue', 'Test', 199500, 'draft', $6) returning id`,
      [item, shoe.name, shoe.department, shoe.itemStatus, condition, shoe.labelName ?? null],
    );
    ids[shoe.name] = rows[0].id;
    for (const [size, stock] of shoe.sizes) {
      await db.query(
        "insert into public.product_variants (product_id, item_status, sku, size_eu, stock) values ($1, $2, $3, $4, $5)",
        [rows[0].id, shoe.itemStatus, `${item}-${size}`, size, stock],
      );
    }
  }
});
test.afterAll(async () => {
  await db?.end();
});

const row = (page: Page, name: string) => vis(page.getByRole("checkbox", { name: `Select ${code(name)} Label Test ${name}` }));
const summary = (page: Page, text: string) => expect(vis(page.getByText(text, { exact: false })).first()).toBeVisible();

async function downloadZpl(page: Page) {
  const [download] = await Promise.all([page.waitForEvent("download"), vis(page.getByRole("button", { name: "Download .zpl" })).first().click()]);
  return { filename: download.suggestedFilename(), zpl: readFileSync((await download.path())!, "utf8") };
}
const comments = (zpl: string) => [...zpl.matchAll(/\^FX (.*)/g)].map((m) => m[1]);
const quantities = (zpl: string) => [...zpl.matchAll(/\^PQ(\d+),/g)].map((m) => Number(m[1]));

test("select a whole category, add shoes from another search, and download one file", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } });
  await signInAdmin(context, baseURL!);
  const page = await context.newPage();
  await page.goto(`/admin/labels?q=${encodeURIComponent(tag)}&category=men`);
  await summary(page, "5 products, newest first.");

  // A name too long for the label is shortened to fit, and still printed.
  await expect(row(page, "MLONG")).toBeEnabled();
  await summary(page, "Name too long, shortened to “WWWWWWWWWWW”.");

  // Every one shown: 5 products, 4 labels (the sold pair has none).
  await vis(page.getByLabel("Select all 5 shown")).first().check();
  await summary(page, "5 products · 4 labels");

  // Another category through the filter form: the selection stays.
  await page.getByLabel("Category").selectOption("kids");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(page).toHaveURL(/category=kids/);
  await summary(page, "1 product, newest first.");
  await summary(page, "5 products · 4 labels (5 from other searches)");
  await row(page, "K1").check();
  await summary(page, "6 products · 7 labels (5 from other searches)");

  // One file: the men's pairs newest first, then the kids' style, sizes in order; nothing for sold sizes.
  const first = await downloadZpl(page);
  expect(first.filename).toBe("labels-5-products-x7.zpl");
  expect(comments(first.zpl)).toEqual([`${code("M3")} EU 45`, `${code("MLONG")} EU 41`, `${code("M2")} EU 43`, `${code("M1")} EU 42`, `${code("K1")} EU 28`, `${code("K1")} EU 30`]);
  expect(quantities(first.zpl)).toEqual([1, 1, 1, 1, 2, 1]);
  expect(first.zpl).toContain("^FDWWWWWWWWWWW^FS");
  await summary(page, "7 labels for 5 products. 1 product had nothing on the shelf, so no label.");

  // Sold-out pairs and sizes too: one label each.
  await vis(page.getByLabel("Include sold-out pairs")).first().check();
  await summary(page, "6 products · 9 labels");
  const second = await downloadZpl(page);
  expect(second.filename).toBe("labels-6-products-x9.zpl");
  expect(comments(second.zpl)).toContain(`${code("MSOLD")} EU 44`);
  expect(comments(second.zpl)).toContain(`${code("K1")} EU 29`);

  // Clear: nothing selected, and "Clear filters" resets the form's fields.
  await vis(page.getByRole("button", { name: "Clear selection" })).first().click();
  await summary(page, "0 products · 0 labels");
  await page.getByRole("link", { name: "Clear filters" }).click();
  await expect(page).toHaveURL(/\/admin\/labels$/);
  await expect(page.getByLabel("Category")).toHaveValue("");

  // A range with Shift (a fresh page: sold-out pairs off again). Newest first: M3, MLONG, MSOLD, M2, M1;
  // the sold pair is ticked but has no label.
  await page.goto(`/admin/labels?q=${encodeURIComponent(tag)}&category=men`);
  await row(page, "M3").click();
  await row(page, "M2").click({ modifiers: ["Shift"] });
  await expect(row(page, "MSOLD")).toBeChecked();
  await expect(row(page, "MLONG")).toBeChecked();
  await expect(row(page, "M1")).not.toBeChecked();
  await summary(page, "4 products · 3 labels");
  await context.close();
});

test("the download route reads everything again and refuses what it can't print", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  await signInAdmin(context, baseURL!);
  const post = (data: unknown, headers: Record<string, string> = {}) =>
    context.request.post("/admin/labels/download", { data: JSON.stringify(data), headers: { "Content-Type": "application/json", ...headers } });

  // A name that doesn't fit is printed shortened (11 W fill the name box).
  const long = await post({ ids: [ids.M1, ids.MLONG], includeSoldOut: false });
  expect(long.status()).toBe(200);
  expect(await long.text()).toContain("^FDWWWWWWWWWWW^FS");

  // Only sold pairs: nothing to print, unless sold-out pairs are wanted.
  expect((await post({ ids: [ids.MSOLD], includeSoldOut: false })).status()).toBe(409);
  expect((await post({ ids: [ids.MSOLD], includeSoldOut: true })).status()).toBe(200);

  // A product deleted since: refused. Bad requests: refused. Other sites: refused.
  expect((await post({ ids: [ids.M1, randomUUID()], includeSoldOut: false })).status()).toBe(409);
  expect((await post({ ids: ["not-an-id"], includeSoldOut: false })).status()).toBe(400);
  expect((await post({ ids: [ids.M1], includeSoldOut: false }, { "Sec-Fetch-Site": "cross-site" })).status()).toBe(403);
  const form = await context.request.post("/admin/labels/download", { form: { ids: ids.M1 } });
  expect(form.status()).toBe(415);

  // Signed out: no labels.
  const anonymous = await browser.newContext({ baseURL });
  const signedOut = await anonymous.request.post("/admin/labels/download", {
    data: JSON.stringify({ ids: [ids.M1], includeSoldOut: false }),
    headers: { "Content-Type": "application/json" },
    maxRedirects: 0,
  });
  expect([401, 302, 303, 307]).toContain(signedOut.status());
  await anonymous.close();
  await context.close();
});
