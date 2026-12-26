import { describe, expect, it } from "vitest";
import { confirmationParams, confirmationRequest, ownerAlert, ownerAlertParams, statusReply, templateParam, type OrderContext } from "./messages";
import { HIDDEN, sampleOrder } from "./fixtures";
import { classifyGraphError, cloudProvider, describe as describeMessage, graphBody, type OutboundMessage } from "./provider";

describe("owner alert", () => {
  it("has the reference, source, initial, city, phone ending, items, totals and the admin link; nothing else personal", () => {
    const text = ownerAlert(sampleOrder({ address: "House 9, Street 9" } as Partial<OrderContext>), "https://kharchnsave.pk").text;
    expect(text).toBe(
      [
        "New COD order #KO-100123 · Website",
        "A. · Lahore · •••4567",
        "",
        "Items (1)",
        "1 × Nike Air Max 90, EU 42 (pre-loved): Rs. 5,000",
        "",
        "Delivery: Rs. 300",
        "Total (cash on delivery): Rs. 5,300",
        "",
        "Awaiting confirmation",
        "Open order: https://kharchnsave.pk/admin/orders/6f1f0d5e-0000-4000-8000-000000000001",
      ].join("\n"),
    );
    expect(text).not.toMatch(/Ayesha|Khan|3001234567|House/);
  });

  it("template parameters are single-line and never empty", () => {
    const params = ownerAlertParams(sampleOrder({ source: "whatsapp" }));
    expect(params).toEqual(["KO-100123", "WhatsApp", "A. · Lahore · •••4567", "1 item: 1× Air Max 90 EU 42", "Rs. 5,300", "Awaiting confirmation"]);
    expect(templateParam("a\nb\t\tc     d")).toBe("a b c d");
    expect(templateParam("   ")).toBe("—");
  });
});

describe("customer replies (Roman Urdu)", () => {
  it("awaiting confirmation offers Confirm / Request change / Talk to us", () => {
    const r = statusReply(sampleOrder(), "tok");
    expect(r.text).toContain("#KO-100123");
    expect(r.buttons?.map((b) => b.title)).toEqual(["Confirm order", "Request change", "Talk to us"]);
    expect(r.buttons?.[0].id).toBe("c:tok");
    expect(statusReply(sampleOrder(), null).buttons?.map((b) => b.title)).toEqual(["Request change", "Talk to us"]);
  });

  it("confirmed: no tracking promised yet; dispatched: courier, ID and link", () => {
    expect(statusReply(sampleOrder({ status: "confirmed" }), null).text).toContain("Tracking number abhi nahi aaya");
    const d = statusReply(sampleOrder({ status: "dispatched", courier: "TCS", tracking_number: "T123", tracking_url: "https://www.tcsexpress.com/track/T123" }), null).text;
    expect(d).toContain("TCS");
    expect(d).toContain("Tracking ID: T123");
    expect(d).toContain("https://www.tcsexpress.com/track/T123");
  });

  it("never says out for delivery; outcomes offer help", () => {
    for (const status of ["awaiting_confirmation", "confirmed", "dispatched", "delivery_failed", "delivered", "returned", "cancelled"] as const) {
      const r = statusReply(sampleOrder({ status, courier: "TCS", tracking_number: "T1" }), null);
      expect(r.text.toLowerCase(), status).not.toContain("out for delivery");
      expect(r.buttons?.some((b) => b.title === "Talk to us"), status).toBe(true);
    }
    expect(statusReply(sampleOrder({ status: "cancelled", cancel_reason: "hold_expired" }), null).text).toContain("khatam");
  });

  it("customer messages never contain the address or the full phone number", () => {
    const o = sampleOrder({ address: "House 9" } as Partial<OrderContext>);
    for (const text of [statusReply(o, "t").text, confirmationRequest(o, "t").text]) {
      expect(text).not.toMatch(/House 9|3001234567/);
    }
    expect(confirmationParams(o)).toEqual(["Ayesha", "KO-100123", "Rs. 5,300"]);
  });
});

