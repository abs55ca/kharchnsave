/*
 * WhatsApp numbers. Meta identifies senders by "wa_id": digits with the
 * country code and no "+". The database stores E.164 ("+92...").
 *
 * People with a WhatsApp username can hide their number. Meta then gives
 * only a business-scoped user ID (BSUID), e.g. "US.13491208655302741918":
 * a country code, a dot and up to 128 letters and digits (a "parent" BSUID
 * has one more part, "US.ENT.…"). A conversation is keyed by the phone
 * number when known, otherwise by the BSUID ("an address" below).
 */

const WA_ID = /^[1-9]\d{7,14}$/;
const E164 = /^\+[1-9]\d{7,14}$/;
const USER_ID = /^[A-Z]{2}(\.[A-Z]{2,8})?\.[A-Za-z0-9]{1,128}$/;

/** Meta's wa_id → E.164, or null. */
export function fromWaId(value: unknown): string | null {
  return typeof value === "string" && WA_ID.test(value) ? `+${value}` : null;
}

/** Meta's business-scoped user ID, used as is (never shortened or changed), or null. */
export function fromUserId(value: unknown): string | null {
  return typeof value === "string" && USER_ID.test(value) ? value : null;
}

/** A conversation whose phone number is hidden (keyed by the BSUID). */
export const isUserId = (address: string | null | undefined): boolean => typeof address === "string" && USER_ID.test(address);

/** A conversation: a phone number in E.164 or a BSUID. */
export const isChatAddress = (value: string | null | undefined): value is string =>
  typeof value === "string" && (E164.test(value) || USER_ID.test(value));

type Chat = { phone: string; profile_name?: string | null; username?: string | null };

/** The inbox's name for a conversation: the profile name, else the username, else the number. */
export function chatName(c: Chat): string {
  if (c.profile_name) return c.profile_name;
  if (isUserId(c.phone)) return c.username ? `@${c.username}` : "WhatsApp user";
  return c.phone;
}

/** The line under the name: the number, or "number hidden" (with the username when the name is shown above it). */
export function chatDetail(c: Chat): string {
  if (!isUserId(c.phone)) return c.phone;
  return c.profile_name && c.username ? `@${c.username} · number hidden` : "number hidden";
}

/** For staff screens and notes: a masked number, or that the number is hidden. */
export function addressLabel(address: string | null | undefined): string {
  return isUserId(address) ? "number hidden" : maskPhone(address);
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
