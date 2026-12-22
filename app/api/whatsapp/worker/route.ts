import { checkConnection } from "@/lib/whatsapp/connection";
import { getSupabase } from "@/lib/supabase/server";
import { getWhatsAppConfig } from "@/lib/whatsapp/config";
import { runWhatsAppWorker } from "@/lib/whatsapp/runtime";
import { secretsMatch } from "@/lib/whatsapp/signature";

/*
 * POST /api/whatsapp/worker  (Authorization: Bearer <WHATSAPP_WORKER_SECRET>)
 * GET  the same, with the same secret: when the worker last ran and how much
 *      is waiting (counts only), so a deployment check can confirm the
 *      scheduled runs (scripts/whatsapp-staging-check.mjs)
 *
 * Runs the WhatsApp worker once: webhook events, then due messages. Called
 * every minute by netlify/functions/whatsapp-worker.mts. Safe to call more
 * often or twice at once (every job is claimed before it is sent). Returns
 * counts only.
 */

const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

function authorised(request: Request, secret: string | null): secret is string {
  const auth = request.headers.get("authorization") ?? "";
  const given = auth.startsWith("Bearer ") ? auth.slice(7).trim() : null;
  return !!secret && secretsMatch(given, secret);
}

export async function GET(request: Request) {
  const config = getWhatsAppConfig();
  if (!authorised(request, config.workerSecret)) return Response.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });
  if (new URL(request.url).searchParams.get("check") === "connection") {
    return Response.json(await checkConnection(config), { headers: NO_STORE });
  }
  const { data, error } = await getSupabase().rpc("whatsapp_worker_status", { p_secret: config.workerSecret });
  if (error || !data) {
    console.error("[whatsapp] worker status unavailable:", error?.code || "no data");
    return Response.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }
  return Response.json(data, { headers: NO_STORE });
}

export async function POST(request: Request) {
  const config = getWhatsAppConfig();
  if (!authorised(request, config.workerSecret)) {
    return Response.json({ error: "forbidden" }, { status: 403, headers: NO_STORE });
  }
  try {
    const summary = await runWhatsAppWorker();
    return Response.json(summary ?? { disabled: true }, { headers: NO_STORE });
  } catch {
    console.error("[whatsapp] worker failed");
    return Response.json({ error: "failed" }, { status: 500, headers: NO_STORE });
  }
}
