/*
 * Netlify Scheduled Function: runs the WhatsApp worker every minute by
 * calling the site's own /api/whatsapp/worker with WHATSAPP_WORKER_SECRET.
 * Scheduled functions run only on the published (production) deploy, never
 * in deploy previews or locally. Without the secret it does nothing.
 * https://docs.netlify.com/build/functions/scheduled-functions/
 */

export default async function whatsappWorker(): Promise<Response> {
  const site = process.env.URL;
  const secret = process.env.WHATSAPP_WORKER_SECRET;
  if (!site || !secret || secret.length < 32) return new Response("WhatsApp worker not configured", { status: 200 });
  try {
    const response = await fetch(`${site}/api/whatsapp/worker`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(25_000),
    });
    return new Response(`worker: HTTP ${response.status}`, { status: 200 });
  } catch {
    return new Response("worker: no answer", { status: 200 });
  }
}

export const config = { schedule: "* * * * *" };
