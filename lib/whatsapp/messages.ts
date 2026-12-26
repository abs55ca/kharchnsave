import { formatPrice } from "@/lib/format";
import { nameInitial, phoneEnding } from "./phone";

/*
 * What Kharch n Save says on WhatsApp, in Roman Urdu for customers and plain
 * English for staff. Pure functions of the order as the database returns it
 * (private.whatsapp_order_context), so every message is built from the state
 * at the moment of sending. Customer messages never contain the address, the
 * full phone number or the private order link.
 */

export type OrderStatus =
  | "awaiting_confirmation"
  | "confirmed"
  | "dispatched"
  | "delivery_failed"
  | "delivered"
  | "returned"
  | "cancelled";

export type OrderContext = {
  id: string;
  order_number: string;
  version: number;
  status: OrderStatus;
  payment_status: string;
  source: "website" | "whatsapp";
  created_at: string;
  hold_expires_at: string | null;
  customer_name: string;
  customer_phone: string;
  city: string;
  courier: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  cancel_reason: string | null;
  subtotal_paisa: number;
  discount_paisa: number;
  delivery_paisa: number;
  total_paisa: number;
  items: {
    name: string;
    brand: string;
    sku: string;
    size_eu: number;
    item_status: "new" | "preloved";
    condition: string;
    quantity: number;
    unit_price_paisa: number;
    line_total_paisa: number;
  }[];
  whatsapp_updates: boolean | null;
  proactive_allowed: boolean;
  confirm_prompted_at: string | null;
};

export type Button = { id: string; title: string };

/** A message to send: free-form (inside the 24-hour window) or its approved template. */
export type Composed = {
  text: string;
  buttons?: Button[];
};

export const money = (paisa: number) => formatPrice(paisa / 100);

const firstName = (name: string) => name.trim().split(/\s+/)[0]?.slice(0, 30) || "";

/** Button ids (payloads) the inbound handler understands. Titles: 20 characters at most. */
export const BUTTONS = {
  confirm: (token: string): Button => ({ id: `c:${token}`, title: "Confirm order" }),
  change: (): Button => ({ id: "x", title: "Request change" }),
  talk: (): Button => ({ id: "h", title: "Talk to us" }),
  track: (): Button => ({ id: "t", title: "Track my order" }),
  order: (): Button => ({ id: "o", title: "Place an order" }),
  accept: (token: string): Button => ({ id: `a:${token}`, title: "Accept quote" }),
  changeQuote: (): Button => ({ id: "x", title: "Change something" }),
} as const;

export function itemLine(i: OrderContext["items"][number]): string {
  const brand = i.brand && i.brand.trim().toLowerCase() !== "unbranded" && !i.name.toLowerCase().startsWith(i.brand.toLowerCase()) ? `${i.brand} ` : "";
  const condition = i.item_status === "preloved" ? "pre-loved" : "new";
  return `${i.quantity} × ${brand}${i.name}, EU ${i.size_eu} (${condition}): ${money(i.line_total_paisa)}`;
}

function totals(o: Pick<OrderContext, "subtotal_paisa" | "discount_paisa" | "delivery_paisa" | "total_paisa">): string[] {
  return [
    ...(o.discount_paisa > 0 ? [`Discount: −${money(o.discount_paisa)}`] : []),
    `Delivery: ${o.delivery_paisa > 0 ? money(o.delivery_paisa) : "Free"}`,
    `Total (cash on delivery): ${money(o.total_paisa)}`,
  ];
}

// ---------------------------------------------------------------------------
// Staff
// ---------------------------------------------------------------------------

export function adminOrderUrl(origin: string, orderId: string) {
  return `${origin}/admin/orders/${orderId}`;
}

function staffStatus(status: OrderStatus): string {
  const label = status.replaceAll("_", " ");
  return label[0].toUpperCase() + label.slice(1);
}

