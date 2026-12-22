import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

/*
 * WhatsApp end to end, on the local stack (scripts/e2e-checkout-local.mjs):
 * the real pages, Server Actions, webhook and worker against a real
 * PostgreSQL database with every migration applied, sending to a local
 * stand-in for Meta's Graph API that records what would have been sent.
 * Nothing reaches Meta or WhatsApp; every number here is synthetic.
 * Skipped otherwise.
 *
 * Covered: the product page and help links, the checkout opt-in, the staff
 * alert, confirming by button, the order page switch, webhook verification
 * and signatures, order lookups (verified and not), delivery statuses,
 * tracking (saved without dispatching, then sent and resent from the admin),
 * the staff inbox reply and an assisted order accepted by the customer.
 *
 * Not tested here: Meta itself (templates, delivery, the real webhook).
 */

const ON = process.env.E2E_LOCAL_STACK === "1";
test.skip(!ON, "Run with: node scripts/e2e-checkout-local.mjs");
test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

type WhatsAppSettings = {
  workerSecret: string; appSecret: string; verifyToken: string; wabaId: string; phoneNumberId: string;
  publicNumber: string; staffNumber: string; accessToken: string;
  /** Synthetic phones (digits): the first three are test recipients, outsider isn't. */
  shopper: string; stranger: string; quiet: string; outsider: string;
};
const W: WhatsAppSettings = ON ? JSON.parse(process.env.E2E_WHATSAPP!) : ({} as WhatsAppSettings);
const BASE = process.env.E2E_BASE_URL_WHATSAPP ?? "";
const db = ON ? new pg.Pool({ connectionString: process.env.E2E_DB_URL, max: 4 }) : null;
const ADMIN_ID = process.env.E2E_ADMIN_ID ?? "";
const CART = "kharchnsave:cart:v1";
const PRICE = 150000;

const vis = (l: Locator) => l.filter({ visible: true }).first();
const b64url = (v: unknown) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
const localOf = (waId: string) => `0${waId.slice(2)}`;

// The shopper places the order; the stranger knows its number but writes from another phone.
const shopper = { waId: W.shopper, local: ON ? localOf(W.shopper) : "", orderId: "", orderNumber: "", key: "" };
const stranger = { waId: W.stranger, local: ON ? localOf(W.stranger) : "" };
const suffix = randomBytes(3).toString("hex").toUpperCase();
const pair = { code: `E2E-WA-${suffix}`, slug: "", sku: "" };
const style = { code: `E2E-WS-${suffix}`, slug: "", sku: "" };
let image = "";

type SentMessage = {
  id: string;
  to: string;
  type: "text" | "interactive" | "template";
  text?: { body: string };
  interactive?: { body: { text: string }; action: { buttons: { reply: { id: string; title: string } }[] } };
  template?: { name: string; components: { type: string; sub_type?: string; parameters: { type: string; text?: string; payload?: string }[] }[] };
};
/** What the site has "sent" so far (the Graph API stand-in). */
const sent = async (): Promise<SentMessage[]> => (await fetch(`${process.env.E2E_GRAPH_URL}/__sent`)).json();
const setWhatsAppDown = (down: boolean) => fetch(`${process.env.E2E_GRAPH_URL}/__down`, { method: "POST", body: String(down) });
const sentTo = async (waId: string) => (await sent()).filter((m) => m.to === waId);
const textOf = (m: SentMessage) => m.text?.body ?? m.interactive?.body.text ?? "";

async function signInAdmin(context: BrowserContext, base: string, ttl = 3600, sub = ADMIN_ID) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url({ alg: "HS256", typ: "JWT" });
  const payload = b64url({ sub, email: "e2e-admin@test.invalid", role: "authenticated", aud: "authenticated", aal: "aal2", session_id: randomUUID(), iat: now - 60, exp: now + ttl });
  const token = `${header}.${payload}.${createHmac("sha256", process.env.E2E_AUTH_SECRET!).update(`${header}.${payload}`).digest("base64url")}`;
  const session = { access_token: token, token_type: "bearer", expires_in: ttl, expires_at: now + ttl, refresh_token: "none", user: { id: ADMIN_ID, email: "e2e-admin@test.invalid" } };
  await context.addCookies([{ name: "sb-127-auth-token", value: `base64-${b64url(session)}`, url: `${base}/admin`, httpOnly: true, sameSite: "Lax" }]);
}

