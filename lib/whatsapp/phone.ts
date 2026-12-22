/*
 * WhatsApp numbers. Meta identifies senders by "wa_id": digits with the
 * country code and no "+". The database stores E.164 ("+92...").
 */

const WA_ID = /^[1-9]\d{7,14}$/;

/** Meta's wa_id → E.164, or null. */
export function fromWaId(value: unknown): string | null {
  return typeof value === "string" && WA_ID.test(value) ? `+${value}` : null;
}

/** E.164 → the digits Meta expects in "to". */
export function toWaId(phone: string): string {
  return phone.replace(/^\+/, "");
}

/** For staff screens and alerts: the last 3–4 digits only, e.g. "•••4567". */
export function phoneEnding(phone: string | null | undefined, digits = 4): string {
  const clean = (phone ?? "").replace(/\D/g, "");
  return clean.length > digits ? `•••${clean.slice(-digits)}` : "•••";
}

/** "+92 3•• ••• 4567" style masking for lists. */
export function maskPhone(phone: string | null | undefined): string {
  const clean = (phone ?? "").replace(/\D/g, "");
  if (clean.length < 8) return "•••";
  return `+${clean.slice(0, 2)} ${clean.slice(2, 3)}•• ••• ${clean.slice(-4)}`;
}

/** First letter of a name, e.g. "A." (alerts never carry the full name). */
export function nameInitial(name: string | null | undefined): string {
  const letter = (name ?? "").trim().match(/\p{L}/u)?.[0];
  return letter ? `${letter.toUpperCase()}.` : "—";
}
