import { cleanText, normalizePakistanMobile } from "@/lib/checkout/input";

/*
 * The contact form (app/contact): topics, checks and the email it becomes.
 * Shared by the browser (instant messages) and the server (the real check).
 */

export const CONTACT_TOPICS = {
  order: "Help with an order",
  return: "Return or refund",
  exchange: "Exchange or size problem",
  complaint: "Complaint",
  other: "Something else",
} as const;

export type ContactTopic = keyof typeof CONTACT_TOPICS;

export const CONTACT_LIMITS = {
  name: { min: 2, max: 80 },
  email: { max: 254 },
  order: { max: 30 },
  message: { min: 10, max: 3000 },
} as const;

export type ContactInput = {
  topic: string;
  name: string;
  phone: string;
  email: string;
  order: string;
  message: string;
};

export type ContactMessage = {
  topic: ContactTopic;
  name: string;
  /** E.164, or null. */
  phone: string | null;
  email: string | null;
  order: string | null;
  message: string;
};

export type ContactErrors = Partial<Record<keyof ContactInput, string>>;

export const isContactTopic = (value: unknown): value is ContactTopic =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(CONTACT_TOPICS, value);

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
// Control characters other than tab and line breaks.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const ORDER = /^[A-Za-z0-9-]{1,30}$/;

export function validateContact(input: Partial<ContactInput>):
  | { ok: true; message: ContactMessage }
  | { ok: false; errors: ContactErrors } {
  const errors: ContactErrors = {};
  const raw = (field: keyof ContactInput) => (typeof input[field] === "string" ? (input[field] as string) : "");

  const topic = raw("topic");
  if (!isContactTopic(topic)) errors.topic = "Choose what it's about.";

  const name = cleanText(raw("name"));
  if (CONTROL.test(raw("name"))) errors.name = "Remove any unusual characters.";
  else if (name.length < CONTACT_LIMITS.name.min) errors.name = "Enter your name.";
  else if (name.length > CONTACT_LIMITS.name.max) errors.name = `Keep this under ${CONTACT_LIMITS.name.max} characters.`;

  const phoneText = raw("phone").trim();
  const phone = phoneText ? normalizePakistanMobile(phoneText) : null;
  if (phoneText && !phone) errors.phone = "Enter a Pakistani mobile number, e.g. 0300 1234567.";

  const email = raw("email").trim();
  if (email && (email.length > CONTACT_LIMITS.email.max || !EMAIL.test(email))) errors.email = "Enter a valid email address.";

  if (!phoneText && !email) {
    errors.phone ??= "Give us a phone number or an email so we can reply.";
  }

  const order = raw("order").trim().toUpperCase();
  if (order && !ORDER.test(order)) errors.order = "Order numbers look like KO-100001.";

  // Line breaks are kept in the message; other spacing is tidied.
  const message = raw("message").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (CONTROL.test(raw("message"))) errors.message = "Remove any unusual characters.";
  else if (message.length < CONTACT_LIMITS.message.min) errors.message = "Tell us a little more (at least 10 characters).";
  else if (message.length > CONTACT_LIMITS.message.max) errors.message = `Keep this under ${CONTACT_LIMITS.message.max} characters.`;

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    message: { topic: topic as ContactTopic, name, phone, email: email || null, order: order || null, message },
  };
}

/** The owner's email for a contact message: plain text; replying answers the customer when they gave an email. */
export function contactEmail(m: ContactMessage, sentAt: string): { subject: string; text: string; replyTo?: string } {
  const text = [
    `${CONTACT_TOPICS[m.topic]}${m.order ? ` (order ${m.order})` : ""}`,
    `Sent ${sentAt} (Pakistan time) from the contact form.`,
    "",
    `Name: ${m.name}`,
    `Phone: ${m.phone ?? "not given"}`,
    `Email: ${m.email ?? "not given"}`,
    ...(m.order ? [`Order: ${m.order}`] : []),
    "",
    "Message:",
    m.message,
    "",
    m.email ? "Reply to this email to answer them." : "They gave no email: reply by phone or WhatsApp.",
  ].join("\n");
  return {
    subject: `${CONTACT_TOPICS[m.topic]}${m.order ? ` (${m.order})` : ""} from ${m.name}`,
    text,
    ...(m.email ? { replyTo: m.email } : {}),
  };
}
