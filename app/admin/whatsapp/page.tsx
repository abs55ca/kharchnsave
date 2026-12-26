import type { Metadata } from "next";
import Link from "@/components/admin/admin-link";
import { randomUUID } from "node:crypto";
import { Suspense } from "react";
import { AccessNotice } from "@/components/admin/access-notice";
import { AdminNav } from "@/components/admin/admin-nav";
import { WhatsAppActionForm } from "@/components/admin/whatsapp-action-form";
import {
  FALLBACK_LABELS,
  JOB_LABELS,
  STATUS_LABELS,
  getConversation,
  getWhatsAppHealth,
  getWhatsAppSettings,
  listConversations,
  listOpenDrafts,
  listProblemJobs,
  optedOut,
  whatsappWarnings,
  windowOpen,
  type ContactRow,
  type DraftRow,
} from "@/lib/admin/whatsapp";
import { getAdminPageClient } from "@/lib/auth/admin";
import { formatPrice } from "@/lib/format";
import { getWhatsAppConfig, type WhatsAppConfig } from "@/lib/whatsapp/config";
import { chatDetail, chatName, isChatAddress, isUserId, maskPhone } from "@/lib/whatsapp/phone";

export const metadata: Metadata = {
  title: "WhatsApp",
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const TABS = {
  inbox: "Inbox",
  drafts: "Order drafts",
  problems: "Problems",
  settings: "Settings",
} as const;
type Tab = keyof typeof TABS;

const INPUT =
  "w-full rounded-md border border-line bg-white px-3 text-sm focus:border-forest focus:outline-none focus-visible:outline-2 focus-visible:outline-forest";
const LABEL = "mb-1 block text-sm font-semibold";
const dateTime = new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi" });
const when = (iso: string | null) => (iso ? dateTime.format(new Date(iso)) : "—");
const rupees = (paisa: number) => formatPrice(paisa / 100);
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default function WhatsAppPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading…</p>}>
      <WhatsApp searchParams={searchParams} />
    </Suspense>
  );
}

