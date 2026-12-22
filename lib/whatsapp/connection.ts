import { createHmac } from "node:crypto";
import type { WhatsAppConfig } from "./config";

// Read-only, on demand, behind the worker credential. Never return provider
// messages, URLs, tokens, headers, or raw responses to the caller.
export async function checkConnection(c: WhatsAppConfig, request = fetch) {
  const { accessToken, appSecret, phoneNumberId, wabaId } = c;
  if (!accessToken || !appSecret || !phoneNumberId || !wabaId) return { configured: false };
  const proof = createHmac("sha256", appSecret).update(accessToken).digest("hex");
  async function get(path: string) {
    try {
      const url = new URL(`https://graph.facebook.com/${c.graphVersion}/${path}`);
      url.searchParams.set("appsecret_proof", proof);
      const r = await request(url, { headers: { Authorization: `Bearer ${accessToken}` },
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000) });
      const data = await r.json();
      const code = data?.error?.code;
      return { status: r.status, code: Number.isInteger(code) ? Number(code) : null, data: r.ok ? data : null };
    } catch {
      return { status: 0, code: null, data: null };
    }
  }
  const [phone, account, apps, templates] = await Promise.all([
    get(`${phoneNumberId}?fields=display_phone_number`),
    get(`${wabaId}/phone_numbers?fields=id,display_phone_number`),
    get(`${wabaId}/subscribed_apps`),
    get(`${wabaId}/message_templates?fields=name,status,language&limit=200`),
  ]);
  const sender = process.env.WHATSAPP_SENDER_NUMBER?.replace(/\D/g, "");
  const matches = (v: unknown) => !!sender && typeof v === "string" && v.replace(/\D/g, "") === sender;
  const inAccount = Array.isArray(account.data?.data) && account.data.data.some(
    (row: { id?: string; display_phone_number?: string }) => row?.id === phoneNumberId && matches(row.display_phone_number));
  const approved = (name: string) => Array.isArray(templates.data?.data) && templates.data.data.some(
    (t: { name?: string; language?: string; status?: string }) => t?.name === name && t.language === c.templates.locale && t.status === "APPROVED");
  const result = ({ status, code }: { status: number; code: number | null }) => ({ status, code });
  return {
    configured: true,
    phone: { ...result(phone), matches: matches(phone.data?.display_phone_number) },
    account: { ...result(account), inAccount },
    apps: { ...result(apps), count: Array.isArray(apps.data?.data) ? apps.data.data.length : null },
    templates: { ...result(templates), receipt: approved(c.templates.receipt ?? "kns_order_receipt"),
      tracking: approved(c.templates.dispatch ?? "kns_order_dispatched"), staff: approved(c.templates.ownerAlert ?? "kns_owner_new_order") },
  };
}
