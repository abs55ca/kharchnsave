/*
 * Click-to-chat links (https://wa.me/<digits>?text=...), shared by every
 * page that offers WhatsApp. Safe in the browser: only the shop's PUBLIC
 * number is used, and a draft never contains anything private (no order
 * link, address, phone, name or key): just what the shopper can already see.
 * Never opened automatically; the shopper taps the link.
 */

const DIGITS = /^[1-9]\d{9,14}$/;

/** The link, or null when the number isn't a valid international number. */
export function whatsappLink(digits: string | null | undefined, text?: string): string | null {
  const clean = digits?.replace(/^\+/, "");
  if (!clean || !DIGITS.test(clean)) return null;
  const message = text?.replace(/\s+\n/g, "\n").trim();
  // encodeURIComponent encodes UTF-8 once (spaces as %20, never "+").
  return message ? `https://wa.me/${clean}?text=${encodeURIComponent(message)}` : `https://wa.me/${clean}`;
}

/** A public order reference, e.g. KO-100123; anything else gives null. */
export function orderReference(value: string | null | undefined): string | null {
  const match = /^KO-?(\d{4,12})$/i.exec(value?.trim() ?? "");
  return match ? `KO-${match[1]}` : null;
}

export function trackingDraft(reference: string): string {
  const ref = orderReference(reference);
  return ref
    ? `Assalam-o-Alaikum! Mere order #${ref} ka status bata dein. Shukriya.`
    : "Assalam-o-Alaikum! Mere order ka status bata dein. Shukriya.";
}

export type PairDraft = {
  name: string;
  sizeEu: number | string | null;
  condition: string | null;
  sku: string | null;
  url: string;
};

const oneLine = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 120);

/** "Ask about this pair": name, EU size, condition, SKU and the product's public page. */
export function pairQuestionDraft(p: PairDraft): string {
  const parts = [
    oneLine(p.name),
    p.sizeEu !== null && p.sizeEu !== "" ? `EU ${p.sizeEu}` : null,
    p.condition ? oneLine(p.condition) : null,
    p.sku ? `SKU ${oneLine(p.sku)}` : null,
  ].filter(Boolean);
  return `Assalam-o-Alaikum! Is ${parts.join(", ")} available? ${p.url}`;
}

/** "Order on WhatsApp". */
export function pairOrderDraft(p: PairDraft): string {
  const parts = [
    oneLine(p.name),
    p.sizeEu !== null && p.sizeEu !== "" ? `EU ${p.sizeEu}` : null,
    p.condition ? oneLine(p.condition) : null,
    p.sku ? `SKU ${oneLine(p.sku)}` : null,
  ].filter(Boolean);
  return `Assalam-o-Alaikum! Mujhe yeh order karna hai: ${parts.join(", ")}. ${p.url}`;
}

export const HELP_DRAFTS = {
  talk: "Assalam-o-Alaikum! Mujhe Kharch n Save se baat karni hai.",
  track: "Assalam-o-Alaikum! Mujhe apna order track karna hai. Order number: ",
  order: "Assalam-o-Alaikum! Mujhe order dena hai.",
} as const;
