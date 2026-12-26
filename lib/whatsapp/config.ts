/*
 * WhatsApp configuration, read from server-only environment variables at
 * request time. Everything is OFF until switched on, and nothing is sent to
 * a real WhatsApp number until WHATSAPP_PROVIDER=cloud AND
 * WHATSAPP_DRY_RUN=false (README, "WhatsApp"). Secrets never reach the
 * browser: pages receive only the public chat number (from SUPPORT_WHATSAPP)
 * and booleans.
 *
 * Switches (each "true" to turn on; anything else is off):
 *   WHATSAPP_CHAT_LINKS          "Track order on WhatsApp", "Ask about this pair",
 *                                the help button (needs SUPPORT_WHATSAPP)
 *   WHATSAPP_OWNER_ALERTS        new-order alerts to WHATSAPP_STAFF_RECIPIENT
 *   WHATSAPP_CUSTOMER_MESSAGES   the checkout opt-in, tracking and confirmation
 *                                messages, staff replies and quotes
 *   WHATSAPP_INBOUND             process customers' messages (automatic replies,
 *                                STOP, the inbox); the webhook stores events
 *                                whenever it is configured
 *   WHATSAPP_DRY_RUN             "false" to really send (default: dry run, nothing
 *                                leaves the server; jobs are marked "skipped")
 *
 * Provider:
 *   WHATSAPP_PROVIDER            "cloud" (Meta's Cloud API) or "mock" (default):
 *                                pretends to send, for local work and tests
 *
 * Meta credentials (cloud provider; all from Meta's developer dashboard):
 *   WHATSAPP_ACCESS_TOKEN        a System User's permanent token (secret)
 *   WHATSAPP_PHONE_NUMBER_ID     the sending number's ID (not the number)
 *   WHATSAPP_WABA_ID             the WhatsApp Business Account ID
 *   WHATSAPP_APP_SECRET          the app's secret: checks webhook signatures (secret)
 *   WHATSAPP_VERIFY_TOKEN        any long random string, also typed into Meta's
 *                                webhook settings (secret)
 *   WHATSAPP_GRAPH_VERSION       the Graph API version, e.g. v25.0 (default v26.0);
 *                                use the one Meta's dashboard shows
 *
 * Who may receive messages (fail closed: nobody until set):
 *   WHATSAPP_TEST_RECIPIENTS     comma-separated numbers (digits with country code)
 *                                that may receive messages while testing. Every
 *                                other number is refused before sending.
 *   WHATSAPP_ALLOW_ALL_RECIPIENTS "true" ONLY when going live: anyone may receive
 *                                messages (customers who agreed, staff)
 *   WHATSAPP_TEST_TEMPLATE       while testing only: a template that exists on the
 *                                test account (e.g. Meta's "hello_world"), sent
 *                                instead when one of ours isn't approved yet
 *   WHATSAPP_TEST_TEMPLATE_LOCALE its language code (default en_US)
 *
 * Shop settings:
 *   WHATSAPP_SENDER_NUMBER       actual API sender digits if different from SUPPORT_WHATSAPP
 *   WHATSAPP_STAFF_RECIPIENT     the staff phone for alerts, digits with country
 *                                code, e.g. 923001234567 (NOT the business number)
 *   WHATSAPP_WORKER_SECRET       long random string; its SHA-256 is registered in
 *                                the database (scripts/whatsapp-worker-key.mjs).
 *                                The worker and webhook use it (secret)
 *   WHATSAPP_TEMPLATE_OWNER_ALERT, WHATSAPP_TEMPLATE_CONFIRMATION, WHATSAPP_TEMPLATE_RECEIPT,
 *   WHATSAPP_TEMPLATE_DISPATCH   approved template names (README lists their text)
 *   WHATSAPP_TEMPLATE_LOCALE     the templates' language code, default "en"
 *   WHATSAPP_RETENTION_DAYS      message text kept for this many days (default 180)
 *   WHATSAPP_PUBLIC_ORIGIN       links in messages; default https://kharchnsave.pk
 *   WHATSAPP_GRAPH_API_URL       LOCAL TESTS ONLY: a Graph API stand-in on 127.0.0.1
 */

import { SITE_ORIGIN } from "@/lib/links";
import { isUserId } from "./phone";

export type WhatsAppProviderName = "cloud" | "mock";

export type WhatsAppTemplates = {
  ownerAlert: string | null;
  receipt: string | null;
  confirmation: string | null;
  dispatch: string | null;
  locale: string;
};

export type WhatsAppRecipients = {
  /** True only when going live (WHATSAPP_ALLOW_ALL_RECIPIENTS=true). */
  allowAll: boolean;
  /** E.164 numbers allowed while testing (WHATSAPP_TEST_RECIPIENTS). */
  test: string[];
};

