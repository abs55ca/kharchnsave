import { describe, expect, it } from "vitest";
import { contactEmail, isContactTopic, validateContact, type ContactInput } from "./input";

const input = (over: Partial<ContactInput> = {}): ContactInput => ({
  topic: "return",
  name: "  Ayesha   Khan ",
  phone: "0300 1234567",
  email: "",
  order: "ko-100001",
  message: "The shoes are a size too small.\r\n\r\n\r\nCan I swap them?",
  ...over,
});

describe("validateContact", () => {
  it("tidies a good message: name, phone, order number, line breaks kept", () => {
    expect(validateContact(input())).toEqual({
      ok: true,
      message: { topic: "return", name: "Ayesha Khan", phone: "+923001234567", email: null, order: "KO-100001", message: "The shoes are a size too small.\n\nCan I swap them?" },
    });
  });

  it("needs a way to reply: a phone number or an email", () => {
    const r = validateContact(input({ phone: "", email: "" }));
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.phone).toMatch(/phone number or an email/);
    expect(validateContact(input({ phone: "", email: "ayesha@example.com" })).ok).toBe(true);
  });

  it("refuses bad fields, one message each", () => {
    const r = validateContact({ topic: "refunds", name: "A", phone: "12345", email: "not-an-email", order: "KO 1/2", message: "short" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(["email", "message", "name", "order", "phone", "topic"]);
    expect(validateContact(input({ message: "x".repeat(3001) })).ok).toBe(false);
    expect(validateContact(input({ name: "Ayesha\u0007" })).ok).toBe(false);
  });

  it("knows its topics", () => {
    expect(isContactTopic("complaint")).toBe(true);
    expect(isContactTopic("toString")).toBe(false);
  });
});

describe("contactEmail", () => {
  it("says what it's about and how to reply; replies go to the customer when they gave an email", () => {
    const withEmail = validateContact(input({ email: "ayesha@example.com" }));
    if (!withEmail.ok) throw new Error("invalid");
    const mail = contactEmail(withEmail.message, "25 Nov 2026, 3:00 pm");
    expect(mail.subject).toBe("Return or refund (KO-100001) from Ayesha Khan");
    expect(mail.replyTo).toBe("ayesha@example.com");
    expect(mail.text).toContain("Phone: +923001234567");
    expect(mail.text).toContain("Can I swap them?");
    const noEmail = validateContact(input());
    if (!noEmail.ok) throw new Error("invalid");
    const phoneOnly = contactEmail(noEmail.message, "now");
    expect(phoneOnly.replyTo).toBeUndefined();
    expect(phoneOnly.text).toContain("reply by phone or WhatsApp");
  });
});
