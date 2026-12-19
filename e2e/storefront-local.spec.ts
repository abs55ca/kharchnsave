import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import type { PoolClient } from "pg";

/*
 * Storefront journeys, adult and kids, from search or filters through the
 * product page and the cart's delivery check to a placed order, on the
 * local stack (scripts/e2e-checkout-local.mjs: a throwaway PostgreSQL with
 * every migration, Turnstile testing keys, a stand-in for Resend). Nothing
 * here touches a hosted project. Skipped otherwise.
 */

const ON = process.env.E2E_LOCAL_STACK === "1";
test.skip(!ON, "Run with: E2E_SPECS=e2e/storefront-local.spec.ts node scripts/e2e-checkout-local.mjs");

const db = ON ? new pg.Pool({ connectionString: process.env.E2E_DB_URL, max: 4 }) : null;
const tag = Date.now().toString(36).toUpperCase();
const BRAND = `Storebrand${tag}`;
let image = "";

type Seed = {
  code: string;
  name: string;
  brand: string;
  department: "men" | "women" | "kids";
  status: "preloved" | "new";
  condition: string;
  pricePaisa: number;
  sizes: [number, number][];
  lightUp?: boolean;
};

async function seed(p: Seed) {
  // One transaction: a published product must have a size by the time it commits.
  const client = await db!.connect();
  try {
    await client.query("begin");
    await insertPair(client, p);
    await client.query("commit");
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
  return (await db!.query<{ slug: string }>("select slug from public.products where item_code = $1", [p.code])).rows[0].slug;
}

async function insertPair(client: PoolClient, p: Seed) {
  await client.query(
    `insert into public.products (item_code, slug, name, brand, department, styles, item_status, condition,
       colour, description, price_paisa, publication_status, listed_at, light_up, light_up_condition)
     values ($1, lower($1), $2, $3, $4, '{sneakers}', $5, $6, 'Blue',
       $7, $8, 'published', now(), $9, $10)`,
    [
      p.code, p.name, p.brand, p.department, p.status, p.condition,
      // The importer's old templated sentence, naming a different grade: the shop must not show it.
      p.status === "preloved" ? `Pre-loved ${p.brand} ${p.name}. Condition: Good. The photos show this exact pair.` : "Kids' shoes.",
      p.pricePaisa, p.lightUp ? true : null, p.lightUp ? "both_work" : null,
    ],
  );
  for (const [size, stock] of p.sizes) {
    await client.query(
      `insert into public.product_variants (product_id, item_status, sku, size_eu, stock)
       select id, item_status, $2, $3, $4 from public.products where item_code = $1`,
      [p.code, `${p.code}-${String(size).replace(".", "-")}`, size, stock],
    );
  }
  await client.query(
    `insert into public.product_images (product_id, src, alt, width, height)
     select id, $2, 'Test photo', 800, 800 from public.products where item_code = $1`,
    [p.code, image],
  );
}

let adult = "";
let kids = "";

test.beforeAll(async () => {
  if (!db) return;
  image = (await db.query<{ src: string }>("select src from public.product_images where src is not null limit 1")).rows[0].src;
  adult = await seed({
    code: `E2E-SF-A-${tag}`, name: "Runner Forty Two", brand: BRAND, department: "men", status: "preloved",
    condition: "excellent", pricePaisa: 600000, sizes: [[42, 1]],
  });
  await seed({
    code: `E2E-SF-H-${tag}`, name: "Runner Half", brand: BRAND, department: "men", status: "preloved",
    condition: "very-good", pricePaisa: 550000, sizes: [[42.5, 1]],
  });
  await seed({
    code: `E2E-SF-S-${tag}`, name: "Runner Same Size", brand: BRAND, department: "men", status: "preloved",
    condition: "good", pricePaisa: 500000, sizes: [[42, 1]],
  });
  kids = await seed({
    code: `E2E-SF-K-${tag}`, name: `Glow Kids ${tag}`, brand: "Unbranded", department: "kids", status: "new",
    condition: "new", pricePaisa: 250000, sizes: [[30, 3], [31, 0]], lightUp: true,
  });
});

test.afterAll(async () => {
  await db?.end();
});

/**
 * The catalogue is cached for minutes and these pairs were written straight to
 * the database (no admin action to clear the cache), so reload until the shop
 * lists them. Measured: one stale load after the cache's revalidate window.
 */
async function waitForSeededPairs(page: Page) {
  const listed = async (q: string, name: string) => {
    await page.goto(`/shop?q=${encodeURIComponent(q)}`);
    return (await page.getByRole("link", { name }).count()) > 0;
  };
  await expect
    .poll(async () => (await listed("Runner Forty Two", "Runner Forty Two")) && (await listed(`Glow Kids ${tag}`, `Glow Kids ${tag}`)), {
      timeout: 150_000,
      intervals: [5_000],
    })
    .toBe(true);
}

async function placeOrder(page: Page, expectedCity: string) {
  await page.goto("/checkout");
  // The city from the cart's delivery check is carried over.
  await expect(page.getByLabel("City")).toHaveValue(expectedCity);
  await page.getByLabel("Full name").fill("Ayesha Khan");
  await page.getByLabel("Mobile number").fill("0300 1234567");
  await page.getByLabel("Full address").fill("House 12, Street 4, Model Town");
  const place = page.getByRole("button", { name: /Place order · pay/ });
  await expect(place).toBeEnabled({ timeout: 30_000 });
  await place.click();
  await expect(page).toHaveURL(/\/order#k=/);
  await expect(page.getByRole("heading", { name: "Order received" })).toBeVisible();
}

test("adult: brand + size search, exact-size product, delivery in the cart, order placed", async ({ page }) => {
  test.setTimeout(240_000);
  await waitForSeededPairs(page);
  await page.goto(`/shop?q=${encodeURIComponent(`${BRAND} 42`)}`);
  // Read as the brand and the exact EU 42 filter, at a shareable URL.
  await expect(page).toHaveURL(new RegExp(`brand=${BRAND.toLowerCase()}`));
  await expect(page).toHaveURL(/size=42(&|$)/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`${BRAND} in EU 42`);
  const results = page.getByRole("main").locator("ul").filter({ has: page.getByRole("link", { name: "Runner Forty Two" }) });
  await expect(results.getByRole("link", { name: "Runner Forty Two" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Runner Half" })).toHaveCount(0); // EU 42.5 is not EU 42
  await expect(page.getByRole("button", { name: /EU 42 \(remove filter\)/ })).toBeVisible();

  await page.getByRole("link", { name: "Runner Forty Two" }).click();
  await expect(page).toHaveURL(new RegExp(`/products/${adult}$`));
  const main = page.getByRole("main");
  await expect(main).toContainText("Photos show this exact pair");
  await expect(main).toContainText("One pair available in EU 42");
  // One grade everywhere: the stale templated "Condition: Good." isn't shown.
  await expect(main).toContainText("Excellent: Worn lightly");
  await expect(main).not.toContainText("Condition: Good.");
  await expect(main).not.toContainText("We haven't written notes");
  // Exact-size alternatives only.
  await expect(page.getByRole("heading", { name: "More in EU 42" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Runner Same Size" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Runner Half" })).toHaveCount(0);

  await page.getByRole("button", { name: "Add to cart" }).first().click();
  await expect(page.getByRole("dialog")).toContainText("Runner Forty Two");
  // In the cart, it's no longer recommended.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("link", { name: "Runner Same Size" })).toBeVisible();

  await page.goto("/cart");
  await expect(page.getByText("Delivery depends on your city.")).toBeVisible();
  await page.getByLabel("Enter your city to check delivery").fill("Lahore");
  // Rs. 6,000 is over the local stack's Rs. 5,000 free-delivery threshold.
  await expect(page.getByText("Delivery to Lahore")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Free", { exact: true })).toBeVisible();
  await expect(page.getByText("Pay on delivery")).toBeVisible();

  await placeOrder(page, "Lahore");
});

test("kids: scoped filters, tested light-up, size choice, delivery recalculated, order placed", async ({ page }) => {
  test.setTimeout(240_000);
  await waitForSeededPairs(page);
  await page.goto("/shop?category=kids&lights=working");
  const filters = page.getByRole("complementary", { name: "Filters" });
  // Only kids' sizes are offered; adult sizes with nothing to show are hidden.
  await expect(filters.getByRole("checkbox", { name: "EU 30" })).toBeVisible();
  await expect(filters.getByRole("checkbox", { name: "EU 42" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Light-up \(lights tested\) \(remove filter\)/ })).toBeVisible();
  await page.getByRole("link", { name: new RegExp(`Glow Kids ${tag}`) }).click();
  await expect(page).toHaveURL(new RegExp(`/products/${kids}$`));

  const main = page.getByRole("main");
  await expect(main).toContainText("We checked both shoes and the lights work.");
  await expect(main.getByRole("radio", { name: /31/ })).toBeDisabled();
  await main.getByText("30", { exact: true }).click();
  await expect(main.getByRole("link", { name: "More kids' shoes in EU 30" })).toHaveAttribute("href", "/shop?category=kids&size=30&stock=in");
  await page.getByRole("button", { name: "Add to cart" }).first().click();
  await expect(page.getByRole("dialog")).toContainText(`Glow Kids ${tag}`);

  await page.goto("/cart");
  await page.getByLabel("Enter your city to check delivery").fill("Karachi");
  await expect(page.getByText("Delivery to Karachi")).toBeVisible({ timeout: 15_000 });
  // Rs. 2,500 is under the threshold: a fee, and what's left for free delivery.
  await expect(page.getByText(/Add Rs\. 2,500 more for free delivery\./)).toBeVisible();
  // A second pair: recalculated, now over the threshold minus nothing → still Rs. 5,000, so free.
  await page.getByRole("button", { name: /Increase quantity|Add one/ }).first().click();
  await expect(page.getByText(/more for free delivery/)).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByText("Free", { exact: true })).toBeVisible();

  await placeOrder(page, "Karachi");
});

test("contact: the form, or an honest unavailable state, never a fake success", async ({ page }) => {
  await page.goto("/contact");
  const form = page.getByRole("button", { name: /Send message/ });
  const unavailable = page.getByRole("heading", { name: "Our message form isn't available right now" });
  await expect(form.or(unavailable)).toBeVisible();
});