export type WhatsAppConfig = {
  chatLinks: boolean;
  ownerAlerts: boolean;
  customerMessages: boolean;
  inbound: boolean;
  dryRun: boolean;
  provider: WhatsAppProviderName;
  /** Digits, no "+": the shop's public chat number (SUPPORT_WHATSAPP). */
  publicDigits: string | null;
  /** E.164 of the staff phone for alerts. */
  staffRecipient: string | null;
  accessToken: string | null;
  phoneNumberId: string | null;
  wabaId: string | null;
  appSecret: string | null;
  verifyToken: string | null;
  graphVersion: string;
  graphBaseUrl: string;
  workerSecret: string | null;
  templates: WhatsAppTemplates;
  recipients: WhatsAppRecipients;
  /** A template on the test account sent in place of one of ours (testing only, never live). */
  testTemplate: { name: string; locale: string } | null;
  retentionDays: number;
  publicOrigin: string;
  /** What is missing for the switched-on features, by variable name only. */
  problems: string[];
};

const DIGITS = /^[1-9]\d{9,14}$/;
const ID = /^\d{5,30}$/;
const TEMPLATE = /^[a-z0-9_]{1,512}$/;
const LOCALE = /^[a-z]{2,3}(_[A-Z]{2})?$/;
const VERSION = /^v\d{1,2}\.\d$/;
export const DEFAULT_GRAPH_VERSION = "v26.0";
const LOCAL_STAND_IN = /^http:\/\/127\.0\.0\.1:\d{2,5}$/;

const on = (value: string | undefined) => value?.trim().toLowerCase() === "true";
const text = (value: string | undefined) => value?.trim() || null;

export function parseDigits(value: string | undefined): string | null {
  const digits = value?.trim().replace(/^\+/, "").replace(/[\s-]/g, "");
  return digits && DIGITS.test(digits) ? digits : null;
}