/** A published product: a pre-loved pair (EU 42, stock 1) or a new style (EU 40, stock 5). */
async function insertProduct(code: string, preloved: boolean) {
  const size = preloved ? 42 : 40;
  await db!.query(`
    insert into public.products (item_code, slug, name, brand, department, styles, item_status, condition,
      colour, description, price_paisa, publication_status, listed_at)
    values ($1, lower($1), 'Chat Sneakers ' || $1, 'Testbrand', $2, '{sneakers}', $3, $4, 'Blue', 'Test', $5, 'draft', current_date)`,
    [code, preloved ? "unisex" : "kids", preloved ? "preloved" : "new", preloved ? "premium-plus" : "new", PRICE]);
  await db!.query(`insert into public.product_variants (product_id, item_status, sku, size_eu, stock)
    select id, item_status, $1 || '-' || $2::text, $2::numeric, $3::integer from public.products where item_code = $1`, [code, size, preloved ? 1 : 20]);
  await db!.query(`insert into public.product_images (product_id, src, alt, width, height)
    select id, $2, 'Test', 800, 800 from public.products where item_code = $1`, [code, image]);
  await db!.query("update public.products set publication_status = 'published' where item_code = $1", [code]);
  return { slug: code.toLowerCase(), sku: `${code}-${size}` };
}

