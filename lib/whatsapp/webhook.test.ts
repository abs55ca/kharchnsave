import { describe, expect, it } from "vitest";
import { draftCheckoutKey, metaSignature, secretsMatch, tokenHash, verifyMetaSignature } from "./signature";
import { parseWebhook } from "./webhook";
import { HIDDEN, IDS, samplePayload } from "./fixtures";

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
      {
        id: "wamid.A", from: "+923001234567", userId: null, username: null, profileName: "Test Customer",
        sentAt: new Date(1766300000 * 1000).toISOString(), kind: "text", text: "KO-100123 status?", payload: null,
      },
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
    expect(parseWebhook({ object: "page", entry: [] }, IDS)).toEqual({ messages: [], statuses: [], identityChanges: [], ignored: 1, unidentified: 0 });
    expect(parseWebhook(null, IDS).messages).toEqual([]);
  });

  it("a hidden number: the business-scoped user ID is the sender, with the profile name and username", () => {
    const parsed = parseWebhook(samplePayload({
      contacts: [{ profile: { name: "Hidden Test", username: "hidden.test" }, user_id: HIDDEN }],
      messages: [{ from_user_id: HIDDEN, id: "wamid.Z", timestamp: "1766300000", type: "text", text: { body: "KO-100123" } }],
    }), IDS);
    expect(parsed.messages).toEqual([{
      id: "wamid.Z", from: HIDDEN, userId: HIDDEN, username: "hidden.test", profileName: "Hidden Test",
      sentAt: new Date(1766300000 * 1000).toISOString(), kind: "text", text: "KO-100123", payload: null,
    }]);
    expect(parsed.unidentified).toBe(0);
  });

  it("both a number and a user ID: the number is the sender and the ID comes with it", () => {
    const parsed = parseWebhook(samplePayload({
      contacts: [{ profile: { name: "Test Customer", username: "test.customer" }, wa_id: "923001234567", user_id: HIDDEN }],
      messages: [{ from: "923001234567", from_user_id: HIDDEN, id: "wamid.B", type: "button", button: { payload: "h", text: "Talk to us" } }],
    }), IDS);
    expect(parsed.messages).toEqual([
      expect.objectContaining({ from: "+923001234567", userId: HIDDEN, username: "test.customer", profileName: "Test Customer", kind: "button", payload: "h" }),
    ]);
  });

  it("neither a valid number nor a valid user ID: counted, never stored", () => {
    const parsed = parseWebhook(samplePayload({ messages: [
      { from: "+92abc", id: "wamid.Y", type: "text", text: { body: "x" } },
      { from_user_id: "not an id", id: "wamid.W", type: "text", text: { body: "x" } },
      { from_user_id: "pk.lowercase1", id: "wamid.V", type: "text", text: { body: "x" } },
    ] }), IDS);
    expect(parsed.messages).toEqual([]);
    expect(parsed.unidentified).toBe(3);
  });

  it("a changed user ID is an identity change, not a customer message; other system messages are ignored", () => {
    const parsed = parseWebhook(samplePayload({ messages: [
      { from_user_id: "PK.9z9z9z9z", id: "wamid.S1", type: "system", system: { type: "user_changed_user_id", previous_user_id: HIDDEN, user_id: "PK.9z9z9z9z" } },
      { from: "923007654321", id: "wamid.S2", type: "system", system: { type: "user_changed_number", previous_user_id: HIDDEN, user_id: "PK.8y8y8y8y", wa_id: "923007654321" } },
      { from: "923001234567", id: "wamid.S3", type: "system", system: { type: "something_else" } },
    ] }), IDS);
    expect(parsed.messages).toEqual([]);
    expect(parsed.identityChanges).toEqual([
      { previousUserId: HIDDEN, userId: "PK.9z9z9z9z", phone: null },
      { previousUserId: HIDDEN, userId: "PK.8y8y8y8y", phone: "+923007654321" },
    ]);
    expect(parsed.ignored).toBe(1);
  });

  it("statuses for a hidden number (recipient_user_id, no recipient_id) are read like any other", () => {
    const parsed = parseWebhook(samplePayload({ statuses: [{ id: "wamid.OUT9", status: "read", timestamp: "1766300009", recipient_user_id: HIDDEN }] }), IDS);
    expect(parsed.statuses).toEqual([{ id: "wamid.OUT9", status: "read", at: new Date(1766300009 * 1000).toISOString(), errorCode: null }]);
  });
});