export function websiteReceipt(o: OrderContext): string {
  return [
    `Assalam-o-Alaikum! Aap ka Kharch n Save order #${o.order_number} confirm ho gaya hai.`,
    `Total (cash on delivery): ${money(o.total_paisa)}`,
    "Order track karne ke liye isi chat mein apna order number bhejein. Shukriya!",
  ].join("\n");
}

/** The owner's alert. Name initial, city and phone ending only; the link needs an admin sign-in. */
export function ownerAlert(o: OrderContext, origin: string): Composed {
  const units = o.items.reduce((n, i) => n + i.quantity, 0);
  return {
    text: [
      `New COD order #${o.order_number} · ${o.source === "whatsapp" ? "WhatsApp" : "Website"}`,
      `${nameInitial(o.customer_name)} · ${o.city} · ${phoneEnding(o.customer_phone)}`,
      "",
      `Items (${units})`,
      ...o.items.map(itemLine),
      "",
      ...totals(o),
      "",
      staffStatus(o.status),
      `Open order: ${adminOrderUrl(origin, o.id)}`,
    ].join("\n"),
  };
}

/** Template parameters for WHATSAPP_TEMPLATE_OWNER_ALERT ({{1}}…{{6}}; URL button suffix = order id). */
export function ownerAlertParams(o: OrderContext): string[] {
  const units = o.items.reduce((n, i) => n + i.quantity, 0);
  const items = o.items.map((i) => `${i.quantity}× ${i.name} EU ${i.size_eu}`).join("; ");
  return [
    o.order_number,
    o.source === "whatsapp" ? "WhatsApp" : "Website",
    `${nameInitial(o.customer_name)} · ${o.city} · ${phoneEnding(o.customer_phone)}`,
    `${units} item${units === 1 ? "" : "s"}: ${items}`,
    money(o.total_paisa),
    staffStatus(o.status),
  ].map(templateParam);
}

/** Template parameters may not contain new lines, tabs or more than 4 spaces in a row. */
export function templateParam(value: string): string {
  const flat = value.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim();
  return (flat || "—").slice(0, 900);
}

// ---------------------------------------------------------------------------
// Customers (Roman Urdu)
// ---------------------------------------------------------------------------

export const COPY = {
  notVerified:
    "Maaf kijiye, hum is number se yeh order verify nahi kar sake. Order number (jaise KO-123456) usi WhatsApp number se bhejein jo order mein diya tha, ya \"Talk to us\" dabayein.",
  rateLimited: "Bohat zyada koshishen ho gayi hain. Thori der baad dobara try karein, ya \"Talk to us\" dabayein.",
  askReference: "Apna order number bhejein (jaise KO-123456). Yeh aap ki order confirmation par likha hai.",
  placeOrder:
    "Zaroor! Jo joota pasand hai uska link ya SKU aur apna EU size bhejein. Hum availability check kar ke aap ko poori qeemat ke saath quote bhejenge.",
  handoff: "Shukriya! Hamari team jald aap se yahin baat karegi.",
  menu: "Assalam-o-Alaikum! Kharch n Save mein khush aamdeed. Hum aap ki kya madad kar sakte hain?",
  stopped:
    "Aap ko ab Kharch n Save se order updates WhatsApp par nahi aayenge. Dobara shuru karne ke liye START likhein.",
  restarted: "Shukriya! Ab aap ko apne orders ke updates WhatsApp par milenge. Band karne ke liye STOP likhein.",
  confirmStale:
    "Yeh button purana ho gaya hai kyun ke order mein tabdeeli hui hai. Apna order number bhejein, hum taaza status bhej dete hain.",
  confirmNotAllowed: "Yeh order ab confirm nahi ho sakta. Madad ke liye \"Talk to us\" dabayein.",
  confirmInvalid: "Yeh button ab kaam nahi karta. Apna order number bhejein ya \"Talk to us\" dabayein.",
  quoteStale: "Yeh quote ab purana ho gaya hai. Hum aap ko naya quote bhejenge.",
  quoteChanged:
    "Maaf kijiye, quote ke baad qeemat ya availability badal gayi hai, is liye order nahi bana. Hum aap ko naya quote bhejenge.",
  quoteProblem: "Order abhi nahi ban saka. Hamari team jald aap se baat karegi.",
  // The number is hidden (WhatsApp username): an order can't be matched, so a person helps.
  hiddenNumberOrder:
    "Shukriya! Aap ka WhatsApp number hamein nazar nahi aata, is liye hum yahan order ki tafseel nahi bata sakte. Hamari team jald aap se yahin baat karegi.",
} as const;