/** Posts a webhook as Meta would: the raw body signed with the app secret. */
async function webhook(payload: unknown, signature?: string) {
  const raw = JSON.stringify(payload);
  const sig = signature ?? `sha256=${createHmac("sha256", W.appSecret).update(raw).digest("hex")}`;
  return fetch(`${BASE}/api/whatsapp/webhook`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": sig }, body: raw });
}

const envelope = (value: Record<string, unknown>) => ({
  object: "whatsapp_business_account",
  entry: [{ id: W.wabaId, changes: [{ field: "messages", value: {
    messaging_product: "whatsapp",
    metadata: { display_phone_number: W.publicNumber, phone_number_id: W.phoneNumberId },
    ...value,
  } }] }],
});
const now = () => String(Math.floor(Date.now() / 1000));
const inboundText = (waId: string, body: string, id = `wamid.in.${randomUUID()}`) => envelope({
  contacts: [{ profile: { name: "Test Customer" }, wa_id: waId }],
  messages: [{ from: waId, id, timestamp: now(), type: "text", text: { body } }],
});
const inboundTemplateButton = (waId: string, payload: string, text: string) => envelope({
  contacts: [{ profile: { name: "Test Customer" }, wa_id: waId }],
  messages: [{ from: waId, id: `wamid.in.${randomUUID()}`, timestamp: now(), type: "button", button: { payload, text } }],
});
const inboundReplyButton = (waId: string, id: string, title: string) => envelope({
  contacts: [{ profile: { name: "Test Customer" }, wa_id: waId }],
  messages: [{ from: waId, id: `wamid.in.${randomUUID()}`, timestamp: now(), type: "interactive", interactive: { type: "button_reply", button_reply: { id, title } } }],
});
const deliveryStatus = (messageId: string, status: string, waId: string) => envelope({
  statuses: [{ id: messageId, status, timestamp: now(), recipient_id: waId }],
});

/** Runs the worker once, as the scheduled function does every minute. */
async function runWorker() {
  const r = await fetch(`${BASE}/api/whatsapp/worker`, { method: "POST", headers: { authorization: `Bearer ${W.workerSecret}` } });
  expect(r.status).toBe(200);
}

/** Polls the stand-in (running the worker between looks) until a message matches. */
async function waitForMessage(waId: string, match: (m: SentMessage) => boolean, after = 0): Promise<SentMessage> {
  let found: SentMessage | undefined;
  await expect.poll(async () => {
    found = (await sentTo(waId)).slice(after).find(match);
    if (!found) await runWorker();
    return !!found;
  }, { timeout: 30_000, intervals: [300, 500, 1000] }).toBe(true);
  return found!;
}

const orderRow = async (id: string) =>
  (await db!.query<{ status: string; tracking_number: string | null; tracking_url: string | null; source: string; version: number }>(
    "select status, tracking_number, tracking_url, source, version from public.orders where id = $1", [id])).rows[0];

test.beforeAll(async () => {
  if (!db) return;
  image = (await db.query<{ src: string }>("select src from public.product_images where src is not null limit 1")).rows[0].src;
  Object.assign(pair, await insertProduct(pair.code, true));
  Object.assign(style, await insertProduct(style.code, false));
  // The owner turns on "ask customers to confirm on WhatsApp" in /admin/whatsapp.
  await db.query("update public.whatsapp_settings set proactive_confirmation = true where id");
});
test.afterAll(async () => {
  await db?.query("update public.whatsapp_settings set proactive_confirmation = false where id");
  await db?.end();
});

test.use({ baseURL: BASE });

test("product page: Ask about this pair and Order on WhatsApp name the pair, never the shopper", async ({ page }) => {
  // A new listing: the catalogue cache may serve a stale load or two first.
  const box = vis(page.getByTestId("pair-whatsapp"));
  await expect.poll(async () => {
    await page.goto(`/products/${pair.slug}`);
    return box.count();
  }, { timeout: 20_000, intervals: [1000] }).toBe(1);
  for (const name of ["Ask about this pair", "Order on WhatsApp"]) {
    const href = await vis(box.getByRole("link", { name })).getAttribute("href");
    const url = new URL(href!);
    expect(`${url.origin}${url.pathname}`).toBe(`https://wa.me/${W.publicNumber}`);
    const draft = url.searchParams.get("text")!;
    expect(draft).toContain(`Chat Sneakers ${pair.code}`);
    expect(draft).toContain("EU 42");
    expect(draft).toContain(`SKU ${pair.sku}`);
    expect(draft).toContain(`/products/${pair.slug}`);
  }
  // No help button over the product page (it has its own buttons and a sticky bar on phones).
  await expect(page.getByTestId("whatsapp-help")).toHaveCount(0);
});

test("help button: three chat links on the shop, never on the cart or checkout", async ({ page }) => {
  await page.goto("/shop");
  const help = vis(page.getByTestId("whatsapp-help"));
  await help.getByRole("button", { name: /Help/ }).click();
  const links = help.getByRole("link");
  await expect(links).toHaveText(["Talk to us", "Track my order", "Place an order"]);
  for (const href of await links.evaluateAll((as) => as.map((a) => a.getAttribute("href")))) {
    expect(href).toMatch(new RegExp(`^https://wa\\.me/${W.publicNumber}\\?text=`));
  }
  await page.keyboard.press("Escape");
  await expect(help.getByRole("link")).toHaveCount(0);

  for (const path of ["/cart", "/checkout"]) {
    await page.goto(path);
    await expect(page.getByTestId("whatsapp-help")).toHaveCount(0);
  }
});

async function checkout(page: Page, optIn: boolean, local = shopper.local, name = "Sana Iqbal") {
  await page.goto("/cart");
  await page.evaluate(([key, line]) => localStorage.setItem(key as string, JSON.stringify([line])), [CART, {
    sku: style.sku, productId: "x", slug: style.slug, name: `Chat Sneakers ${style.code}`, brand: "Testbrand", size: 40,
    price: PRICE / 100, status: "new", condition: "new", image: { src: image, alt: "Test" }, maxQuantity: 5, quantity: 1,
  }] as const);
  await page.goto("/checkout");
  await page.getByLabel("Full name").fill(name);
  await page.getByLabel("Mobile number").fill(local);
  await page.getByLabel("City").fill("Lahore");
  await page.getByLabel("Full address").fill("House 9, Street 2, Test Town");
  const consent = page.getByRole("checkbox", { name: /Send me order confirmation and delivery updates from Kharch n Save on WhatsApp/ });
  await expect(consent).not.toBeChecked(); // never pre-ticked
  await expect(page.getByText(`on WhatsApp at +92 ${local.slice(1, 4)} ${local.slice(4)}. I can reply STOP anytime.`)).toBeVisible();
  if (optIn) await consent.check();
  await expect(page.getByRole("button", { name: /Place order · pay/ })).toBeEnabled({ timeout: 30_000 });
  await page.getByRole("button", { name: /Place order/ }).click();
  await expect(page.getByRole("heading", { name: "Order received" })).toBeVisible();
  const key = new URL(page.url()).hash.replace(/^#k=/, "");
  const order = (await db!.query<{ id: string; order_number: string }>(
    "select id, order_number from public.orders where request_key_hash = sha256(convert_to($1, 'UTF8'))", [key])).rows[0];
  return { key, ...order };
}

/** Whether the staff phone got the alert for this order. */
const staffAlertFor = (orderNumber: string) => (m: SentMessage) =>
  m.type === "template" && m.template!.name === "kns_owner_new_order" && m.template!.components.some((c) => c.parameters.some((p) => p.text === orderNumber));

test("checkout opt-in: the answer is saved with its wording, staff are alerted, and the customer confirms by button", async ({ page }) => {
  const order = await checkout(page, true);
  Object.assign(shopper, { key: order.key, orderId: order.id, orderNumber: order.order_number });

  // The order page: a prominent chat button, right under the status, with the order number only; and the switch on.
  const track = vis(page.getByTestId("track-on-whatsapp"));
  await expect(track).toBeInViewport();
  await expect(track).toContainText(`order number ${order.order_number}`);
  const box = vis(page.getByTestId("order-whatsapp"));
  const href = await track.getByRole("link", { name: "Track order on WhatsApp" }).getAttribute("href");
  const url = new URL(href!);
  expect(`${url.origin}${url.pathname}`).toBe(`https://wa.me/${W.publicNumber}`);
  expect(url.searchParams.get("text")).toBe(`Assalam-o-Alaikum! Mere order #${order.order_number} ka status bata dein. Shukriya.`);
  expect(href).not.toContain(shopper.key);
  await expect(box.getByRole("checkbox")).toBeChecked();

  const pref = (await db!.query("select opted_in, copy_version, source from public.whatsapp_order_preferences where order_id = $1", [order.id])).rows[0];
  expect(pref).toEqual({ opted_in: true, copy_version: "checkout-v1", source: "checkout" });

  // One staff alert, on the staff number, from the approved template: no full name, phone or address.
  // (Orders placed by other suites on the same database get their own alerts.)
  const alert = await waitForMessage(W.staffNumber, staffAlertFor(order.order_number));
  const params = alert.template!.components.flatMap((c) => c.parameters.map((p) => p.text ?? ""));
  expect(params.join(" ")).toContain(order.order_number);
  expect(params.join(" ")).toContain("Lahore");
  expect(params.join(" ")).not.toContain("Sana Iqbal");
  expect(params.join(" ")).not.toContain("Test Town");
  expect(params.join(" ")).not.toContain(shopper.local.slice(1));
  expect((await sentTo(W.staffNumber)).filter((m) => m.template?.name === "kns_owner_new_order" && JSON.stringify(m).includes(order.order_number))).toHaveLength(1);

  // The confirmation request (approved template, the customer never wrote) with a one-time button.
  const request = await waitForMessage(shopper.waId, (m) => m.type === "template" && m.template!.name === "kns_order_confirmation");
  const payload = request.template!.components.find((c) => c.sub_type === "quick_reply")!.parameters[0].payload!;
  expect(payload).toMatch(/^c:/);
  expect((await orderRow(order.id)).status).toBe("awaiting_confirmation");

  // The customer taps "Confirm order".
  const before = (await sentTo(shopper.waId)).length;
  expect((await webhook(inboundTemplateButton(shopper.waId, payload, "Confirm order"))).status).toBe(200);
  const done = await waitForMessage(shopper.waId, (m) => textOf(m).includes("confirm ho gaya hai"), before);
  expect(textOf(done)).toContain(`#${order.order_number}`);
  await expect.poll(async () => (await orderRow(order.id)).status).toBe("confirmed");
  const events = (await db!.query<{ kind: string }>("select kind from public.order_events where order_id = $1 order by id", [order.id])).rows.map((r) => r.kind);
  expect(events).toContain("confirmed");

  // The same button again: already confirmed, nothing changes.
  const again = (await sentTo(shopper.waId)).length;
  await webhook(inboundTemplateButton(shopper.waId, payload, "Confirm order"));
  const repeat = await waitForMessage(shopper.waId, (m) => m.type !== "template", again);
  expect(textOf(repeat)).toMatch(/pehle hi confirm ho chuka hai|button ab kaam nahi karta/);
});

test("order page switch: turning updates off and on again is saved with the order page's wording", async ({ page }) => {
  await page.goto(`/order#k=${shopper.key}`);
  const box = vis(page.getByTestId("order-whatsapp"));
  const toggle = box.getByRole("checkbox");
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  const pref = async () => (await db!.query("select opted_in, copy_version, source from public.whatsapp_order_preferences where order_id = $1", [shopper.orderId])).rows[0];
  await expect.poll(pref).toEqual({ opted_in: false, copy_version: "order-page-v1", source: "order_page" });
  await page.reload();
  await expect(vis(page.getByTestId("order-whatsapp")).getByRole("checkbox")).not.toBeChecked();
  await vis(page.getByTestId("order-whatsapp")).getByRole("checkbox").check();
  await expect.poll(pref).toEqual({ opted_in: true, copy_version: "order-page-v1", source: "order_page" });
});

test("webhook: Meta's verification, signatures checked, lookups only from the order's own number", async () => {
  const challenge = `${Date.now()}`;
  const ok = await fetch(`${BASE}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(W.verifyToken)}&hub.challenge=${challenge}`);
  expect(ok.status).toBe(200);
  expect(await ok.text()).toBe(challenge);
  expect((await fetch(`${BASE}/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong-token-123456&hub.challenge=1`)).status).toBe(403);

  // Unsigned, wrongly signed, or for another business account: refused or ignored, never answered.
  const message = inboundText(stranger.waId, `Order ${shopper.orderNumber}`);
  expect((await webhook(message, "sha256=" + "0".repeat(64))).status).toBe(401);
  expect((await fetch(`${BASE}/api/whatsapp/webhook`, { method: "POST", body: JSON.stringify(message), headers: { "content-type": "application/json" } })).status).toBe(401);
  const foreign = inboundText(stranger.waId, `Order ${shopper.orderNumber}`);
  foreign.entry[0].id = "999999999999";
  expect((await webhook(foreign)).status).toBe(200);
  await runWorker();
  expect(await sentTo(stranger.waId)).toHaveLength(0);

  // The order's own number: the status, in Roman Urdu.
  const mine = (await sentTo(shopper.waId)).length;
  expect((await webhook(inboundText(shopper.waId, `Assalam-o-Alaikum! Mere order #${shopper.orderNumber} ka status bata dein. Shukriya.`))).status).toBe(200);
  const status = await waitForMessage(shopper.waId, (m) => textOf(m).includes(`#${shopper.orderNumber}`), mine);
  expect(textOf(status)).toContain("confirm ho chuka hai");
  expect(textOf(status)).not.toMatch(/out for delivery/i);

  // Another number with the same order number: the neutral answer, nothing about the order.
  const strangerId = `wamid.in.${randomUUID()}`;
  await webhook(inboundText(stranger.waId, `Mera order ${shopper.orderNumber}`, strangerId));
  const neutral = await waitForMessage(stranger.waId, () => true);
  expect(textOf(neutral)).toContain("verify nahi kar sake");
  expect(JSON.stringify(neutral)).not.toContain(shopper.orderNumber.replace("KO-", ""));
  expect(JSON.stringify(neutral)).not.toContain("Sana");

  // Meta delivers webhooks at least once: the same message again is answered once.
  await webhook(inboundText(stranger.waId, `Mera order ${shopper.orderNumber}`, strangerId));
  await runWorker();
  expect(await sentTo(stranger.waId)).toHaveLength(1);

  // Delivery statuses move forward only.
  const msgStatus = async () => (await db!.query<{ status: string }>("select status from public.whatsapp_messages where provider_message_id = $1", [status.id])).rows[0]?.status;
  await webhook(deliveryStatus(status.id, "read", shopper.waId));
  await expect.poll(async () => { await runWorker(); return msgStatus(); }).toBe("read");
  await webhook(deliveryStatus(status.id, "delivered", shopper.waId));
  await runWorker();
  expect(await msgStatus()).toBe("read");
});

test("tracking: saved without dispatching, then sent and deliberately resent from the order page", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE });
  await signInAdmin(context, BASE);
  const page = await context.newPage();
  page.on("dialog", (d) => void d.accept());
  await page.goto(`/admin/orders/${shopper.orderId}`);
  const panel = vis(page.getByTestId("admin-order-whatsapp"));
  await expect(panel).toContainText("Agreed (on the order page");
  await expect(panel).toContainText(/Staff alert:\s*Sent/);
  await expect(vis(page.getByTestId("whatsapp-disabled-reason"))).toHaveText("Can’t send: Dispatch the order first.");

  // Saving tracking first never dispatches.
  const tracking = `TCS${Date.now()}`;
  await vis(page.getByText("Save tracking details (doesn’t dispatch)")).click();
  await vis(page.locator("#t-tracking")).fill(tracking);
  await vis(page.locator("#t-url")).fill(`https://www.tcsexpress.com/track/${tracking}`);
  await vis(page.getByRole("button", { name: "Save tracking" })).click();
  await expect.poll(async () => (await orderRow(shopper.orderId)).tracking_number).toBe(tracking);
  expect((await orderRow(shopper.orderId)).status).toBe("confirmed");
  expect(await sentTo(shopper.waId)).not.toContainEqual(expect.objectContaining({ text: expect.objectContaining({ body: expect.stringContaining(tracking) }) }));

  // Dispatch keeps the saved tracking.
  await page.reload();
  await vis(page.getByRole("button", { name: "Dispatch", exact: true })).click();
  await expect.poll(async () => (await orderRow(shopper.orderId)).status).toBe("dispatched");
  expect(await orderRow(shopper.orderId)).toMatchObject({ tracking_number: tracking, tracking_url: `https://www.tcsexpress.com/track/${tracking}` });

  // Send: the customer wrote within 24 hours, so a normal message.
  await page.reload();
  await expect(vis(panel.getByText(/a normal message/))).toBeVisible();
  await expect(vis(panel.locator("pre"))).toContainText(`Tracking ID: ${tracking}`);
  const before = (await sentTo(shopper.waId)).length;
  await vis(panel.getByRole("button", { name: "Send tracking on WhatsApp" })).click();
  const first = await waitForMessage(shopper.waId, (m) => textOf(m).includes(`Tracking ID: ${tracking}`), before);
  expect(textOf(first)).toContain(`Track karein: https://www.tcsexpress.com/track/${tracking}`);

  // A second click (or another tab) sends nothing more; a resend is deliberate and recorded.
  await page.reload();
  await expect(vis(panel.getByRole("button", { name: "Send tracking on WhatsApp" }))).toHaveCount(0);
  await expect(vis(panel.getByText(/^Last sent/))).toBeVisible();
  const afterFirst = (await sentTo(shopper.waId)).length;
  await vis(panel.getByRole("button", { name: "Resend tracking" })).click();
  await waitForMessage(shopper.waId, (m) => textOf(m).includes(`Tracking ID: ${tracking}`), afterFirst);
  const events = (await db!.query<{ kind: string }>("select kind from public.order_events where order_id = $1", [shopper.orderId])).rows.map((r) => r.kind);
  expect(events).toContain("tracking_updated");
  expect(events).toContain("whatsapp");
  await runWorker();
  expect((await sentTo(shopper.waId)).filter((m) => textOf(m).includes(`Tracking ID: ${tracking}`))).toHaveLength(2);
  await context.close();
});

