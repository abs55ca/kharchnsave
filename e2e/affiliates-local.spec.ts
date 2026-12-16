import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";

/*
 * Affiliate links end to end: the admin page creates a link, the affiliate's
 * page shows the in-stock shoes with both prices, "Send on WhatsApp" shares
 * the photos as JPEGs with the text (or saves them where sharing isn't
 * possible), and turning a link off or replacing it stops the old address.
 * Real PostgreSQL with every migration, through the local stand-in for
 * Supabase's HTTP API (scripts/e2e-checkout-local.mjs). Skipped otherwise.
 */

const ON = process.env.E2E_LOCAL_STACK === "1";
test.skip(!ON, "Run with: node scripts/e2e-checkout-local.mjs");
test.describe.configure({ mode: "serial" });

const db = ON ? new pg.Pool({ connectionString: process.env.E2E_DB_URL, max: 4 }) : null;
const ADMIN_ID = process.env.E2E_ADMIN_ID ?? "";
const suffix = randomBytes(3).toString("hex").toUpperCase();
const inStock = { code: `E2E-AFF-${suffix}`, name: `Affiliate Runner ${suffix}` };
const sold = { code: `E2E-AFFSOLD-${suffix}`, name: `Affiliate Sold ${suffix}` };
const affiliate = `E2E Affiliate ${suffix}`;
let linkPath = "";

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

/** A published pre-loved pair, EU 42.5, Rs. 4,339, with two photos. */
async function insertPair(code: string, name: string, stock: number, image: string) {
  await db!.query(`
    insert into public.products (item_code, slug, name, brand, department, styles, item_status, condition,
      colour, description, price_paisa, publication_status, listed_at)
    values ($1, lower($1), $2, 'ASICS', 'men', '{sneakers}', 'preloved', 'very-good', 'Grey', 'Test', 433900, 'draft', current_date)`, [code, name]);
  await db!.query(`insert into public.product_variants (product_id, item_status, sku, size_eu, stock)
    select id, item_status, $1 || '-42-5', 42.5, $2::integer from public.products where item_code = $1`, [code, stock]);
  for (let i = 0; i < 2; i++) {
    await db!.query(`insert into public.product_images (product_id, src, alt, width, height, sort_order)
      select id, $2, 'Test ' || $3::text, 800, 800, $3::integer from public.products where item_code = $1`, [code, image, i]);
  }
  await db!.query("update public.products set publication_status = 'published' where item_code = $1", [code]);
}

test.beforeAll(async () => {
  if (!db) return;
  const image = (await db.query<{ src: string }>("select src from public.product_images where src is not null limit 1")).rows[0].src;
  await insertPair(inStock.code, inStock.name, 1, image);
  await insertPair(sold.code, sold.name, 0, image);
});
test.afterAll(async () => {
  await db?.end();
});

test("the admin creates a link; the affiliate sees in-stock shoes with both prices", async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ baseURL });
  await signInAdmin(admin, baseURL!);
  const page = await admin.newPage();
  await page.goto("/admin/affiliates");
  await page.getByLabel("Affiliate’s name").fill(affiliate);
  await page.getByLabel("Their discount (%)").fill("25");
  await page.getByRole("button", { name: "Create link" }).click();
  await expect(page.getByText(`Created: “${affiliate}”`)).toBeVisible();
  const card = page.getByRole("listitem").filter({ hasText: affiliate });
  const url = (await card.locator("code").textContent())!;
  expect(url).toMatch(/\/affiliate\/[0-9a-f]{64}$/);
  linkPath = new URL(url).pathname;
  await admin.close();

  // A stranger with the link: no sign-in.
  const visitor = await browser.newContext({ baseURL });
  const shop = await visitor.newPage();
  await shop.goto(linkPath);
  await expect(vis(shop.getByText(`For ${affiliate}`))).toBeVisible();
  const shoe = vis(shop.locator("article").filter({ hasText: inStock.name }));
  await expect(shoe).toContainText("Shop priceRs. 4,339");
  await expect(shoe).toContainText("Your price (25% off)Rs. 3,254");
  await expect(shoe).toContainText("Size: EU 42.5");
  await expect(shoe).toContainText("Very Good");
  await expect(shop.getByText(sold.name)).toHaveCount(0);
  await visitor.close();
});

