import { describe, expect, it } from "vitest";
import { getWhatsAppConfig, parseDigits, publicWhatsApp } from "./config";
import { orderReference, pairOrderDraft, pairQuestionDraft, trackingDraft, whatsappLink } from "./links";
import { addressLabel, chatDetail, chatName, fromUserId, isChatAddress, isUserId, maskPhone, nameInitial, phoneEnding } from "./phone";
import { checkTrackingUrl } from "./tracking";

describe("whatsappLink", () => {
  it("uses digits without +, and encodes the UTF-8 text exactly once", () => {
    expect(whatsappLink("+923001234567", "Salam & shukriya? 100% — ٹھیک")).toBe(
      "https://wa.me/923001234567?text=Salam%20%26%20shukriya%3F%20100%25%20%E2%80%94%20%D9%B9%DA%BE%DB%8C%DA%A9",
    );
    // Decoding once gives the original text back (not double-encoded).
    const link = whatsappLink("923001234567", "a b+c/d#e")!;
    expect(decodeURIComponent(new URL(link).search.slice("?text=".length))).toBe("a b+c/d#e");
    expect(new URL(link).searchParams.get("text")).toBe("a b+c/d#e");
  });

  it("no text: the chat only; a bad number: no link at all", () => {
    expect(whatsappLink("923001234567")).toBe("https://wa.me/923001234567");
    for (const bad of [null, undefined, "", "0300-1234567", "12345", "92300123456789012", "javascript:alert(1)"]) {
      expect(whatsappLink(bad, "x"), String(bad)).toBeNull();
    }
  });
});

describe("drafts", () => {
  it("the tracking draft names only the public reference", () => {
    expect(trackingDraft("KO-100123")).toBe("Assalam-o-Alaikum! Mere order #KO-100123 ka status bata dein. Shukriya.");
    expect(trackingDraft("ko100123")).toContain("#KO-100123");
    // Anything that isn't a reference is left out (never a key or a URL).
    expect(trackingDraft("https://kharchnsave.pk/order#k=secret")).not.toMatch(/secret|http/);
  });

  it("order references are normalised and validated", () => {
    expect(orderReference(" KO-100123 ")).toBe("KO-100123");
    expect(orderReference("ko100123")).toBe("KO-100123");
    expect(orderReference("KO-12")).toBeNull();
    expect(orderReference("100123")).toBeNull();
  });

  it("pair drafts carry name, EU size, condition, SKU and the public URL", () => {
    const pair = { name: "Nike  Air\nMax", sizeEu: 42, condition: "Pre-loved, like new", sku: "KNS-1-42", url: "https://kharchnsave.pk/products/nike-air-max" };
    expect(pairQuestionDraft(pair)).toBe(
      "Assalam-o-Alaikum! Is Nike Air Max, EU 42, Pre-loved, like new, SKU KNS-1-42 available? https://kharchnsave.pk/products/nike-air-max",
    );
    expect(pairOrderDraft(pair)).toContain("Mujhe yeh order karna hai: Nike Air Max, EU 42");
    expect(pairQuestionDraft({ ...pair, sizeEu: null, sku: null })).toBe(
      "Assalam-o-Alaikum! Is Nike Air Max, Pre-loved, like new available? https://kharchnsave.pk/products/nike-air-max",
    );
  });
});

describe("phone masking", () => {
  it("shows endings and initials only", () => {
    expect(phoneEnding("+923001234567")).toBe("•••4567");
    expect(maskPhone("+923001234567")).toBe("+92 3•• ••• 4567");
    expect(nameInitial("  ayesha khan")).toBe("A.");
    expect(nameInitial("")).toBe("—");
  });
});

describe("hidden numbers (business-scoped user IDs)", () => {
  const ID = "US.13491208655302741918";

  it("recognises Meta's IDs exactly as given, and tells them apart from numbers", () => {
    expect(fromUserId(ID)).toBe(ID);
    expect(fromUserId("US.ENT.11815799212886844830")).toBe("US.ENT.11815799212886844830");
    for (const bad of ["13491208655302741918", "us.1349", "US.", "US.12 34", "US.1349;drop", `US.${"1".repeat(129)}`, 42, null]) {
      expect(fromUserId(bad), String(bad)).toBeNull();
    }
    expect(isUserId(ID)).toBe(true);
    expect(isUserId("+923001234567")).toBe(false);
    expect(isChatAddress(ID)).toBe(true);
    expect(isChatAddress("+923001234567")).toBe(true);
    expect(isChatAddress("923001234567")).toBe(false);
  });

  it("the inbox shows the profile name or username, with \"number hidden\"; numbers show as before", () => {
    expect(chatName({ phone: ID, profile_name: "Sana", username: "sana.k" })).toBe("Sana");
    expect(chatDetail({ phone: ID, profile_name: "Sana", username: "sana.k" })).toBe("@sana.k · number hidden");
    expect(chatName({ phone: ID, profile_name: null, username: "sana.k" })).toBe("@sana.k");
    expect(chatDetail({ phone: ID, profile_name: null, username: "sana.k" })).toBe("number hidden");
    expect(chatName({ phone: ID })).toBe("WhatsApp user");
    expect(chatName({ phone: "+923001234567", profile_name: null })).toBe("+923001234567");
    expect(chatName({ phone: "+923001234567", profile_name: "Ayesha" })).toBe("Ayesha");
    expect(chatDetail({ phone: "+923001234567", profile_name: "Ayesha", username: "ayesha" })).toBe("+923001234567");
    expect(addressLabel(ID)).toBe("number hidden");
    expect(addressLabel("+923001234567")).toBe("+92 3•• ••• 4567");
  });
});