test("staff inbox: a reply takes the chat over, and an assisted order is placed only when the customer accepts the quote", async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE });
  await signInAdmin(context, BASE);
  const page = await context.newPage();
  page.on("dialog", (d) => void d.accept());
  const phone = `+${stranger.waId}`;
  await page.goto(`/admin/whatsapp?tab=inbox&phone=${encodeURIComponent(phone)}`);
  const convo = vis(page.getByTestId("conversation"));
  await expect(convo).toContainText(`Mera order ${shopper.orderNumber}`);

  // A staff reply.
  const before = (await sentTo(stranger.waId)).length;
  await convo.getByLabel("Reply").fill("Ji, hum aap ki madad karte hain. Konsa joota chahiye?");
  await convo.getByRole("button", { name: "Send reply" }).click();
  await waitForMessage(stranger.waId, (m) => textOf(m).includes("Konsa joota chahiye?"), before);
  const contact = async () => (await db!.query<{ takeover_by: string | null }>("select takeover_by from public.whatsapp_contacts where phone = $1", [phone])).rows[0];
  expect((await contact()).takeover_by).not.toBeNull();

  // Automatic replies pause while staff handle the chat.
  const paused = (await sentTo(stranger.waId)).length;
  await webhook(inboundText(stranger.waId, "Hello"));
  await runWorker();
  expect(await sentTo(stranger.waId)).toHaveLength(paused);

  // A draft from the chat: SKUs and quantities only; prices come from a live quote.
  await page.reload();
  const editor = vis(page.getByTestId("draft-editor"));
  await editor.getByLabel(/Items/).fill(`${style.sku} x1`);
  await editor.getByLabel("Name").fill("Bilal Ahmed");
  await editor.getByLabel("City").fill("Karachi");
  await editor.getByLabel("Address").fill("Flat 3, Block 7, Test Society");
  await editor.getByRole("button", { name: "Create draft" }).click();
  await expect(vis(page.getByRole("heading", { name: "Order draft (draft)" }))).toBeVisible();
  await vis(page.getByRole("button", { name: "Get live quote" })).click();
  await expect(vis(page.getByTestId("draft-quote"))).toContainText("Total Rs.");
  const quoteSent = (await sentTo(stranger.waId)).length;
  await vis(page.getByRole("button", { name: "Send quote on WhatsApp" })).click();
  const quote = await waitForMessage(stranger.waId, (m) => m.type === "interactive" && textOf(m).includes(style.sku), quoteSent);
  expect(textOf(quote)).toContain("Total (cash on delivery): Rs.");
  const accept = quote.interactive!.action.buttons.find((b) => b.reply.id.startsWith("a:"))!;
  expect(await db!.query("select 1 from public.orders where customer_phone = $1", [phone])).toHaveProperty("rowCount", 0);

  // The customer accepts: one order, from WhatsApp, under the checkout's stock rules.
  const placedBefore = (await sentTo(stranger.waId)).length;
  await webhook(inboundReplyButton(stranger.waId, accept.reply.id, accept.reply.title));
  const placed = await waitForMessage(stranger.waId, (m) => textOf(m).includes("ban gaya hai"), placedBefore);
  const orders = (await db!.query<{ id: string; order_number: string; source: string; status: string }>(
    "select id, order_number, source, status from public.orders where customer_phone = $1", [phone])).rows;
  expect(orders).toHaveLength(1);
  expect(orders[0]).toMatchObject({ source: "whatsapp", status: "awaiting_confirmation" });
  expect(textOf(placed)).toContain(`#${orders[0].order_number}`);
  expect((await db!.query("select reserved from public.product_variants where sku = $1", [style.sku])).rows[0].reserved).toBeGreaterThanOrEqual(1);

  // Pressing Accept again never places a second order.
  await webhook(inboundReplyButton(stranger.waId, accept.reply.id, accept.reply.title));
  await runWorker();
  expect((await db!.query("select 1 from public.orders where customer_phone = $1", [phone])).rowCount).toBe(1);

  // The admin order page says where it came from.
  await page.goto(`/admin/orders/${orders[0].id}`);
  await expect(vis(page.getByText("WhatsApp order"))).toBeVisible();
  await context.close();
});

