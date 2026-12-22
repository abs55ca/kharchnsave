// Checks a WhatsApp setup end to end without sending anyone a message
// (README, "WhatsApp → Staging").
//
//   node scripts/whatsapp-staging-check.mjs [--env-file .env.staging.local] [--site https://…] [--subscribe] [--run-worker]
//
// Reads the same settings the site uses from a LOCAL, git-ignored env file
// (default .env.staging.local). Never prints a token, secret or customer
// number; only ✓ / ✗ / ! lines.
//
// Meta (Graph API, read-only unless --subscribe):
//   * the access token works and WHATSAPP_PHONE_NUMBER_ID is a number of
//     WHATSAPP_WABA_ID; its display number (compare with SUPPORT_WHATSAPP)
//   * an app is subscribed to the business account's webhooks
//     (--subscribe subscribes this app if none is)
//   * each configured template exists, is APPROVED in its language, and has
//     the variables and buttons the site fills in
// The site (with --site or STAGING_SITE_URL):
//   * the webhook answers Meta's verification, refuses a wrong token, an
//     unsigned and a wrongly signed POST, and accepts a correctly signed one
//     (an empty, harmless event)
//   * the worker refuses requests without the secret; with it, when it last
//     ran (the scheduled function runs every minute) and what is waiting;
//     --run-worker runs it once (sends only what is already due, to test
//     recipients only while WHATSAPP_ALLOW_ALL_RECIPIENTS isn't "true")
//   * no secret appears in the public pages or their JavaScript
//
// Exit code 1 if any check failed.

import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DEFAULT_VERSION = "v26.0";
const LOCAL_STAND_IN = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;

/** What our code fills in for each template (lib/whatsapp/messages.ts, worker.ts). */
export const TEMPLATE_SHAPES = {
  WHATSAPP_TEMPLATE_OWNER_ALERT: { variables: 6, buttons: ["URL"] },
  WHATSAPP_TEMPLATE_RECEIPT: { variables: 3, buttons: [] },
  WHATSAPP_TEMPLATE_CONFIRMATION: { variables: 3, buttons: ["QUICK_REPLY", "QUICK_REPLY", "QUICK_REPLY"] },
  WHATSAPP_TEMPLATE_DISPATCH: { variables: 4, buttons: [] },
};

/** KEY=VALUE lines (quotes optional, # comments). Values are never printed. */
export function readEnvFile(path) {
  const env = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith("#")) continue;
    env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return env;
}

const ok = (label, detail = "") => ({ status: "ok", label, detail });
const bad = (label, detail = "") => ({ status: "fail", label, detail });
const warn = (label, detail = "") => ({ status: "warn", label, detail });

function graphError(body, status) {
  const e = body?.error;
  return e ? `Meta error ${e.code ?? "?"}${e.error_subcode ? `/${e.error_subcode}` : ""}: ${String(e.message ?? "").slice(0, 160)}` : `HTTP ${status}`;
}

/** The variables ({{1}}…) and button types of a template from Meta's list. */
export function templateShape(template) {
  const body = (template.components ?? []).find((c) => c.type === "BODY");
  const numbers = new Set([...(body?.text ?? "").matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])));
  const buttons = ((template.components ?? []).find((c) => c.type === "BUTTONS")?.buttons ?? []).map((b) => b.type);
  const urlButton = ((template.components ?? []).find((c) => c.type === "BUTTONS")?.buttons ?? []).find((b) => b.type === "URL");
  return { variables: numbers.size, buttons, dynamicUrl: !!urlButton && /\{\{1\}\}$/.test(urlButton.url ?? "") };
}

