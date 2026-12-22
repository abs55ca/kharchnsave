import { after } from "next/server";
import { getWhatsAppConfig } from "@/lib/whatsapp/config";
import { supabaseWhatsAppDb } from "@/lib/whatsapp/db";
import { kickWhatsAppWorker } from "@/lib/whatsapp/runtime";
import { secretsMatch, verifyMetaSignature } from "@/lib/whatsapp/signature";

/*
 * Meta's webhook for the WhatsApp Cloud API (README, "WhatsApp → Webhook").
 *
 * GET   the one-time verification: Meta sends hub.verify_token (must equal
 *       WHATSAPP_VERIFY_TOKEN) and hub.challenge, which is echoed back.
 * POST  events (messages, delivery statuses). The X-Hub-Signature-256 header
 *       must be the HMAC-SHA256 of the raw body with WHATSAPP_APP_SECRET. The
 *       payload is stored before answering (so nothing is lost if processing
 *       fails), then processed after the response. Meta retries anything that
 *       isn't answered 200, and the database ignores duplicates.
 * Nothing from the payload is logged.
 */

const MAX_BODY = 512 * 1024;
const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

export async function GET(request: Request) {
  const config = getWhatsAppConfig();
  const params = new URL(request.url).searchParams;
  const challenge = params.get("hub.challenge") ?? "";
  if (
    config.verifyToken &&
    params.get("hub.mode") === "subscribe" &&
    secretsMatch(params.get("hub.verify_token"), config.verifyToken) &&
    /^[A-Za-z0-9_-]{1,200}$/.test(challenge)
  ) {
    return new Response(challenge, { status: 200, headers: { ...NO_STORE, "Content-Type": "text/plain" } });
  }
  return new Response("Forbidden", { status: 403, headers: NO_STORE });
}

export async function POST(request: Request) {
  const config = getWhatsAppConfig();
  if (!config.appSecret || !config.workerSecret) return new Response("Not configured", { status: 503, headers: NO_STORE });

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY) return new Response("Too large", { status: 413, headers: NO_STORE });
  const raw = await request.text();
  if (raw.length > MAX_BODY) return new Response("Too large", { status: 413, headers: NO_STORE });
  if (!verifyMetaSignature(raw, request.headers.get("x-hub-signature-256"), config.appSecret)) {
    return new Response("Bad signature", { status: 401, headers: NO_STORE });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("Bad request", { status: 400, headers: NO_STORE });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return new Response("Bad request", { status: 400, headers: NO_STORE });

  try {
    await supabaseWhatsAppDb(config.workerSecret, null).ingest(payload);
  } catch {
    console.error("[whatsapp] webhook event not stored");
    // Meta will send it again.
    return new Response("Try again", { status: 500, headers: NO_STORE });
  }
  after(kickWhatsAppWorker);
  return new Response("OK", { status: 200, headers: NO_STORE });
}