test("STOP opts out of updates and START opts back in", async () => {
  const before = (await sentTo(shopper.waId)).length;
  await webhook(inboundText(shopper.waId, "STOP"));
  await waitForMessage(shopper.waId, (m) => textOf(m).includes("nahi aayenge"), before);
  const contact = async () => (await db!.query<{ opted_out_at: string | null; opted_in_at: string | null }>(
    "select opted_out_at, opted_in_at from public.whatsapp_contacts where phone = $1", [`+${shopper.waId}`])).rows[0];
  expect((await contact()).opted_out_at).not.toBeNull();
  const again = (await sentTo(shopper.waId)).length;
  await webhook(inboundText(shopper.waId, "START"));
  await waitForMessage(shopper.waId, (m) => textOf(m).includes("Ab aap ko apne orders ke updates"), again);
  const back = await db!.query<{ back_in: boolean }>(
    "select opted_in_at > opted_out_at as back_in from public.whatsapp_contacts where phone = $1", [`+${shopper.waId}`]);
  expect(back.rows[0].back_in).toBe(true);
});

test("staff alerts don't depend on the customer's opt-in; nothing goes to a customer who said no", async ({ page }) => {
  const order = await checkout(page, false, localOf(W.quiet), "Hina Raza");
  await waitForMessage(W.staffNumber, staffAlertFor(order.order_number));
  await runWorker();
  expect(await sentTo(W.quiet)).toHaveLength(0);
  const pref = (await db!.query("select opted_in, copy_version from public.whatsapp_order_preferences where order_id = $1", [order.id])).rows[0];
  expect(pref).toEqual({ opted_in: false, copy_version: "checkout-v1" });
  expect(await vis(page.getByTestId("order-whatsapp")).getByRole("checkbox").isChecked()).toBe(false);
});

