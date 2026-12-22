import { expect, it, vi } from "vitest";
import { checkConnection } from "./connection";
import { getWhatsAppConfig } from "./config";

it("verifies the sender and account read-only, returning no credentials or raw errors", async () => {
  const c = getWhatsAppConfig({ WHATSAPP_ACCESS_TOKEN: "sample-token", WHATSAPP_APP_SECRET: "sample-secret",
    WHATSAPP_PHONE_NUMBER_ID: "123456789012345", WHATSAPP_WABA_ID: "987654321012345" });
  vi.stubEnv("WHATSAPP_SENDER_NUMBER", "15550100100");
  vi.stubEnv("WHATSAPP_BUSINESS_ID", "111222333");
  try {
    const row = { id: c.phoneNumberId, display_phone_number: "+1 555 010 0100" };
    const mocked = vi.fn(async (url: URL) => {
      if (url.pathname.includes("templates")) return Response.json({ error: { message: "private", code: 10 } }, { status: 403 });
      return Response.json(url.pathname.endsWith("phone_numbers") ? { data: [row] } : row);
    });
    const report = await checkConnection(c, mocked as unknown as typeof fetch);
    expect(report).toMatchObject({ phone: { matches: true }, account: { inAccount: true }, templates: { code: 10, receipt: false } });
    expect(JSON.stringify(report)).not.toMatch(/private|sample|555/);
    expect(mocked).toHaveBeenCalledTimes(7);
    expect(await checkConnection({ ...c, appSecret: null }, mocked as unknown as typeof fetch)).toEqual({ configured: false });
    expect(mocked).toHaveBeenCalledTimes(7);
  } finally { vi.unstubAllEnvs(); }
});