/** The status answer for a verified sender. Never claims "out for delivery" (no verified same-day event exists). */
export function statusReply(o: OrderContext, confirmToken: string | null): Composed {
  const ref = `#${o.order_number}`;
  const total = money(o.total_paisa);
  switch (o.status) {
    case "awaiting_confirmation":
      return {
        text: `Aap ka order ${ref} (${total}, cash on delivery) mil gaya hai aur confirmation ka intezar hai. Kya hum isay confirm kar dein?`,
        buttons: [...(confirmToken ? [BUTTONS.confirm(confirmToken)] : []), BUTTONS.change(), BUTTONS.talk()],
      };
    case "confirmed":
      return {
        text: `Aap ka order ${ref} confirm ho chuka hai aur dispatch ki tayyari ho rahi hai. Tracking number abhi nahi aaya; dispatch hote hi bata denge.`,
        buttons: [BUTTONS.talk()],
      };
    case "dispatched":
      return { text: trackingText(o), buttons: [BUTTONS.talk()] };
    case "delivery_failed":
      return {
        text: `Aap ke order ${ref} ki delivery ki koshish kamyab nahi hui. Hamari team aap se rabta karegi.`,
        buttons: [BUTTONS.talk()],
      };
    case "delivered":
      return { text: `Aap ka order ${ref} deliver ho chuka hai. Shukriya! Koi masla ho to hamein batayein.`, buttons: [BUTTONS.talk()] };
    case "returned":
      return { text: `Aap ka order ${ref} wapas aa chuka hai. Koi sawal ho to hamein batayein.`, buttons: [BUTTONS.talk()] };
    case "cancelled":
      return o.cancel_reason === "hold_expired"
        ? { text: `Aap ka order ${ref} waqt par confirm na hone ki wajah se khatam ho gaya. Dobara order karna ho to hum madad kar sakte hain.`, buttons: [BUTTONS.order(), BUTTONS.talk()] }
        : { text: `Aap ka order ${ref} cancel ho chuka hai. Koi sawal ho to hamein batayein.`, buttons: [BUTTONS.talk()] };
  }
}

export function trackingText(o: Pick<OrderContext, "order_number" | "courier" | "tracking_number" | "tracking_url">): string {
  return [
    `Aap ka order #${o.order_number} ${o.courier ?? "courier"} ke zariye bhej diya gaya hai.`,
    ...(o.tracking_number ? [`Tracking ID: ${o.tracking_number}`] : []),
    ...(o.tracking_url ? [`Track karein: ${o.tracking_url}`] : []),
  ].join("\n");
}

/** WHATSAPP_TEMPLATE_DISPATCH: {{1}} reference, {{2}} courier, {{3}} tracking ID, {{4}} tracking link. */
export function dispatchParams(o: OrderContext): string[] {
  return [o.order_number, o.courier ?? "Courier", o.tracking_number ?? "—", o.tracking_url ?? "—"].map(templateParam);
}

/** The proactive confirmation request. */
export function confirmationRequest(o: OrderContext, token: string): Composed {
  const name = firstName(o.customer_name);
  return {
    text: [
      `Assalam-o-Alaikum${name ? ` ${name}` : ""}! Aap ka Kharch n Save order #${o.order_number} mil gaya hai.`,
      ...o.items.map(itemLine),
      `Total (cash on delivery): ${money(o.total_paisa)}`,
      "Kya hum isay confirm kar dein?",
    ].join("\n"),
    buttons: [BUTTONS.confirm(token), BUTTONS.change(), BUTTONS.talk()],
  };
}