test("testing mode: a number that isn't a test recipient never receives anything, even after opting in or writing in", async ({ page }) => {
  const order = await checkout(page, true, localOf(W.outsider), "Usman Ali");
  await waitForMessage(W.staffNumber, staffAlertFor(order.order_number)); // staff still alerted
  const job = async () => (await db!.query<{ status: string; last_error: string | null }>(
    "select status, last_error from public.whatsapp_outbox where order_id = $1 and kind = 'customer_confirmation'", [order.id])).rows[0];
  await expect.poll(async () => { await runWorker(); return (await job())?.status; }).toBe("skipped");
  expect((await job()).last_error).toMatch(/isn't a test recipient \(WHATSAPP_TEST_RECIPIENTS\)/);
  expect((await job()).last_error).not.toContain(W.outsider.slice(2, 8));

  await webhook(inboundText(W.outsider, `Mera order ${order.order_number}`));
  await runWorker();
  await runWorker();
  expect(await sentTo(W.outsider)).toHaveLength(0);
});

test("WhatsApp unavailable: checkout still completes, the owner email arrives, and the alert is retried later", async ({ page }) => {
  await setWhatsAppDown(true);
  try {
    const order = await checkout(page, true, localOf(W.quiet), "Hina Raza");
    await expect(vis(page.getByTestId("track-on-whatsapp"))).toBeVisible();
    type Mail = { subject: string };
    await expect.poll(async () => ((await (await fetch(process.env.E2E_EMAILS_URL!)).json()) as Mail[])
      .some((m) => m.subject.startsWith(`New order ${order.order_number}:`))).toBe(true);
    const alert = async () => (await db!.query<{ status: string; attempts: number; last_error: string | null }>(
      "select status, attempts, last_error from public.whatsapp_outbox where order_id = $1 and kind = 'owner_new_order'", [order.id])).rows[0];
    await expect.poll(async () => { await runWorker(); return (await alert()).attempts; }).toBeGreaterThanOrEqual(1);
    expect(await alert()).toMatchObject({ status: "queued", last_error: expect.stringContaining("WhatsApp error 2") });
    expect((await orderRow(order.id)).status).toBe("awaiting_confirmation");

    // WhatsApp is back: the waiting alert goes out once it's due again.
    await setWhatsAppDown(false);
    await db!.query("update public.whatsapp_outbox set next_attempt_at = now() where order_id = $1 and kind = 'owner_new_order'", [order.id]);
    await waitForMessage(W.staffNumber, staffAlertFor(order.order_number));
  } finally {
    await setWhatsAppDown(false);
  }
});

test("the WhatsApp admin is for verified staff only", async ({ browser }) => {
  const anonymous = await browser.newContext({ baseURL: BASE });
  const page = await anonymous.newPage();
  await page.goto("/admin/whatsapp?tab=inbox");
  await expect(page).toHaveURL(/\/admin\/login/);
  await expect(page.getByRole("navigation", { name: "WhatsApp sections" })).toHaveCount(0);
  await anonymous.close();

  // Signed in, but not an admin.
  const outsiderId = randomUUID();
  await db!.query("insert into auth.users (id, email) values ($1, 'not-staff@test.invalid')", [outsiderId]);
  const signedIn = await browser.newContext({ baseURL: BASE });
  await signInAdmin(signedIn, BASE, 3600, outsiderId);
  const other = await signedIn.newPage();
  await other.goto("/admin/whatsapp?tab=inbox");
  await expect(other.getByRole("navigation", { name: "WhatsApp sections" })).toHaveCount(0);
  await expect(other.getByText(/doesn't have admin access|two-step/i).first()).toBeVisible();
  await expect(other.locator("body")).not.toContainText(shopper.orderNumber);
  await signedIn.close();
});

test("the staging check script passes against this stack (Meta stand-in and the site)", async () => {
  // Loaded as the real ES module it is (the spec itself is compiled to CommonJS).
  const script = pathToFileURL(join(process.cwd(), "scripts", "whatsapp-staging-check.mjs")).href;
  const { checkMeta, checkSite } = (await import(/* webpackIgnore: true */ script)) as typeof import("../scripts/whatsapp-staging-check.mjs");
  const env = {
    WHATSAPP_ACCESS_TOKEN: W.accessToken,
    WHATSAPP_PHONE_NUMBER_ID: W.phoneNumberId,
    WHATSAPP_WABA_ID: W.wabaId,
    WHATSAPP_APP_SECRET: W.appSecret,
    WHATSAPP_VERIFY_TOKEN: W.verifyToken,
    WHATSAPP_WORKER_SECRET: W.workerSecret,
    WHATSAPP_GRAPH_API_URL: process.env.E2E_GRAPH_URL!,
    WHATSAPP_TEMPLATE_OWNER_ALERT: "kns_owner_new_order",
    WHATSAPP_TEMPLATE_CONFIRMATION: "kns_order_confirmation",
    WHATSAPP_TEMPLATE_DISPATCH: "kns_order_dispatched",
    WHATSAPP_TEST_TEMPLATE: "hello_world",
    SUPPORT_WHATSAPP: W.publicNumber,
  };
  const meta = await checkMeta(env, { subscribe: true });
  expect(meta.filter((r) => r.status !== "ok")).toEqual([]);
  expect(meta.map((r) => r.label)).toContain("Subscribed this app to the account's webhooks");

  await runWorker();
  const site = await checkSite(env, BASE);
  expect(site.filter((r) => r.status !== "ok")).toEqual([]);
  expect(site.at(-1)!.label).toMatch(/^No secret found in \d+ public pages and scripts$/);

  // And it notices problems: a wrong app secret, a template with the wrong variables.
  const wrong = await checkSite({ ...env, WHATSAPP_APP_SECRET: "not-the-secret" }, BASE);
  expect(wrong.find((r) => r.label === "Signed webhook POST")?.status).toBe("fail");
  const badMeta = await checkMeta({ ...env, WHATSAPP_TEMPLATE_DISPATCH: "hello_world", WHATSAPP_TEMPLATE_LOCALE: "en_US" });
  expect(badMeta.find((r) => r.label.startsWith("WHATSAPP_TEMPLATE_DISPATCH"))?.detail).toContain("0 variables, the site fills 4");
});
