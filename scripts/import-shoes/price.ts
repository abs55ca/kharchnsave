import { randomUUID } from "node:crypto";

/*
 * Prices imported pairs with the shop's own score pricing (README, "Score
 * pricing and sales"): each pair goes on AUTOMATIC pricing in one pricing
 * group with its file name's percentage as its score, so
 *
 *   price = floor(group maximum × score / 100), then the price ending
 *           (default Rs. …95), then the per-product price spread.
 *
 * The database works every price out: one preview of all the pairs, shown
 * before anything changes, then one apply with that preview's token. If
 * anything changed in between, nothing is applied. The pairs stay drafts.
 */

export type Group = { id: string; name: string; max_price_paisa: number };

export type PricingBackend = {
  groups(): Promise<Group[]>;
  createGroup(requestId: string, name: string, maxPaisa: number): Promise<{ result: string; id?: string }>;
  preview(items: unknown[]): Promise<{ lines: PlanLine[]; token: string }>;
  apply(requestId: string, items: unknown[], token: string): Promise<{ result: string; applied?: number }>;
};

export type PlanLine = {
  product_id: string;
  action: "apply" | "skip" | "unchanged";
  reason?: string | null;
  to?: { price_paisa?: number | null; score?: number | null } | null;
};

export class PricingStopped extends Error {}

/** The named group (any capitalisation); created with `maxPaisa` only if it doesn't exist and a maximum was given. */
export async function resolveGroup(b: PricingBackend, name: string, maxPaisa: number | null, log: (s: string) => void): Promise<Group> {
  const find = async () => (await b.groups()).find((g) => g.name.trim().toLowerCase() === name.trim().toLowerCase());
  const existing = await find();
  if (existing) {
    if (maxPaisa !== null && existing.max_price_paisa !== maxPaisa) {
      throw new PricingStopped(`The pricing group "${existing.name}" has a maximum of Rs. ${existing.max_price_paisa / 100}, not Rs. ${maxPaisa / 100}. Change it on the Pricing page, or leave out --group-max to use it as it is.`);
    }
    return existing;
  }
  if (maxPaisa === null) {
    const names = (await b.groups()).map((g) => `"${g.name}" (max Rs. ${g.max_price_paisa / 100})`);
    throw new PricingStopped(`There is no pricing group "${name}". Existing groups: ${names.join(", ") || "none"}. Add --group-max <rupees> to create it.`);
  }
  const created = await b.createGroup(randomUUID(), name.trim(), maxPaisa);
  if (created.result === "created" && created.id) {
    log(`Created the pricing group "${name.trim()}" (max Rs. ${maxPaisa / 100}).`);
    return { id: created.id, name: name.trim(), max_price_paisa: maxPaisa };
  }
  const again = await find();
  if (!again) throw new PricingStopped(`Couldn't create the pricing group "${name}" (${created.result}).`);
  return again;
}

export type PriceRow = { productId: string; score: number; action: string; pricePaisa: number | null; reason: string | null };

/**
 * The database's preview for the pairs. Pairs it would skip (with its reason)
 * are listed and left out, and the rest previewed again, so the token covers
 * exactly the items that will be applied.
 */
export async function previewPrices(b: PricingBackend, pairs: { productId: string; score: number }[], groupId: string) {
  const item = (p: { productId: string; score: number }) => ({ product_id: p.productId, mode: "auto", group_id: groupId, score: p.score });
  const reasons = new Map<string, string>();
  let keep = pairs;
  for (let round = 0; ; round++) {
    const items = keep.map(item);
    const plan = items.length ? await b.preview(items) : { lines: [], token: "" };
    const byId = new Map(plan.lines.map((l) => [l.product_id, l]));
    for (const l of plan.lines) if (l.action === "skip") reasons.set(l.product_id, l.reason ?? "no reason given");
    const next = keep.filter((p) => byId.get(p.productId) && byId.get(p.productId)!.action !== "skip");
    if (next.length === keep.length || round === 2) {
      const rows: PriceRow[] = pairs.map((p) => {
        const line = byId.get(p.productId);
        const skipped = !line || line.action === "skip";
        return {
          productId: p.productId,
          score: p.score,
          action: skipped ? "skip" : line.action,
          pricePaisa: skipped ? null : (line.to?.price_paisa ?? null),
          reason: skipped ? (reasons.get(p.productId) ?? "missing from the preview") : null,
        };
      });
      return { rows, items, token: plan.token };
    }
    keep = next;
  }
}

export async function applyPrices(b: PricingBackend, items: unknown[], token: string) {
  const answer = await b.apply(randomUUID(), items, token);
  if (answer.result === "stale") throw new PricingStopped("Something changed since the preview (a price, a product or a setting), so no price was applied. Run the import again to see a new preview.");
  if (answer.result !== "applied") throw new PricingStopped(`Unexpected answer from the pricing apply: ${answer.result}`);
  return answer.applied ?? 0;
}