describe("Graph API messages", () => {
  it("builds text, button and template bodies", () => {
    expect(graphBody({ type: "text", to: "+923001234567", text: "Hi" })).toEqual({
      messaging_product: "whatsapp", recipient_type: "individual", to: "923001234567", type: "text", text: { body: "Hi", preview_url: false },
    });
    const buttons = graphBody({ type: "buttons", to: "+923001234567", text: "Hi", buttons: [{ id: "h", title: "A title that is far too long" }] });
    expect((buttons.interactive as { action: { buttons: { reply: { title: string } }[] } }).action.buttons[0].reply.title).toHaveLength(20);
    const template = graphBody({
      type: "template", to: "+923001234567", name: "owner_new_order", language: "en", bodyParams: ["KO-1"],
      buttons: [{ type: "url", index: 0, text: "abc" }, { type: "quick_reply", index: 1, payload: "c:t" }],
    });
    expect(template.template).toEqual({
      name: "owner_new_order",
      language: { code: "en" },
      components: [
        { type: "body", parameters: [{ type: "text", text: "KO-1" }] },
        { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "abc" }] },
        { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "c:t" }] },
      ],
    });
    expect(describeMessage({ type: "template", to: "+92", name: "t", language: "en", bodyParams: ["a", "b"] })).toBe("Template t (en): {{1}}=a · {{2}}=b");
  });

  it("a hidden number is sent to with \"recipient\" and never with \"to\" (Meta would use \"to\")", async () => {
    const kinds = [
      { type: "text", to: HIDDEN, text: "Hi" },
      { type: "buttons", to: HIDDEN, text: "Hi", buttons: [{ id: "h", title: "Talk to us" }] },
      { type: "template", to: HIDDEN, name: "t", language: "en", bodyParams: [] },
    ] satisfies OutboundMessage[];
    for (const m of kinds) {
      const body = graphBody(m);
      expect(body.recipient, m.type).toBe(HIDDEN);
      expect(body, m.type).not.toHaveProperty("to");
      expect(body.recipient_type).toBe("individual");
    }
    // A phone number: "to" only, as before.
    expect(graphBody({ type: "text", to: "+923001234567", text: "Hi" })).not.toHaveProperty("recipient");

    // What really goes over the wire.
    const sent: Record<string, unknown>[] = [];
    const cloud = cloudProvider({
      baseUrl: "https://graph.facebook.com", version: "v26.0", phoneNumberId: "123456", accessToken: "token",
      fetchImpl: (async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return Response.json({ contacts: [{ input: HIDDEN, user_id: HIDDEN }], messages: [{ id: "wamid.H" }] });
      }) as unknown as typeof fetch,
    });
    expect(await cloud.send({ type: "text", to: HIDDEN, text: "Hi" })).toEqual({ ok: true, id: "wamid.H" });
    expect(sent).toEqual([{ messaging_product: "whatsapp", recipient_type: "individual", recipient: HIDDEN, type: "text", text: { body: "Hi", preview_url: false } }]);
    expect(classifyGraphError(400, { error: { code: 131062 } })).toMatchObject({ kind: "fatal", detail: expect.stringContaining("number is hidden") });
  });

  it("classifies errors: retry, outside the window, fatal", () => {
    expect(classifyGraphError(400, { error: { code: 131047 } }).kind).toBe("window");
    expect(classifyGraphError(400, { error: { code: 130429 } }).kind).toBe("retry");
    expect(classifyGraphError(503, null).kind).toBe("retry");
    expect(classifyGraphError(401, { error: { code: 190, message: "token EAAB… invalid" } })).toEqual({ ok: false, kind: "fatal", code: "190", detail: expect.stringMatching(/^WhatsApp error 190 \(HTTP 401\): the access token has expired/) });
  });

  it("the cloud provider: success, a refused connection (retry) and a timeout (uncertain)", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = cloudProvider({
      baseUrl: "https://graph.facebook.com", version: "v26.0", phoneNumberId: "123456", accessToken: "token",
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        return Response.json({ messages: [{ id: "wamid.1" }] });
      }) as unknown as typeof fetch,
    });
    expect(await ok.send({ type: "text", to: "+923001234567", text: "Hi" })).toEqual({ ok: true, id: "wamid.1" });
    expect(calls[0].url).toBe("https://graph.facebook.com/v26.0/123456/messages");
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer token");

    const refused = cloudProvider({
      baseUrl: "https://graph.facebook.com", version: "v26.0", phoneNumberId: "1", accessToken: "t",
      fetchImpl: (async () => {
        throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
      }) as unknown as typeof fetch,
    });
    expect(await refused.send({ type: "text", to: "+923001234567", text: "Hi" })).toMatchObject({ ok: false, kind: "retry" });

    const timeout = cloudProvider({
      baseUrl: "https://graph.facebook.com", version: "v26.0", phoneNumberId: "1", accessToken: "t",
      fetchImpl: (async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }) as unknown as typeof fetch,
    });
    expect(await timeout.send({ type: "text", to: "+923001234567", text: "Hi" })).toMatchObject({ ok: false, kind: "uncertain" });
  });
});