/** WHATSAPP_TEMPLATE_CONFIRMATION: {{1}} first name, {{2}} reference, {{3}} total. Quick replies: Confirm, Request change, Talk to us. */
export function confirmationParams(o: OrderContext): string[] {
  return [firstName(o.customer_name) || "Customer", o.order_number, money(o.total_paisa)].map(templateParam);
}

export function confirmResult(result: string, o: Pick<OrderContext, "order_number"> | null): Composed {
  switch (result) {
    case "confirmed":
      return { text: `Shukriya! Aap ka order #${o?.order_number} confirm ho gaya hai. Dispatch hote hi tracking bhej denge.` };
    case "already":
      return { text: `Aap ka order #${o?.order_number} pehle hi confirm ho chuka hai. Shukriya!` };
    case "expired":
      return { text: `Maaf kijiye, order #${o?.order_number} ka waqt khatam ho gaya tha is liye yeh confirm nahi ho saka. Dobara order karne mein hum madad kar sakte hain.`, buttons: [BUTTONS.order(), BUTTONS.talk()] };
    case "stale":
      return { text: COPY.confirmStale };
    case "not_allowed":
      return { text: COPY.confirmNotAllowed, buttons: [BUTTONS.talk()] };
    default:
      return { text: COPY.confirmInvalid, buttons: [BUTTONS.talk()] };
  }
}

export function menu(): Composed {
  return { text: COPY.menu, buttons: [BUTTONS.track(), BUTTONS.order(), BUTTONS.talk()] };
}

// ---------------------------------------------------------------------------
// WhatsApp-assisted orders
// ---------------------------------------------------------------------------

export type DraftQuote = {
  lines: { sku: string; status: string; name: string | null; brand: string | null; size_eu: number | null; item_status: string | null; quantity: number; allowed_quantity: number; unit_price_paisa: number | null }[];
  subtotal_paisa: number;
  discount_paisa: number;
  delivery_paisa: number;
  total_paisa: number;
  delivery_status: string;
  exact: boolean;
  priced_lines?: { sku: string; quantity: number; unit_price_paisa: number }[];
};

export type DraftContext = {
  id: string;
  status: string;
  lines: { sku: string; quantity: number }[];
  /** phone: the delivery number staff entered, for a chat whose number is hidden. */
  customer: { name?: string | null; phone?: string | null; city?: string | null; address?: string | null; landmark?: string | null; note?: string | null };
  quote: DraftQuote | null;
  quote_version: number;
};

export function quoteMessage(d: DraftContext, token: string): Composed {
  const q = d.quote!;
  const lines = q.lines.map((l) => {
    const condition = l.item_status === "preloved" ? "pre-loved" : "new";
    return `${l.quantity} × ${l.name}, EU ${l.size_eu} (${condition}), SKU ${l.sku}: ${money((l.unit_price_paisa ?? 0) * l.quantity)}`;
  });
  return {
    text: [
      "Aap ka quote (abhi ki qeemat aur availability ke mutabiq):",
      ...lines,
      `Subtotal: ${money(q.subtotal_paisa)}`,
      `Delivery (${d.customer.city ?? "—"}): ${q.delivery_paisa > 0 ? money(q.delivery_paisa) : "Free"}`,
      `Total (cash on delivery): ${money(q.total_paisa)}`,
      "",
      `Delivery: ${[d.customer.name, d.customer.address, d.customer.city].filter(Boolean).join(", ")}`,
      "Order banane ke liye \"Accept quote\" dabayein. Order ke baad bhi hum confirm karenge.",
    ].join("\n"),
    buttons: [BUTTONS.accept(token), BUTTONS.changeQuote(), BUTTONS.talk()],
  };
}

export function placedFromWhatsApp(orderNumber: string): Composed {
  return {
    text: `Shukriya! Aap ka order #${orderNumber} ban gaya hai (cash on delivery). Hum jald confirm karenge. Status janne ke liye yahan order number bhej dein.`,
  };
}