export async function checkMeta(env, { fetchImpl = fetch, subscribe = false } = {}) {
  const results = [];
  const version = env.WHATSAPP_GRAPH_VERSION?.trim() || DEFAULT_VERSION;
  const base = LOCAL_STAND_IN.test(env.WHATSAPP_GRAPH_API_URL ?? "") ? env.WHATSAPP_GRAPH_API_URL : "https://graph.facebook.com";
  const token = env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneId = env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const waba = env.WHATSAPP_WABA_ID?.trim();
  if (!/^v\d{1,2}\.\d$/.test(version)) results.push(bad("WHATSAPP_GRAPH_VERSION", "write it like v25.0"));
  for (const [name, value] of [["WHATSAPP_ACCESS_TOKEN", token], ["WHATSAPP_PHONE_NUMBER_ID", phoneId], ["WHATSAPP_WABA_ID", waba]]) {
    if (!value) results.push(bad(name, "missing"));
  }
  if (!token || !phoneId || !waba) return results;

  const graph = async (path, init = {}) => {
    try {
      const r = await fetchImpl(`${base}/${version}/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(15_000) });
      return { status: r.status, body: await r.json().catch(() => null) };
    } catch (error) {
      return { status: 0, body: { error: { message: error.cause?.code ?? error.message } } };
    }
  };

  const phone = await graph(`${encodeURIComponent(phoneId)}?fields=display_phone_number,verified_name,quality_rating,code_verification_status,platform_type`);
  if (phone.status !== 200) {
    results.push(bad("Access token and WHATSAPP_PHONE_NUMBER_ID", graphError(phone.body, phone.status)));
    return results;
  }
  const display = String(phone.body.display_phone_number ?? "");
  results.push(ok(`Graph API ${version}: the token works; the phone number ID belongs to “${phone.body.verified_name ?? "?"}”`, `display number ${display}`));
  const support = (env.SUPPORT_WHATSAPP ?? "").replace(/\D/g, "");
  if (support && support !== display.replace(/\D/g, "")) {
    results.push(warn("SUPPORT_WHATSAPP (chat links) isn't the number WHATSAPP_PHONE_NUMBER_ID sends from", "fine only if you mean it; in staging both should be the test number"));
  } else if (support) {
    results.push(ok("SUPPORT_WHATSAPP (chat links) is the number the API sends from"));
  }

  const numbers = await graph(`${encodeURIComponent(waba)}/phone_numbers?fields=id`);
  if (numbers.status !== 200) results.push(bad("WHATSAPP_WABA_ID", graphError(numbers.body, numbers.status)));
  else if (!(numbers.body.data ?? []).some((n) => n.id === phoneId)) results.push(bad("WHATSAPP_PHONE_NUMBER_ID isn't a number of WHATSAPP_WABA_ID"));
  else results.push(ok("The phone number is in the WhatsApp Business Account"));

  let apps = await graph(`${encodeURIComponent(waba)}/subscribed_apps`);
  if (apps.status === 200 && !(apps.body.data ?? []).length && subscribe) {
    const done = await graph(`${encodeURIComponent(waba)}/subscribed_apps`, { method: "POST" });
    results.push(done.status === 200 && done.body?.success ? ok("Subscribed this app to the account's webhooks") : bad("Subscribing the app", graphError(done.body, done.status)));
    apps = await graph(`${encodeURIComponent(waba)}/subscribed_apps`);
  }
  if (apps.status !== 200) results.push(bad("Webhook subscription", graphError(apps.body, apps.status)));
  else if (!(apps.body.data ?? []).length) results.push(bad("No app is subscribed to this account's webhooks", "run again with --subscribe, or see README"));
  else results.push(ok("Webhooks: subscribed app(s)", (apps.body.data ?? []).map((a) => a.whatsapp_business_api_data?.name ?? "app").join(", ")));

  const list = await graph(`${encodeURIComponent(waba)}/message_templates?fields=name,status,language,category,components&limit=200`);
  if (list.status !== 200) {
    results.push(bad("Message templates", graphError(list.body, list.status)));
    return results;
  }
  const templates = list.body.data ?? [];
  const locale = env.WHATSAPP_TEMPLATE_LOCALE?.trim() || "en";
  for (const [variable, expected] of Object.entries(TEMPLATE_SHAPES)) {
    const name = env[variable]?.trim();
    if (!name) {
      results.push(warn(`${variable} not set`, env.WHATSAPP_TEST_TEMPLATE ? `testing uses ${env.WHATSAPP_TEST_TEMPLATE} instead` : "plain text inside the 24-hour window only"));
      continue;
    }
    const found = templates.filter((t) => t.name === name);
    const match = found.find((t) => t.language === locale);
    if (!found.length) results.push(bad(`${variable}: no template named ${name}`));
    else if (!match) results.push(bad(`${variable}: ${name} has no ${locale} version`, `languages: ${found.map((t) => t.language).join(", ")} (set WHATSAPP_TEMPLATE_LOCALE)`));
    else {
      const shape = templateShape(match);
      const problems = [];
      if (match.status !== "APPROVED") problems.push(`status ${match.status}`);
      if (shape.variables !== expected.variables) problems.push(`${shape.variables} variables, the site fills ${expected.variables}`);
      if (shape.buttons.join(",") !== expected.buttons.join(",")) problems.push(`buttons ${shape.buttons.join(", ") || "none"}, expected ${expected.buttons.join(", ") || "none"}`);
      if (expected.buttons.includes("URL") && !shape.dynamicUrl) problems.push("the URL button must end with {{1}}");
      results.push(problems.length ? bad(`${variable}: ${name}`, problems.join("; ")) : ok(`${variable}: ${name} (${locale}) approved, ${expected.variables} variables`));
    }
  }
  const test = env.WHATSAPP_TEST_TEMPLATE?.trim();
  if (test) {
    const testLocale = env.WHATSAPP_TEST_TEMPLATE_LOCALE?.trim() || "en_US";
    const t = templates.find((x) => x.name === test && x.language === testLocale);
    if (!t) results.push(bad(`WHATSAPP_TEST_TEMPLATE: no ${test} (${testLocale})`));
    else if (t.status !== "APPROVED" || templateShape(t).variables !== 0) results.push(bad(`WHATSAPP_TEST_TEMPLATE: ${test}`, "must be approved and have no variables"));
    else results.push(ok(`WHATSAPP_TEST_TEMPLATE: ${test} (${testLocale}) approved, no variables`));
  }
  return results;
}

export async function checkSite(env, site, { fetchImpl = fetch, runWorker = false, now = Date.now } = {}) {
  const results = [];
  const origin = site.replace(/\/+$/, "");
  const hook = `${origin}/api/whatsapp/webhook`;
  const verifyToken = env.WHATSAPP_VERIFY_TOKEN?.trim();
  const appSecret = env.WHATSAPP_APP_SECRET?.trim();
  const workerSecret = env.WHATSAPP_WORKER_SECRET?.trim();
  const request = async (url, init = {}) => {
    try {
      const r = await fetchImpl(url, { redirect: "manual", ...init, signal: AbortSignal.timeout(30_000) });
      return { status: r.status, text: await r.text() };
    } catch (error) {
      return { status: 0, text: error.cause?.code ?? error.message };
    }
  };

  if (!verifyToken) results.push(bad("WHATSAPP_VERIFY_TOKEN", "missing"));
  else {
    const challenge = String(Math.floor(now() / 1000));
    const good = await request(`${hook}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=${challenge}`);
    results.push(good.status === 200 && good.text === challenge ? ok("Webhook answers Meta's verification") : bad("Webhook verification", `HTTP ${good.status}`));
    const wrong = await request(`${hook}?hub.mode=subscribe&hub.verify_token=wrong-${challenge}&hub.challenge=1`);
    results.push(wrong.status === 403 ? ok("Webhook refuses a wrong verify token") : bad("Webhook accepted a wrong verify token", `HTTP ${wrong.status}`));
  }

  const harmless = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: env.WHATSAPP_WABA_ID ?? "0", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: env.WHATSAPP_PHONE_NUMBER_ID ?? "0" }, statuses: [] } }] }],
  });
  const post = (signature) => request(hook, { method: "POST", headers: { "content-type": "application/json", ...(signature ? { "x-hub-signature-256": signature } : {}) }, body: harmless });
  const unsigned = await post(null);
  results.push(unsigned.status === 401 ? ok("Webhook refuses an unsigned POST") : bad("Webhook accepted an unsigned POST", `HTTP ${unsigned.status}`));
  const forged = await post(`sha256=${createHmac("sha256", "not-the-app-secret").update(harmless).digest("hex")}`);
  results.push(forged.status === 401 ? ok("Webhook refuses a wrongly signed POST") : bad("Webhook accepted a wrongly signed POST", `HTTP ${forged.status}`));
  if (!appSecret) results.push(bad("WHATSAPP_APP_SECRET", "missing"));
  else {
    const signed = await post(`sha256=${createHmac("sha256", appSecret).update(harmless).digest("hex")}`);
    results.push(signed.status === 200 ? ok("Webhook accepts a correctly signed POST (app secret matches)") : bad("Signed webhook POST", `HTTP ${signed.status}`));
  }

  const workerUrl = `${origin}/api/whatsapp/worker`;
  const anonymous = await request(workerUrl, { method: "POST" });
  results.push(anonymous.status === 403 ? ok("Worker refuses requests without the secret") : bad("Worker without the secret", `HTTP ${anonymous.status}`));
  if (!workerSecret) results.push(bad("WHATSAPP_WORKER_SECRET", "missing"));
  else {
    const auth = { authorization: `Bearer ${workerSecret}` };
    const status = await request(workerUrl, { headers: auth });
    if (status.status !== 200) results.push(bad("Worker status", `HTTP ${status.status} (secret, its database hash, or the migration)`));
    else {
      const s = JSON.parse(status.text);
      const age = s.last_finished_at ? Math.round((Date.parse(s.now) - Date.parse(s.last_finished_at)) / 1000) : null;
      const detail = `${s.queued_jobs} queued, ${s.pending_events} unprocessed webhook events, ${s.consecutive_failures} failures in a row`;
      if (age === null) results.push(bad("The worker has never run", "check the scheduled function (Netlify → Functions)"));
      else if (age <= 150) results.push(ok(`The worker ran ${age} s ago (the schedule runs it every minute)`, detail));
      else results.push(bad(`The worker last ran ${Math.round(age / 60)} min ago`, `the scheduled function isn't running; ${detail}`));
    }
    if (runWorker) {
      const run = await request(workerUrl, { method: "POST", headers: auth });
      results.push(run.status === 200 ? ok("Ran the worker once", run.text.slice(0, 200)) : bad("Running the worker", `HTTP ${run.status}`));
    }
  }

  // Secrets must never reach the browser: the public pages and their scripts.
  const secrets = ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_APP_SECRET", "WHATSAPP_VERIFY_TOKEN", "WHATSAPP_WORKER_SECRET", "CHECKOUT_GATEWAY_SECRET", "SUPABASE_SECRET_KEY", "RESEND_API_KEY", "TURNSTILE_SECRET_KEY"]
    .map((name) => [name, env[name]?.trim()])
    .filter(([, value]) => value && value.length >= 12);
  const seen = new Set();
  const leaks = new Set();
  let scanned = 0;
  for (const path of ["/", "/shop", "/checkout", "/order", "/contact", "/cart"]) {
    const page = await request(`${origin}${path}`);
    if (page.status !== 200) continue;
    const scripts = [...page.text.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+\.js)"/g)].map((m) => m[1]);
    for (const body of [page.text, ...(await Promise.all(scripts.filter((s) => !seen.has(s) && seen.add(s)).map(async (s) => (await request(`${origin}${s}`)).text)))]) {
      scanned++;
      for (const [name, value] of secrets) if (body.includes(value)) leaks.add(name);
    }
  }
  if (leaks.size) results.push(bad("Secrets found in public pages or scripts", [...leaks].join(", ")));
  else results.push(ok(`No secret found in ${scanned} public pages and scripts`, `${secrets.length} secrets checked`));
  return results;
}

export function print(results, log = console.log) {
  for (const r of results) log(`${r.status === "ok" ? "✓" : r.status === "warn" ? "!" : "✗"} ${r.label}${r.detail ? ` (${r.detail})` : ""}`);
  return results.every((r) => r.status !== "fail");
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const file = option("--env-file") ?? ".env.staging.local";
  if (!existsSync(file)) {
    console.error(`No ${file}. Copy the staging values into it (README, "WhatsApp → Staging"); it is git-ignored.`);
    process.exit(1);
  }
  const env = readEnvFile(file);
  const site = option("--site") ?? env.STAGING_SITE_URL;
  console.log("Meta");
  let passed = print(await checkMeta(env, { subscribe: args.includes("--subscribe") }));
  if (site) {
    console.log(`\nSite ${site}`);
    passed = print(await checkSite(env, site, { runWorker: args.includes("--run-worker") })) && passed;
  } else {
    console.log("\n! No site checked (add --site https://… or STAGING_SITE_URL)");
  }
  process.exit(passed ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
