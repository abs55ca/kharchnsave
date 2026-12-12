import { expect, test, type Locator } from "@playwright/test";

/*
 * The contact form (app/contact), end to end: the real page and Server
 * Action, Cloudflare's Turnstile testing keys, and a local stand-in for
 * Resend that records what would have been emailed. Run it through
 * scripts/e2e-checkout-local.mjs; skipped otherwise.
 */

const ON = process.env.E2E_LOCAL_STACK === "1";
test.skip(!ON, "Run with: node scripts/e2e-checkout-local.mjs");
// The Turnstile testing widget loads from Cloudflare, which is sometimes slow.
test.setTimeout(60_000);

type SentEmail = { to: string[]; subject: string; text: string; reply_to?: string; idempotency_key: string | null };
const sentEmails = async (): Promise<SentEmail[]> => (await fetch(process.env.E2E_EMAILS_URL!)).json();
// Next.js keeps recently visited pages mounted but hidden: only the visible copy counts.
const vis = (l: Locator) => l.filter({ visible: true }).first();

test("the footer and the order page lead to it, with the order filled in", async ({ page }) => {
  await page.goto("/delivery-returns");
  await page.locator("footer").getByRole("link", { name: "Contact Us" }).click();
  await expect(page).toHaveURL(/\/contact$/);
  await expect(page.getByRole("heading", { name: "Contact Us" })).toBeVisible();

  await page.goto("/contact?topic=order&order=ko-100001");
  await expect(vis(page.getByLabel("What's it about?"))).toHaveValue("order");
  await expect(vis(page.getByLabel("Order number (optional)"))).toHaveValue("KO-100001");
});

test("checks the fields first, then emails the message to the shop; replies go to the customer", async ({ page }) => {
  const before = (await sentEmails()).length;
  await page.goto("/contact?topic=return");
  const send = page.getByRole("button", { name: "Send message" });
  await expect(send).toBeEnabled({ timeout: 30_000 }); // the Turnstile testing widget has passed

  // Nothing filled in: each problem is shown, nothing is sent.
  await send.click();
  await expect(page.getByText("Enter your name.")).toBeVisible();
  await expect(page.getByText("Give us a phone number or an email so we can reply.")).toBeVisible();
  await expect(page.getByText(/Tell us a little more/)).toBeVisible();

  await page.getByLabel("Your name").fill("Ayesha Khan");
  await page.getByLabel("Email").fill("ayesha@example.com");
  // An email answers "how can we reply?": the message under the phone box goes too.
  await expect(page.getByText("Give us a phone number or an email so we can reply.")).toBeHidden();
  await page.getByLabel("Order number (optional)").fill("KO-100001");
  await page.getByLabel("Message").fill("The pair is a size too small.\nCan I swap it for EU 33?");
  await send.click();
  await expect(page.getByRole("heading", { name: "Thanks, Ayesha. We've got your message." })).toBeVisible();

  const mails = (await sentEmails()).slice(before);
  expect(mails).toHaveLength(1);
  expect(mails[0]).toMatchObject({
    to: ["owner@test.invalid"],
    subject: "Return or refund (KO-100001) from Ayesha Khan",
    reply_to: "ayesha@example.com",
  });
  expect(mails[0].text).toContain("Can I swap it for EU 33?");
  expect(mails[0].idempotency_key).toMatch(/^contact-/);
});

test("a bot that fills in the hidden field is told it worked, and nothing is sent", async ({ page }) => {
  const before = (await sentEmails()).length;
  await page.goto("/contact?topic=other");
  await expect(page.getByRole("button", { name: "Send message" })).toBeEnabled({ timeout: 30_000 });
  await page.getByLabel("Your name").fill("Spam Bot");
  await page.getByLabel("Phone or WhatsApp").fill("0300 1234567");
  await page.getByLabel("Message").fill("Buy followers now, cheap!!!");
  await page.locator('input[tabindex="-1"]').fill("https://spam.example");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect(page.getByText("Message sent")).toBeVisible();
  await new Promise((r) => setTimeout(r, 1000));
  expect((await sentEmails()).length).toBe(before);
});
