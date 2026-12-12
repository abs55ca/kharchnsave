import { describe, expect, it, vi } from "vitest";
import { getEmailConfig, sendEmail } from "./resend";

const config = { apiKey: "re_test", from: "Kharch n Save <onboarding@resend.dev>", to: ["owner@example.com"] };

describe("getEmailConfig", () => {
  it("needs an API key and a valid address to send to", () => {
    expect(getEmailConfig({})).toBeNull();
    expect(getEmailConfig({ RESEND_API_KEY: "re_x" })).toBeNull();
    expect(getEmailConfig({ RESEND_API_KEY: "re_x", NOTIFY_EMAIL: "not an email" })).toBeNull();
    expect(getEmailConfig({ RESEND_API_KEY: " re_x ", NOTIFY_EMAIL: "a@example.com, b@example.com" })).toEqual({
      apiKey: "re_x", from: "Kharch n Save <onboarding@resend.dev>", to: ["a@example.com", "b@example.com"],
    });
    expect(getEmailConfig({ RESEND_API_KEY: "re_x", NOTIFY_EMAIL: "a@example.com", EMAIL_FROM: "Shop <orders@shop.example>" })?.from).toBe("Shop <orders@shop.example>");
  });

  it("lets only a stand-in on this machine replace Resend (local tests)", () => {
    const base = { RESEND_API_KEY: "re_x", NOTIFY_EMAIL: "a@example.com" };
    expect(getEmailConfig({ ...base, RESEND_API_URL: "http://127.0.0.1:4567/emails" })?.apiUrl).toBe("http://127.0.0.1:4567/emails");
    expect(getEmailConfig({ ...base, RESEND_API_URL: "https://evil.example/emails" })?.apiUrl).toBeUndefined();
    expect(getEmailConfig({ ...base, RESEND_API_URL: "http://127.0.0.1.evil.example:80/" })?.apiUrl).toBeUndefined();
  });
});

describe("sendEmail", () => {
  it("sends plain text with the key, reply-to and idempotency key", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    expect(await sendEmail(config, { subject: "Hi\r\nBcc: x", text: "Body", replyTo: "c@example.com", idempotencyKey: "order-KO-1" }, fetchImpl as unknown as typeof fetch)).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer re_test");
    expect(headers["idempotency-key"]).toBe("order-KO-1");
    // A line break can't sneak another header into the subject.
    expect(JSON.parse(init.body as string)).toEqual({
      from: config.from, to: ["owner@example.com"], subject: "Hi Bcc: x", text: "Body", reply_to: "c@example.com",
    });
  });

  it("tries once more when Resend is busy or unreachable, never after a refusal", async () => {
    const busy = vi.fn(async () => new Response("{}", { status: 503 }));
    expect(await sendEmail(config, { subject: "s", text: "t" }, busy as unknown as typeof fetch)).toEqual({ ok: false, reason: "unavailable" });
    expect(busy).toHaveBeenCalledTimes(2);
    const refused = vi.fn(async () => new Response("{}", { status: 403 }));
    expect(await sendEmail(config, { subject: "s", text: "t" }, refused as unknown as typeof fetch)).toEqual({ ok: false, reason: "rejected" });
    expect(refused).toHaveBeenCalledTimes(1);
    const flaky = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(new Response("{}", { status: 200 }));
    expect(await sendEmail(config, { subject: "s", text: "t" }, flaky as unknown as typeof fetch)).toEqual({ ok: true });
  });
});