describe("tracking links", () => {
  it("accepts https on known couriers (and their subdomains) only", () => {
    expect(checkTrackingUrl("https://www.tcsexpress.com/track/123")).toEqual({ ok: true, url: "https://www.tcsexpress.com/track/123" });
    expect(checkTrackingUrl("")).toEqual({ ok: true, url: null });
    for (const bad of [
      "http://www.tcsexpress.com/track/1",
      "https://tcsexpress.com.evil.example/track",
      "https://user:pw@tcsexpress.com/x",
      "https://tcsexpress.com:8443/x",
      "javascript:alert(1)",
      "https://example.com/track",
      "not a url",
    ]) {
      expect(checkTrackingUrl(bad).ok, bad).toBe(false);
    }
    expect(checkTrackingUrl("https://track.mycourier.pk/1", ["mycourier.pk"]).ok).toBe(true);
  });
});

describe("configuration", () => {
  it("everything is off by default, and dry run is on", () => {
    const c = getWhatsAppConfig({});
    expect(c).toMatchObject({ chatLinks: false, ownerAlerts: false, customerMessages: false, inbound: false, dryRun: true, provider: "mock" });
    expect(c.problems).toEqual([]);
    expect(publicWhatsApp(c)).toEqual({ chatDigits: null, customerUpdates: false });
  });

  it("reports what's missing by variable name, never values", () => {
    const c = getWhatsAppConfig({
      WHATSAPP_PROVIDER: "cloud",
      WHATSAPP_OWNER_ALERTS: "true",
      WHATSAPP_INBOUND: "true",
      WHATSAPP_CHAT_LINKS: "true",
      WHATSAPP_ACCESS_TOKEN: "secret-token-value",
    });
    expect(c.problems).toEqual([
      "SUPPORT_WHATSAPP",
      "WHATSAPP_WORKER_SECRET",
      "WHATSAPP_PHONE_NUMBER_ID",
      "WHATSAPP_APP_SECRET",
      "WHATSAPP_VERIFY_TOKEN",
      "WHATSAPP_WABA_ID",
      "WHATSAPP_TEST_RECIPIENTS (nothing is sent until it lists your test phones)",
      "WHATSAPP_STAFF_RECIPIENT",
    ]);
    expect(c.problems.join(" ")).not.toContain("secret-token-value");
  });

  it("the staff number must differ from the public business number", () => {
    const c = getWhatsAppConfig({ WHATSAPP_OWNER_ALERTS: "true", WHATSAPP_STAFF_RECIPIENT: "923001234567", SUPPORT_WHATSAPP: "+92 300 1234567", WHATSAPP_WORKER_SECRET: "x".repeat(40), WHATSAPP_ALLOW_ALL_RECIPIENTS: "true" });
    expect(c.problems).toEqual(["WHATSAPP_STAFF_RECIPIENT (must differ from the business number)"]);
  });

  it("allows staff to receive alerts at the support number when the API sender is separate", () => {
    const env = { WHATSAPP_OWNER_ALERTS: "true", SUPPORT_WHATSAPP: "923001234567", WHATSAPP_CHAT_LINKS: "true",
      WHATSAPP_STAFF_RECIPIENT: "923001234567", WHATSAPP_SENDER_NUMBER: "15550100123",
      WHATSAPP_WORKER_SECRET: "x".repeat(40), WHATSAPP_TEST_RECIPIENTS: "923001234567" };
    const c = getWhatsAppConfig(env);
    expect(c.problems).toEqual([]);
    expect(publicWhatsApp(c).chatDigits).toBe("923001234567");
    const invalid = getWhatsAppConfig({ ...env, WHATSAPP_SENDER_NUMBER: env.WHATSAPP_STAFF_RECIPIENT });
    expect(invalid.problems).toContain("WHATSAPP_STAFF_RECIPIENT (must differ from the business number)");
  });

  it("only a 127.0.0.1 stand-in can replace the Graph API", () => {
    expect(getWhatsAppConfig({ WHATSAPP_GRAPH_API_URL: "http://127.0.0.1:4010" }).graphBaseUrl).toBe("http://127.0.0.1:4010");
    expect(getWhatsAppConfig({ WHATSAPP_GRAPH_API_URL: "https://evil.example" }).graphBaseUrl).toBe("https://graph.facebook.com");
  });

  it("public chat digits only when chat links are on", () => {
    expect(parseDigits("+92 300-1234567")).toBe("923001234567");
    const c = getWhatsAppConfig({ WHATSAPP_CHAT_LINKS: "true", SUPPORT_WHATSAPP: "923001234567" });
    expect(publicWhatsApp(c).chatDigits).toBe("923001234567");
  });
});