test("Send on WhatsApp shares every photo as a JPEG with the text; without sharing it saves them and copies the text", async ({ browser, baseURL }) => {
  const text = `ASICS ${inStock.name}\nCondition: Very Good\nSize: EU 42.5`;

  // A phone: the share sheet.
  const phone = await browser.newContext({ baseURL, permissions: ["clipboard-read", "clipboard-write"] });
  await phone.addInitScript(() => {
    const w = window as unknown as { shared?: unknown };
    Object.defineProperty(navigator, "canShare", { value: () => true, configurable: true });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: { files: File[]; text: string }) => {
        w.shared = { text: data.text, files: data.files.map((f) => ({ name: f.name, type: f.type, size: f.size })) };
      },
    });
  });
  const page = await phone.newPage();
  await page.goto(linkPath);
  const shoe = vis(page.locator("article").filter({ hasText: inStock.name }));
  await shoe.getByRole("button", { name: "Send on WhatsApp" }).click();
  await expect(shoe.getByText(/^Sent\./)).toBeVisible();
  const shared = (await page.evaluate(() => (window as unknown as { shared: unknown }).shared)) as { text: string; files: { name: string; type: string; size: number }[] };
  expect(shared.text).toBe(text);
  expect(shared.files).toHaveLength(2);
  for (const file of shared.files) {
    expect(file.type).toBe("image/jpeg");
    expect(file.name).toMatch(/\.jpg$/);
    expect(file.size).toBeGreaterThan(1000);
  }
  expect((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n")).toBe(text);
  await phone.close();

  // A computer without photo sharing: the photos download, the text is copied.
  const computer = await browser.newContext({ baseURL, acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
  await computer.addInitScript(() => {
    Object.defineProperty(navigator, "canShare", { value: undefined, configurable: true });
  });
  const desk = await computer.newPage();
  await desk.goto(linkPath);
  const card = vis(desk.locator("article").filter({ hasText: inStock.name }));
  const downloads: string[] = [];
  desk.on("download", (d) => downloads.push(d.suggestedFilename()));
  await card.getByRole("button", { name: "Send on WhatsApp" }).click();
  await expect(card.getByText("2 photos saved and the text copied. In WhatsApp, attach the photos and paste the text.")).toBeVisible();
  await expect.poll(() => downloads.length).toBe(2);
  expect((await desk.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n")).toBe(text);
  await computer.close();
});

/** The page streams, so a closed link answers with the not-found page (no shoes, no name) rather than a 404 code. */
async function expectClosed(page: Page, path: string) {
  await page.goto(path);
  await expect(vis(page.getByText("Page not found"))).toBeVisible();
  await expect(page.getByText(`For ${affiliate}`)).toHaveCount(0);
  await expect(page.getByText(inStock.name)).toHaveCount(0);
}

test("turning a link off, or giving it a new address, stops the old one", async ({ browser, baseURL }) => {
  const admin = await browser.newContext({ baseURL });
  await signInAdmin(admin, baseURL!);
  const page = await admin.newPage();
  page.on("dialog", (d) => void d.accept());
  await page.goto("/admin/affiliates");
  let card = page.getByRole("listitem").filter({ hasText: affiliate });
  await card.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByText("Turned off: the link no longer opens.")).toBeVisible();

  const visitor = await browser.newContext({ baseURL });
  const shop = await visitor.newPage();
  await expectClosed(shop, linkPath);

  card = page.getByRole("listitem").filter({ hasText: affiliate });
  await card.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Turned on: the link opens again.")).toBeVisible();
  await shop.goto(linkPath);
  await expect(vis(shop.getByText(`For ${affiliate}`))).toBeVisible();

  card = page.getByRole("listitem").filter({ hasText: affiliate });
  await card.getByRole("button", { name: "New link (stop the old one)" }).click();
  await expect(page.getByText("New link made: the old one no longer opens. Send the new one.")).toBeVisible();
  const fresh = new URL((await page.getByRole("listitem").filter({ hasText: affiliate }).locator("code").textContent())!).pathname;
  expect(fresh).not.toBe(linkPath);
  await expectClosed(shop, linkPath);
  await shop.goto(fresh);
  await expect(vis(shop.getByText(`For ${affiliate}`))).toBeVisible();
  await visitor.close();
  await admin.close();
});
