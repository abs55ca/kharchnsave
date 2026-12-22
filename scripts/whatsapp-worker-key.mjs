// Creates the WhatsApp worker secret and the webhook verify token
// (README, "WhatsApp → Setup").
//
//   node scripts/whatsapp-worker-key.mjs [--env-file .env.local] [--replace]
//
// Writes new random values to WHATSAPP_WORKER_SECRET and WHATSAPP_VERIFY_TOKEN
// in the env file (never printed), then prints only the worker secret's
// SHA-256 hash and the SQL that registers it in the database. Copy the values
// themselves from the env file to Netlify's environment settings.
//
// --replace overwrites existing values (rotation: register the new hash
// first, deploy, then retire the old one with
//   update private.whatsapp_gateway_keys set retired_at = now() where label = '...';).

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const envFile = args.includes("--env-file") ? args[args.indexOf("--env-file") + 1] : ".env.local";
const replace = args.includes("--replace");
const NAMES = ["WHATSAPP_WORKER_SECRET", "WHATSAPP_VERIFY_TOKEN"];

if (!envFile) {
  console.error("Usage: node scripts/whatsapp-worker-key.mjs [--env-file .env.local] [--replace]");
  process.exit(1);
}

let current = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
const values = {};
for (const name of NAMES) {
  const line = new RegExp(`^${name}=.*$`, "m");
  if (line.test(current) && !replace) {
    console.error(`${envFile} already has ${name}. Use --replace to rotate it (see README).`);
    process.exit(1);
  }
  const value = randomBytes(32).toString("base64url");
  values[name] = value;
  current = line.test(current)
    ? current.replace(line, `${name}=${value}`)
    : `${current}${current && !current.endsWith("\n") ? "\n" : ""}${name}=${value}\n`;
}
writeFileSync(envFile, current, { mode: 0o600 });

const hash = createHash("sha256").update(values.WHATSAPP_WORKER_SECRET, "utf8").digest("hex");
const label = `worker ${new Date().toISOString().slice(0, 10)}`;
console.log(`Wrote a new WHATSAPP_WORKER_SECRET and WHATSAPP_VERIFY_TOKEN to ${envFile} (not shown).`);
console.log("\nRegister the worker secret in the Supabase SQL Editor (only the hash leaves this machine):\n");
console.log(`insert into private.whatsapp_gateway_keys (key_hash, label)\nvalues (decode('${hash}', 'hex'), '${label}');`);