async function WhatsApp({ searchParams }: { searchParams: SearchParams }) {
  const query = await searchParams;
  const rawTab = one(query.tab);
  const tab: Tab = rawTab in TABS ? (rawTab as Tab) : "inbox";
  // A conversation: a phone number, or a business-scoped user ID when the number is hidden.
  const phone = isChatAddress(one(query.phone)) ? one(query.phone) : null;
  const href = `/admin/whatsapp?tab=${tab}${phone ? `&phone=${encodeURIComponent(phone)}` : ""}`;
  const { access, supabase } = await getAdminPageClient(href);
  if (!supabase) return <AccessNotice access={access} retryHref={href} />;

  const config = getWhatsAppConfig();
  const health = await getWhatsAppHealth(supabase);
  const warnings = whatsappWarnings(health, config);

  const filter = one(query.filter) === "needs_reply" ? "needs_reply" : "all";
  type Data =
    | { tab: "inbox"; list: ContactRow[]; convo: Awaited<ReturnType<typeof getConversation>> | null }
    | { tab: "drafts"; drafts: DraftRow[] }
    | { tab: "problems"; jobs: Awaited<ReturnType<typeof listProblemJobs>> }
    | { tab: "settings"; settings: Awaited<ReturnType<typeof getWhatsAppSettings>> }
    | null;
  let data: Data = null;
  try {
    if (tab === "inbox") {
      const [list, convo] = await Promise.all([listConversations(supabase, filter), phone ? getConversation(supabase, phone) : null]);
      data = { tab, list, convo };
    } else if (tab === "drafts") {
      data = { tab, drafts: await listOpenDrafts(supabase) };
    } else if (tab === "problems") {
      data = { tab, jobs: await listProblemJobs(supabase) };
    } else {
      data = { tab, settings: await getWhatsAppSettings(supabase) };
    }
  } catch (error) {
    console.error("[admin]", (error as Error).message);
  }
  const body =
    data === null ? (
      <p role="alert" className="mt-6 text-sm text-danger">This couldn’t be loaded right now.</p>
    ) : data.tab === "inbox" ? (
      <Inbox list={data.list} filter={filter} phone={phone} convo={data.convo} config={config} />
    ) : data.tab === "drafts" ? (
      <Drafts drafts={data.drafts} />
    ) : data.tab === "problems" ? (
      <Problems jobs={data.jobs} />
    ) : (
      <Settings settings={data.settings} config={config} health={health} />
    );

  return (
    <>
      <AdminNav current="whatsapp" email={access.email} />
      <h1 className="text-2xl font-extrabold tracking-tight md:text-3xl">WhatsApp</h1>
      <p className="mt-1 text-sm text-muted">
        {config.provider === "cloud" ? "WhatsApp Cloud API" : "Mock provider (nothing reaches WhatsApp)"}
        {config.dryRun ? " · dry run: nothing is sent" : ""}
        {config.recipients.allowAll ? "" : ` · testing mode: only ${config.recipients.test.length} test phone${config.recipients.test.length === 1 ? "" : "s"} can receive messages`}
      </p>
      {warnings.length > 0 ? (
        <div role="alert" className="mt-4 max-w-3xl rounded-md border border-danger/30 p-4 text-sm">
          <ul className="list-disc space-y-1 pl-5 text-danger">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <nav aria-label="WhatsApp sections" className="mt-6 flex flex-wrap gap-1 border-b border-line">
        {(Object.keys(TABS) as Tab[]).map((key) => (
          <Link
            key={key}
            href={`/admin/whatsapp?tab=${key}`}
            aria-current={key === tab ? "page" : undefined}
            className={`-mb-px inline-flex h-10 items-center border-b-2 px-3 text-sm font-semibold ${
              key === tab ? "border-forest text-forest" : "border-transparent text-muted hover:text-ink"
            }`}
          >
            {TABS[key]}
          </Link>
        ))}
      </nav>
      {body}
    </>
  );
}

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

function Inbox({
  list,
  filter,
  phone,
  convo,
  config,
}: {
  list: ContactRow[];
  filter: "all" | "needs_reply";
  phone: string | null;
  convo: Awaited<ReturnType<typeof getConversation>> | null;
  config: WhatsAppConfig;
}) {
  return (
    <div className="mt-6 grid gap-6 lg:grid-cols-[300px_1fr] lg:items-start">
      <aside aria-label="Conversations" className="rounded-lg border border-line">
        <div className="flex gap-3 border-b border-line px-3 py-2 text-xs font-semibold">
          <Link href="/admin/whatsapp?tab=inbox" aria-current={filter === "all" ? "page" : undefined} className={filter === "all" ? "text-forest" : "text-muted"}>
            All
          </Link>
          <Link
            href="/admin/whatsapp?tab=inbox&filter=needs_reply"
            aria-current={filter === "needs_reply" ? "page" : undefined}
            className={filter === "needs_reply" ? "text-forest" : "text-muted"}
          >
            Needs a reply
          </Link>
        </div>
        {list.length === 0 ? (
          <p className="p-4 text-sm text-muted">No conversations yet.</p>
        ) : (
          <ul className="max-h-[70vh] divide-y divide-line overflow-y-auto">
            {list.map((c) => (
              <li key={c.phone}>
                <Link
                  href={`/admin/whatsapp?tab=inbox&phone=${encodeURIComponent(c.phone)}`}
                  aria-current={c.phone === phone ? "page" : undefined}
                  className={`block px-3 py-2.5 text-sm ${c.phone === phone ? "bg-cream" : "hover:bg-cream"}`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold">{chatName(c)}</span>
                    {c.unread > 0 ? <span className="rounded-full bg-forest px-2 text-xs font-bold text-white">{c.unread}</span> : null}
                  </span>
                  <span className="block text-xs text-muted">
                    {chatDetail(c)} · {when(c.last_message_at)}
                    {c.handoff_requested_at && c.needs_reply ? " · asked for a person" : ""}
                    {c.takeover_by ? " · staff handling" : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </aside>
      {phone && convo ? <Conversation phone={phone} convo={convo} config={config} /> : <p className="text-sm text-muted">Choose a conversation.</p>}
    </div>
  );
}

function Conversation({ phone, convo, config }: { phone: string; convo: Awaited<ReturnType<typeof getConversation>>; config: WhatsAppConfig }) {
  const c = convo.contact;
  const open = windowOpen(c);
  const openDraft = convo.drafts.find((d) => d.status === "draft" || d.status === "quoted" || d.status === "accepted") ?? null;
  return (
    <section aria-labelledby="convo-heading" className="space-y-5" data-testid="conversation">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="convo-heading" className="text-lg font-bold">{chatName(c ?? { phone })}</h2>
          <p className="text-sm text-muted">
            {chatDetail(c ?? { phone })} · window {open ? `open until ${when(new Date(Date.parse(c!.last_inbound_at!) + 24 * 3600_000).toISOString())}` : "closed"}
            {optedOut(c) ? " · said STOP" : ""}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {c?.takeover_by ? (
            <WhatsAppActionForm action="resume" fields={{ phone }} submitLabel="Hand back to automatic replies" className="" />
          ) : (
            <WhatsAppActionForm action="takeover" fields={{ phone }} submitLabel="Take over (pause automatic replies)" className="" />
          )}
          {c?.needs_reply || (c?.unread ?? 0) > 0 ? <WhatsAppActionForm action="read" fields={{ phone }} submitLabel="Mark handled" className="" /> : null}
        </div>
      </header>

      <ol className="max-h-[50vh] space-y-2 overflow-y-auto rounded-lg bg-cream p-3 text-sm" aria-label="Messages">
        {convo.messages.length === 0 ? <li className="text-muted">No messages yet.</li> : null}
        {convo.messages.map((m) => (
          <li key={m.id} className={`flex ${m.direction === "out" ? "justify-end" : "justify-start"}`}>
            <div className={`max-w-[85%] rounded-lg px-3 py-2 ${m.direction === "out" ? "bg-white" : "bg-lime/40"}`}>
              <p className="whitespace-pre-wrap">{m.body ?? <span className="italic text-muted">(text cleared after the retention period)</span>}</p>
              <p className="mt-1 text-[11px] text-muted">
                {when(m.created_at)} · {m.direction === "out" ? `${m.kind} · ${m.status}${m.provider_message_id?.startsWith("mock.") ? " (mock)" : ""}` : "received"}
                {m.error_code ? ` · error ${m.error_code}` : ""}
              </p>
            </div>
          </li>
        ))}
      </ol>

      <WhatsAppActionForm action="reply" fields={{ phone, requestId: randomUUID() }} submitLabel="Send reply" tone="forest" disabled={!open || !config.workerSecret}>
        <label className={LABEL} htmlFor="reply-text">Reply</label>
        <textarea id="reply-text" name="text" rows={3} maxLength={4000} required className={`${INPUT} py-2`} disabled={!open} />
        {!open ? (
          <p className="text-xs text-danger">
            More than 24 hours since this customer’s last message: WhatsApp only allows approved templates now. Wait for them to write, or call them.
          </p>
        ) : (
          <p className="text-xs text-muted">Sending a reply takes the conversation over (automatic replies pause).</p>
        )}
      </WhatsAppActionForm>

      <DraftEditor phone={phone} draft={openDraft} open={open} />
      {convo.drafts.filter((d) => d !== openDraft).length ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">Earlier drafts</summary>
          <ul className="mt-2 space-y-1 text-xs">
            {convo.drafts.filter((d) => d !== openDraft).map((d) => (
              <li key={d.id}>
                {when(d.created_at)} · {d.status}
                {d.order_id ? (
                  <>
                    {" · "}
                    <Link href={`/admin/orders/${d.order_id}`} className="font-semibold text-forest link-underline">order</Link>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function DraftEditor({ phone, draft, open }: { phone: string; draft: DraftRow | null; open: boolean }) {
  const d = draft;
  // A hidden number: the draft stays with this chat, and staff must enter the delivery number.
  const hidden = isUserId(phone);
  const local = (e164: string | null | undefined) => (e164?.startsWith("+923") ? `0${e164.slice(3)}` : "");
  const pk = d ? local(d.customer.phone ?? d.phone) : hidden ? "" : local(phone);
  return (
    <section aria-labelledby="draft-heading" className="rounded-lg border border-line p-4 text-sm" data-testid="draft-editor">
      <h3 id="draft-heading" className="font-bold">{d ? `Order draft (${d.status})` : "Start an order from this chat"}</h3>
      <p className="mt-1 text-xs text-muted">
        SKUs and quantities only: prices, stock and delivery always come from a live quote, and the customer must accept it.
      </p>
      {d?.status === "accepted" ? (
        <p className="mt-2 text-xs text-danger">Accepted but not placed yet (the last attempt didn’t finish). Record the acceptance again to retry safely.</p>
      ) : null}
      <WhatsAppActionForm
        action="draft_save"
        fields={{ draftId: d?.id ?? "", version: d?.version ?? "", ...(hidden ? { chat: phone } : {}) }}
        submitLabel={d ? "Save changes" : "Create draft"}
        className="mt-3 space-y-3"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className={LABEL} htmlFor="d-lines">Items (one SKU per line, e.g. “KNS-1042-42 x1”)</label>
            <textarea id="d-lines" name="lines" rows={3} required className={`${INPUT} py-2 font-mono`}
              defaultValue={d?.lines.map((l) => `${l.sku} x${l.quantity}`).join("\n") ?? ""} />
          </div>
          <div>
            <label className={LABEL} htmlFor="d-phone">Mobile number (delivery)</label>
            <input id="d-phone" name="phone" className={`${INPUT} h-10`} defaultValue={pk} required aria-describedby={hidden ? "d-phone-hint" : undefined} />
            {hidden ? (
              <p id="d-phone-hint" className="mt-1 text-xs text-muted">This customer’s number is hidden on WhatsApp: ask them for it.</p>
            ) : null}
          </div>
          <div>
            <label className={LABEL} htmlFor="d-name">Name</label>
            <input id="d-name" name="name" className={`${INPUT} h-10`} maxLength={80} defaultValue={d?.customer.name ?? ""} />
          </div>
          <div>
            <label className={LABEL} htmlFor="d-city">City</label>
            <input id="d-city" name="city" className={`${INPUT} h-10`} maxLength={60} defaultValue={d?.customer.city ?? ""} />
          </div>
          <div>
            <label className={LABEL} htmlFor="d-landmark">Landmark (optional)</label>
            <input id="d-landmark" name="landmark" className={`${INPUT} h-10`} maxLength={100} defaultValue={d?.customer.landmark ?? ""} />
          </div>
          <div className="sm:col-span-2">
            <label className={LABEL} htmlFor="d-address">Address</label>
            <textarea id="d-address" name="address" rows={2} maxLength={300} className={`${INPUT} py-2`} defaultValue={d?.customer.address ?? ""} />
          </div>
          <div className="sm:col-span-2">
            <label className={LABEL} htmlFor="d-note">Delivery note (optional)</label>
            <input id="d-note" name="note" className={`${INPUT} h-10`} maxLength={200} defaultValue={d?.customer.note ?? ""} />
          </div>
        </div>
      </WhatsAppActionForm>

      {d ? (
        <div className="mt-4 space-y-3 border-t border-line pt-4">
          {d.quote ? <QuoteView draft={d} /> : null}
          <div className="flex flex-wrap items-start gap-3">
            {d.status === "draft" || d.status === "quoted" ? (
              <WhatsAppActionForm action="draft_quote" fields={{ draftId: d.id, version: d.version }} submitLabel={d.quote ? "Quote again" : "Get live quote"} className="" />
            ) : null}
            {d.status === "quoted" ? (
              <WhatsAppActionForm action="draft_send" fields={{ draftId: d.id, version: d.version }} submitLabel="Send quote on WhatsApp" tone="forest" disabled={!open} className="" />
            ) : null}
            {d.status === "quoted" || d.status === "accepted" ? (
              <WhatsAppActionForm
                action="draft_accept"
                fields={{ draftId: d.id, version: d.version, quoteVersion: d.quote_version }}
                submitLabel="Customer accepted: place order"
                confirmText="Only if the customer clearly accepted THIS quote (items, total, address). Place the order now?"
                className=""
              />
            ) : null}
            {d.status === "draft" || d.status === "quoted" ? (
              <WhatsAppActionForm action="draft_cancel" fields={{ draftId: d.id, version: d.version }} submitLabel="Cancel draft" tone="danger" className="" />
            ) : null}
          </div>
          {d.status === "quoted" && !open ? <p className="text-xs text-danger">The 24-hour window is closed: the quote can’t be sent on WhatsApp.</p> : null}
        </div>
      ) : null}
    </section>
  );
}

function QuoteView({ draft }: { draft: DraftRow }) {
  const q = draft.quote!;
  return (
    <div className="rounded-md bg-cream p-3" data-testid="draft-quote">
      <p className="font-semibold">
        Quote v{draft.quote_version} · {when(draft.quoted_at)} {q.exact ? "" : <span className="text-danger">· not exact (fix before sending)</span>}
      </p>
      {q.stale_reason ? <p className="text-xs text-danger">Placing it failed ({q.stale_reason.replace(/_/g, " ")}): quote again.</p> : null}
      <ul className="mt-2 space-y-1">
        {q.lines.map((l) => (
          <li key={l.sku} className="flex justify-between gap-3">
            <span>
              {l.quantity} × {l.name ?? l.sku} {l.size_eu ? `EU ${l.size_eu}` : ""} <span className="text-muted">({l.sku})</span>
              {l.status !== "ok" ? <span className="text-danger"> · {l.status.replace(/_/g, " ")}{l.status === "reduced" ? ` to ${l.allowed_quantity}` : ""}</span> : null}
            </span>
            <span>{l.unit_price_paisa !== null ? rupees(l.unit_price_paisa * l.quantity) : "—"}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2">
        Delivery: {q.delivery_status === "ok" ? (q.delivery_paisa ? rupees(q.delivery_paisa) : "Free") : <span className="text-danger">{q.delivery_status.replace(/_/g, " ")}</span>} ·{" "}
        <span className="font-semibold">Total {rupees(q.total_paisa)}</span>
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Drafts, problems, settings
// ---------------------------------------------------------------------------

function Drafts({ drafts }: { drafts: DraftRow[] }) {
  if (drafts.length === 0) return <p className="mt-6 text-sm text-muted">No open drafts. Start one from a conversation in the Inbox.</p>;
  return (
    <ul className="mt-4 divide-y divide-line text-sm">
      {drafts.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <span>
            <span className="font-semibold">{d.customer.name || (isUserId(d.phone) ? "Number hidden" : d.phone)}</span>
            <span className="text-muted"> · {d.lines.length} item(s) · {d.status}{d.quote ? ` · ${rupees(d.quote.total_paisa)}` : ""} · {when(d.updated_at)}</span>
          </span>
          <Link href={`/admin/whatsapp?tab=inbox&phone=${encodeURIComponent(d.phone)}`} className="font-semibold text-forest link-underline">Open</Link>
        </li>
      ))}
    </ul>
  );
}

function Problems({ jobs }: { jobs: Awaited<ReturnType<typeof listProblemJobs>> }) {
  if (jobs.length === 0) return <p className="mt-6 text-sm text-muted">No failed or uncertain messages in the last 7 days.</p>;
  return (
    <ul className="mt-4 space-y-3 text-sm" data-testid="problem-jobs">
      {jobs.map((j) => (
        <li key={j.id} className="rounded-md border border-line p-3">
          <p>
            <span className="font-semibold">{JOB_LABELS[j.kind] ?? j.kind}</span> · {STATUS_LABELS[j.status]} · {when(j.updated_at)}
            {j.order_id ? (
              <>
                {" · "}
                <Link href={`/admin/orders/${j.order_id}`} className="font-semibold text-forest link-underline">order</Link>
              </>
            ) : null}
            {j.fallback ? ` · ${FALLBACK_LABELS[j.fallback] ?? j.fallback}` : ""}
          </p>
          {j.last_error ? <p className="mt-1 text-muted">{j.last_error}</p> : null}
          {j.status === "uncertain" ? (
            <p className="mt-1 text-xs text-danger">It may or may not have arrived. Check the WhatsApp app before sending it again.</p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            <WhatsAppActionForm action="resolve" fields={{ jobId: j.id, how: "resend" }} submitLabel="Send again" className="" />
            {j.status === "uncertain" ? <WhatsAppActionForm action="resolve" fields={{ jobId: j.id, how: "mark_sent" }} submitLabel="It arrived: mark sent" className="" /> : null}
            <WhatsAppActionForm action="resolve" fields={{ jobId: j.id, how: "cancel" }} submitLabel="Dismiss" className="" />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Settings({
  settings,
  config,
  health,
}: {
  settings: Awaited<ReturnType<typeof getWhatsAppSettings>>;
  config: WhatsAppConfig;
  health: Awaited<ReturnType<typeof getWhatsAppHealth>>;
}) {
  const flags: [string, boolean][] = [
    ["WHATSAPP_CHAT_LINKS (wa.me links on the shop)", config.chatLinks],
    ["WHATSAPP_OWNER_ALERTS (new-order alerts to staff)", config.ownerAlerts],
    ["WHATSAPP_CUSTOMER_MESSAGES (opt-in, tracking, confirmation, replies)", config.customerMessages],
    ["WHATSAPP_INBOUND (process customers’ messages)", config.inbound],
    ["WHATSAPP_DRY_RUN (nothing is sent)", config.dryRun],
  ];
  return (
    <div className="mt-6 grid gap-8 lg:grid-cols-2 lg:items-start">
      <section aria-labelledby="auto-heading" className="rounded-lg border border-line p-4 text-sm">
        <h2 id="auto-heading" className="font-bold">Automation</h2>
        {settings ? (
          <WhatsAppActionForm action="settings" fields={{ version: settings.version }} submitLabel="Save" className="mt-3 space-y-3">
            <label className="flex items-start gap-2">
              <input type="checkbox" name="autoReplies" defaultChecked={settings.auto_replies} className="mt-1" />
              <span>
                <span className="font-semibold">Automatic replies</span>: order status for a verified sender, the help menu.
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" name="autoTracking" defaultChecked={settings.auto_tracking} className="mt-1" />
              <span>
                <span className="font-semibold">Send tracking automatically</span> once an order is dispatched with a tracking number (customers who
                agreed to WhatsApp updates only). Shares one send with the button on the order page.
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" name="proactive" defaultChecked={settings.proactive_confirmation} className="mt-1" />
              <span>
                <span className="font-semibold">Ask customers to confirm pending orders</span> on WhatsApp (customers who agreed only; once per order). Needs
                an approved template. Website orders are confirmed at checkout. Customers who opt in get a receipt automatically.
              </span>
            </label>
          </WhatsAppActionForm>
        ) : (
          <p className="mt-2 text-danger">Settings couldn’t be loaded.</p>
        )}
      </section>
      <section aria-labelledby="setup-heading" className="rounded-lg border border-line p-4 text-sm">
        <h2 id="setup-heading" className="font-bold">Website settings (Netlify environment)</h2>
        <ul className="mt-2 space-y-1">
          {flags.map(([label, on]) => (
            <li key={label}>
              <span className={on ? "font-semibold text-forest" : "text-muted"}>{on ? "On" : "Off"}</span> · {label}
            </li>
          ))}
          <li>Provider: {config.provider === "cloud" ? "Meta Cloud API" : "mock (nothing reaches WhatsApp)"}</li>
          <li>
            Templates: owner alert {config.templates.ownerAlert ?? "—"}, website receipt {config.templates.receipt ?? "—"}, confirmation {config.templates.confirmation ?? "—"}, dispatch{" "}
            {config.templates.dispatch ?? "—"} ({config.templates.locale})
          </li>
          <li>Graph API version: {config.graphVersion}</li>
          <li>
            Recipients:{" "}
            {config.recipients.allowAll ? (
              <span className="font-semibold">anyone (live)</span>
            ) : (
              <>
                testing mode, only {config.recipients.test.map((p) => maskPhone(p)).join(", ") || "nobody yet"} (WHATSAPP_TEST_RECIPIENTS)
                {config.testTemplate ? ` · stand-in template ${config.testTemplate.name} (${config.testTemplate.locale})` : ""}
              </>
            )}
          </li>
        </ul>
        {config.problems.length ? <p className="mt-2 text-danger">Missing: {config.problems.join(", ")}</p> : null}
        <h3 className="mt-4 font-semibold">Worker</h3>
        <p className="mt-1">
          Last success {when(health?.worker?.last_succeeded_at ?? null)}
          {health?.worker?.consecutive_failures ? <span className="text-danger"> · {health.worker.consecutive_failures} failure(s): {health.worker.last_error}</span> : null}
        </p>
        <p className="mt-2 text-xs text-muted">Changing these needs a new deploy. README, “WhatsApp”, explains each.</p>
      </section>
    </div>
  );
}
