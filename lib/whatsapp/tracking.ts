/*
 * Courier tracking links. Staff paste the courier's own tracking page; it is
 * accepted only over HTTPS on a known courier's site (or a host the owner
 * adds with WHATSAPP_TRACKING_HOSTS, comma-separated), without credentials
 * or odd characters, so a message can never carry a look-alike or
 * javascript: link. The database checks the form again.
 */

export const TRUSTED_TRACKING_HOSTS = [
  "tcsexpress.com",
  "tcs.com.pk",
  "leopardscourier.com",
  "trax.pk",
  "sonic.pk",
  "mulphilog.com",
  "postex.pk",
  "callcourier.com.pk",
  "blue-ex.com",
  "ep.gov.pk",
  "swyftlogistics.com",
  "daewoo.com.pk",
  "rider.pk",
  "forrun.co",
] as const;

const HOST = /^[a-z0-9.-]+\.[a-z]{2,}$/;

export function trustedHosts(env: Record<string, string | undefined> = process.env): string[] {
  const extra = (env.WHATSAPP_TRACKING_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase().replace(/^\.+/, ""))
    .filter((h) => HOST.test(h));
  return [...TRUSTED_TRACKING_HOSTS, ...extra];
}

export type TrackingUrlCheck = { ok: true; url: string | null } | { ok: false; reason: string };

/** Empty → ok with null. Otherwise a normalised https URL on a trusted host. */
export function checkTrackingUrl(value: string | null | undefined, hosts: readonly string[] = trustedHosts()): TrackingUrlCheck {
  const raw = value?.trim() ?? "";
  if (!raw) return { ok: true, url: null };
  if (raw.length > 300) return { ok: false, reason: "That link is too long." };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "That isn't a web address." };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "Use the courier's https:// tracking link." };
  if (url.username || url.password || url.port) return { ok: false, reason: "That link isn't allowed." };
  const host = url.hostname.toLowerCase();
  if (!hosts.some((h) => host === h || host.endsWith(`.${h}`))) {
    return { ok: false, reason: "Only a known courier's website is allowed (set WHATSAPP_TRACKING_HOSTS to add one)." };
  }
  const normalised = url.toString();
  if (/[\s<>"]/.test(normalised) || normalised.length > 300) return { ok: false, reason: "That link isn't allowed." };
  return { ok: true, url: normalised };
}
