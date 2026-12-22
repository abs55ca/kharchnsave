import { describe, expect, it } from "vitest";
import { draftCheckoutKey, metaSignature, secretsMatch, tokenHash, verifyMetaSignature } from "./signature";
import { parseWebhook } from "./webhook";
import { IDS, samplePayload } from "./fixtures";

describe("webhook signature", () => {
  const secret = "test-app-secret";
  const body = JSON.stringify(samplePayload());

  it("accepts Meta's HMAC of the raw body, compared in constant time", () => {
    expect(verifyMetaSignature(body, metaSignature(body, secret), secret)).toBe(true);
  });

  it("refuses a missing, malformed or wrong signature, or a changed body", () => {
    expect(verifyMetaSignature(body, null, secret)).toBe(false);
    expect(verifyMetaSignature(body, "sha1=abc", secret)).toBe(false);
    expect(verifyMetaSignature(body, metaSignature(body, "other"), secret)).toBe(false);
    expect(verifyMetaSignature(`${body} `, metaSignature(body, secret), secret)).toBe(false);
    // Re-serialised JSON is a different body: the raw text must be used.
    const reserialised = JSON.stringify(JSON.parse(body), null, 1);
    expect(verifyMetaSignature(reserialised, metaSignature(body, secret), secret)).toBe(false);
  });

  it("secrets compare without leaking length", () => {
    expect(secretsMatch("abc", "abc")).toBe(true);
    expect(secretsMatch("abc", "abcd")).toBe(false);
    expect(secretsMatch(null, "abc")).toBe(false);
  });

  it("an accepted draft always gets the same 43-character checkout key", () => {
    const a = draftCheckoutKey("w".repeat(40), "token:abc");
    expect(a.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(draftCheckoutKey("w".repeat(40), "token:abc")).toEqual(a);
    expect(draftCheckoutKey("w".repeat(40), "token:abd").key).not.toBe(a.key);
    expect(tokenHash("x")).toHaveLength(32);
  });
});

describe("parseWebhook", () => {
  it("reads text, button replies, template quick replies and statuses", () => {
    const parsed = parseWebhook(
      samplePayload({
        messages: [
          { from: "923001234567", id: "wamid.A", timestamp: "1766300000", type: "text", text: { body: "KO-100123 status?" } },
          { from: "923001234567", id: "wamid.B", timestamp: "1766300001", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "c:tok", title: "Confirm order" } } },
          { from: "923001234567", id: "wamid.C", timestamp: "1766300002", type: "button", button: { payload: "h", text: "Talk to us" } },
          { from: "923001234567", id: "wamid.D", timestamp: "1766300003", type: "image", image: { id: "1" } },
        ],
        statuses: [
          { id: "wamid.OUT", status: "delivered", timestamp: "1766300004", recipient_id: "923001234567" },
          { id: "wamid.OUT2", status: "failed", timestamp: "1766300005", errors: [{ code: 131026, title: "x" }] },
          { id: "wamid.OUT3", status: "deleted" },
        ],
      }),
      IDS,
    );
    expect(parsed.messages).toEqual([
      { id: "wamid.A", from: "+923001234567", profileName: "Test Customer", sentAt: new Date(1766300000 * 1000).toISOString(), kind: "text", text: "KO-100123 status?", payload: null },
      expect.objectContaining({ id: "wamid.B", kind: "button", payload: "c:tok", text: "Confirm order" }),
      expect.objectContaining({ id: "wamid.C", kind: "button", payload: "h" }),
      expect.objectContaining({ id: "wamid.D", kind: "other", text: null }),
    ]);
    expect(parsed.statuses).toEqual([
      { id: "wamid.OUT", status: "delivered", at: new Date(1766300004 * 1000).toISOString(), errorCode: null },
      { id: "wamid.OUT2", status: "failed", at: new Date(1766300005 * 1000).toISOString(), errorCode: "131026" },
    ]);
    expect(parsed.ignored).toBe(1);
  });

  it("ignores other business accounts, other numbers and other objects", () => {
    const msg = [{ from: "923001234567", id: "wamid.X", type: "text", text: { body: "hi" } }];
    expect(parseWebhook(samplePayload({ waba: "999", messages: msg }), IDS).messages).toEqual([]);
    expect(parseWebhook(samplePayload({ phoneId: "999", messages: msg }), IDS).messages).toEqual([]);
    expect(parseWebhook({ object: "page", entry: [] }, IDS)).toEqual({ messages: [], statuses: [], ignored: 1, withoutPhone: 0 });
    expect(parseWebhook(null, IDS).messages).toEqual([]);
  });

  it("doesn't answer senders without a phone number (WhatsApp usernames), but counts them", () => {
    const parsed = parseWebhook(samplePayload({ messages: [
      { from: "+92abc", id: "wamid.Y", type: "text", text: { body: "x" } },
      // A business-scoped user ID in place of the number (synthetic).
      { from: "PK.1a2b3c4d5e6f", user_id: "PK.1a2b3c4d5e6f", id: "wamid.Z", type: "text", text: { body: "KO-100123" } },
    ] }), IDS);
    expect(parsed.messages).toEqual([]);
    expect(parsed.withoutPhone).toBe(2);
  });
});