export function getWhatsAppConfig(env: Record<string, string | undefined> = process.env): WhatsAppConfig {
  const problems: string[] = [];
  const provider: WhatsAppProviderName = env.WHATSAPP_PROVIDER?.trim().toLowerCase() === "cloud" ? "cloud" : "mock";
  const staffDigits = parseDigits(env.WHATSAPP_STAFF_RECIPIENT);
  const publicDigits = parseDigits(env.SUPPORT_WHATSAPP);
  const senderDigits = parseDigits(env.WHATSAPP_SENDER_NUMBER) ?? publicDigits;
  const phoneNumberId = text(env.WHATSAPP_PHONE_NUMBER_ID);
  const wabaId = text(env.WHATSAPP_WABA_ID);
  const workerSecret = text(env.WHATSAPP_WORKER_SECRET);
  const graphVersion = text(env.WHATSAPP_GRAPH_VERSION) ?? DEFAULT_GRAPH_VERSION;
  const standIn = text(env.WHATSAPP_GRAPH_API_URL);
  const template = (name: string | undefined) => {
    const value = text(name);
    return value && TEMPLATE.test(value) ? value : null;
  };
  const locale = text(env.WHATSAPP_TEMPLATE_LOCALE) ?? "en";
  const retention = Number.parseInt(env.WHATSAPP_RETENTION_DAYS ?? "", 10);
  const origin = text(env.WHATSAPP_PUBLIC_ORIGIN);
  const allowAll = on(env.WHATSAPP_ALLOW_ALL_RECIPIENTS);
  const testList = (env.WHATSAPP_TEST_RECIPIENTS ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  const testRecipients = testList.map(parseDigits).filter((d): d is string => !!d).map((d) => `+${d}`);
  const testTemplateName = template(env.WHATSAPP_TEST_TEMPLATE);
  const testTemplateLocale = text(env.WHATSAPP_TEST_TEMPLATE_LOCALE) ?? "en_US";

  const config: WhatsAppConfig = {
    chatLinks: on(env.WHATSAPP_CHAT_LINKS) && !!publicDigits,
    ownerAlerts: on(env.WHATSAPP_OWNER_ALERTS),
    customerMessages: on(env.WHATSAPP_CUSTOMER_MESSAGES),
    inbound: on(env.WHATSAPP_INBOUND),
    dryRun: env.WHATSAPP_DRY_RUN?.trim().toLowerCase() !== "false",
    provider,
    publicDigits,
    staffRecipient: staffDigits ? `+${staffDigits}` : null,
    accessToken: text(env.WHATSAPP_ACCESS_TOKEN),
    phoneNumberId: phoneNumberId && ID.test(phoneNumberId) ? phoneNumberId : null,
    wabaId: wabaId && ID.test(wabaId) ? wabaId : null,
    appSecret: text(env.WHATSAPP_APP_SECRET),
    verifyToken: text(env.WHATSAPP_VERIFY_TOKEN),
    graphVersion: VERSION.test(graphVersion) ? graphVersion : DEFAULT_GRAPH_VERSION,
    graphBaseUrl: standIn && LOCAL_STAND_IN.test(standIn) ? standIn : "https://graph.facebook.com",
    workerSecret: workerSecret && workerSecret.length >= 32 ? workerSecret : null,
    templates: {
      ownerAlert: template(env.WHATSAPP_TEMPLATE_OWNER_ALERT),
      receipt: template(env.WHATSAPP_TEMPLATE_RECEIPT),
      confirmation: template(env.WHATSAPP_TEMPLATE_CONFIRMATION),
      dispatch: template(env.WHATSAPP_TEMPLATE_DISPATCH),
      locale: LOCALE.test(locale) ? locale : "en",
    },
    recipients: { allowAll, test: [...new Set(testRecipients)] },
    // Never once live: a stand-in template must not reach customers.
    testTemplate: !allowAll && testTemplateName ? { name: testTemplateName, locale: LOCALE.test(testTemplateLocale) ? testTemplateLocale : "en_US" } : null,
    retentionDays: Number.isFinite(retention) && retention >= 7 && retention <= 3650 ? retention : 180,
    publicOrigin: origin && /^https:\/\/[a-z0-9.-]+$/i.test(origin) ? origin.toLowerCase() : SITE_ORIGIN,
    problems,
  };

  if (on(env.WHATSAPP_CHAT_LINKS) && !publicDigits) problems.push("SUPPORT_WHATSAPP");
  if (text(env.WHATSAPP_GRAPH_VERSION) && !VERSION.test(graphVersion)) problems.push("WHATSAPP_GRAPH_VERSION (write it like v25.0)");
  if (testList.length !== testRecipients.length) problems.push("WHATSAPP_TEST_RECIPIENTS (digits with country code, separated by commas)");
  const sends = config.ownerAlerts || config.customerMessages || config.inbound;
  if (sends) {
    if (!config.workerSecret) problems.push("WHATSAPP_WORKER_SECRET");
    if (provider === "cloud") {
      if (!config.accessToken) problems.push("WHATSAPP_ACCESS_TOKEN");
      if (!config.phoneNumberId) problems.push("WHATSAPP_PHONE_NUMBER_ID");
    }
  }
  if (config.inbound && provider === "cloud") {
    if (!config.appSecret) problems.push("WHATSAPP_APP_SECRET");
    if (!config.verifyToken || config.verifyToken.length < 16) problems.push("WHATSAPP_VERIFY_TOKEN");
    if (!config.wabaId) problems.push("WHATSAPP_WABA_ID");
  }
  if (sends && !allowAll && config.recipients.test.length === 0) {
    problems.push("WHATSAPP_TEST_RECIPIENTS (nothing is sent until it lists your test phones)");
  }
  if (config.ownerAlerts && config.staffRecipient && !recipientAllowed(config, config.staffRecipient)) {
    problems.push("WHATSAPP_STAFF_RECIPIENT (not in WHATSAPP_TEST_RECIPIENTS)");
  }
  if (config.ownerAlerts && !config.staffRecipient) problems.push("WHATSAPP_STAFF_RECIPIENT");
  if (config.ownerAlerts && config.staffRecipient && senderDigits && config.staffRecipient === `+${senderDigits}`) {
    problems.push("WHATSAPP_STAFF_RECIPIENT (must differ from the business number)");
  }
  return config;
}

/** Whether a message may go to this number now: everyone once live, otherwise only the test phones. */
export function recipientAllowed(c: Pick<WhatsAppConfig, "recipients">, phone: string): boolean {
  if (c.recipients.allowAll) return true;
  // A hidden number (a business-scoped user ID) can't be on the test list: nothing goes to one while testing.
  if (isUserId(phone)) return false;
  const e164 = phone.startsWith("+") ? phone : `+${phone}`;
  return c.recipients.test.includes(e164);
}

/** True when anything should be queued for the worker at all. */
export const workerEnabled = (c: WhatsAppConfig) => !!c.workerSecret && (c.ownerAlerts || c.customerMessages || c.inbound);

/** What a page may know: no secrets, no staff number. */
export type PublicWhatsApp = { chatDigits: string | null; customerUpdates: boolean };

export function publicWhatsApp(c: WhatsAppConfig): PublicWhatsApp {
  return {
    chatDigits: c.chatLinks ? c.publicDigits : null,
    customerUpdates: c.customerMessages && workerEnabled(c),
  };
}
