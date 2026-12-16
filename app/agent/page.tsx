import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AgentSignOutButton } from "@/components/agent/agent-forms";
import { CopyButton } from "@/components/copy-button";
import { formatPercent } from "@/lib/agents/code";
import { AGENT_PAGE_SIZE, agentStatus, getDashboard, getPayouts, getReferrals, type AgentDashboard, type AgentPayouts, type AgentReferral, type AgentStatus } from "@/lib/agents/dashboard";
import { getAgentPageClient, type AgentAccess } from "@/lib/auth/agent";
import { formatPrice } from "@/lib/format";

export const metadata: Metadata = {
  title: "Your sales",
};

export default function AgentHomePage({ searchParams }: PageProps<"/agent">) {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Checking your access…</p>}>
      <AgentHome searchParams={searchParams} />
    </Suspense>
  );
}

const KARACHI = "Asia/Karachi";
const dateOnly = new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeZone: KARACHI });
const money = (paisa: number) => (paisa < 0 ? `−${formatPrice(-paisa / 100)}` : formatPrice(paisa / 100));
const pageNumber = (value: string | string[] | undefined) => {
  const n = Number(Array.isArray(value) ? value[0] : value);
  return Number.isInteger(n) && n >= 0 && n <= 10000 ? n : 0;
};

// Reads the session, so it renders per request behind the boundary and is
// never cached (the proxy also marks every /agent response no-store).
async function AgentHome({ searchParams }: Pick<PageProps<"/agent">, "searchParams">) {
  const { access, supabase } = await getAgentPageClient("/agent");
  if (!supabase || access.status !== "agent") return <AccessProblem access={access} />;
  const query = await searchParams;
  const referralPage = pageNumber(query.page);
  const payoutPage = pageNumber(query.payouts);

  let data: [AgentDashboard, { total: number; rows: AgentReferral[] }, AgentPayouts] | null = null;
  try {
    data = await Promise.all([getDashboard(supabase), getReferrals(supabase, referralPage), getPayouts(supabase, payoutPage)]);
  } catch (error) {
    console.error("[agent]", (error as Error).message);
  }
  if (!data) {
    return (
      <p role="alert" className="text-sm text-danger">
        Your figures couldn’t be loaded right now. <Link href="/agent" className="font-semibold link-underline">Try again</Link>
      </p>
    );
  }
  const [dashboard, referrals, payouts] = data;
  return <Dashboard dashboard={dashboard} referrals={referrals} payouts={payouts} referralPage={referralPage} payoutPage={payoutPage} />;
}

function AccessProblem({ access }: { access: AgentAccess }) {
  const text =
    access.status === "suspended"
      ? "Your agent access is paused. Ask the shop if you think this is a mistake. Your earnings are kept."
      : access.status === "not-agent"
        ? "This login isn’t a sales-agent account."
        : "We couldn’t check your access right now, so the agent area stays locked.";
  return (
    <section className="max-w-xl">
      <h1 className="text-2xl font-extrabold tracking-tight">Agent area</h1>
      <p className="mt-3 text-sm text-ink/85">{text}</p>
      <div className="mt-5 flex flex-wrap gap-2">
        {access.status === "unavailable" ? <Link href="/agent" className="btn btn-forest">Try again</Link> : null}
        <AgentSignOutButton />
      </div>
    </section>
  );
}

const STATUS_TONE: Record<AgentStatus["group"], string> = {
  pending: "bg-amber-100 text-amber-900",
  earned: "bg-forest-soft text-forest",
  paid: "bg-forest text-white",
  none: "bg-line text-muted",
};

function Dashboard({
  dashboard: d,
  referrals,
  payouts,
  referralPage,
  payoutPage,
}: {
  dashboard: AgentDashboard;
  referrals: { total: number; rows: AgentReferral[] };
  payouts: AgentPayouts;
  referralPage: number;
  payoutPage: number;
}) {
  const t = d.totals;
  const pending = t.awaiting_delivery_paisa + t.held_paisa + t.awaiting_payment_paisa + t.on_hold_paisa;
  const cards: [string, number, string][] = [
    ["Pending", pending, "Until 7 days after delivery, with no return"],
    ["Ready to be paid", t.available_paisa, "In your next payout"],
    ["Paid to you", t.paid_paisa, "All payouts so far"],
  ];
  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="eyebrow text-muted">Kharch n Save sales agent</p>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight md:text-3xl">Hi, {d.display_name}</h1>
        </div>
        <AgentSignOutButton />
      </header>

      <section aria-labelledby="code-heading" className="rounded-lg bg-cream p-5">
        <h2 id="code-heading" className="text-sm font-semibold text-muted">Your discount code</h2>
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <span className="font-mono text-3xl font-extrabold tracking-wider">{d.code}</span>
          <CopyButton value={d.code} label="Copy code" />
        </div>
        {d.code_enabled ? (
          <p className="mt-3 text-sm">
            Customers get <strong>{formatPercent(d.discount_bp)} off</strong>
            {d.applies_to_sale_items === false ? " (not on items already on sale)" : ""} at checkout. You earn{" "}
            <strong>{d.commission_bp === null ? "—" : formatPercent(d.commission_bp)}</strong> of each product sold with your code.
          </p>
        ) : (
          <p className="mt-3 text-sm font-medium text-danger">Your code isn’t being accepted at checkout at the moment. Ask the shop.</p>
        )}
      </section>

      <section aria-labelledby="earnings-heading">
        <h2 id="earnings-heading" className="text-lg font-bold">Your commission</h2>
        <dl className="mt-3 grid gap-3 sm:grid-cols-3">
          {cards.map(([label, value, hint]) => (
            <div key={label} className="rounded-lg border border-line p-4">
              <dt className="text-sm font-semibold text-muted">{label}</dt>
              <dd className="mt-1 text-2xl font-extrabold">{money(value)}</dd>
              <dd className="mt-0.5 text-xs text-muted">{hint}</dd>
            </div>
          ))}
        </dl>
        {t.outstanding_adjustments_paisa !== 0 ? (
          <p className="mt-2 text-sm">
            Adjustment for your next payout:{" "}
            <strong className={t.outstanding_adjustments_paisa < 0 ? "text-danger" : ""}>{money(t.outstanding_adjustments_paisa)}</strong>
          </p>
        ) : null}
        <p className="mt-2 text-xs text-muted">
          Commission is pending until 7 days after the customer receives the order. If they return it, there’s no commission on it.
        </p>
      </section>

      <section aria-labelledby="sales-heading">
        <h2 id="sales-heading" className="text-lg font-bold">Your sales</h2>
        {referrals.rows.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No sales with your code yet. Share it with customers to start earning.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {referrals.rows.map((r) => {
              const status = agentStatus(r.state);
              const detail = r.state === "held" && r.release_at ? `Earned on ${dateOnly.format(new Date(r.release_at))} if not returned` : status.detail;
              return (
                <li key={r.order_number} className="rounded-lg border border-line p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold">
                        {r.order_number} <span className="font-normal text-muted">· {dateOnly.format(new Date(r.placed_at))}</span>
                      </p>
                      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                        <span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS_TONE[status.group]}`}>{status.label}</span>
                        {detail ? <span className="text-muted">{detail}</span> : null}
                      </p>
                    </div>
                    <p className="text-right">
                      <span className="block text-xs text-muted">Commission</span>
                      <span className={`text-lg font-extrabold ${status.group === "none" ? "text-muted line-through" : ""}`}>
                        {money(r.commission_paisa)}
                      </span>
                    </p>
                  </div>
                  <ul className="mt-3 divide-y divide-line border-t border-line text-sm">
                    {r.products.map((p) => (
                      <li key={p.item_code + p.size_eu} className="flex flex-wrap justify-between gap-x-3 py-2">
                        <span>
                          <span className={p.returned ? "text-muted line-through" : ""}>
                            {p.brand.toLowerCase() === "unbranded" ? "" : `${p.brand} `}
                            {p.name}
                            <span className="text-muted"> · EU {p.size_eu}{p.quantity > 1 ? ` · ${p.quantity} pairs` : ""}</span>
                          </span>
                          {p.returned ? <span className="ml-2 text-xs font-semibold text-danger">Returned</span> : null}
                        </span>
                        <span className="text-muted">
                          {money(p.line_total_paisa - p.discount_paisa)}
                          {!p.eligible
                            ? " · no commission (sale item)"
                            : status.group === "none" || p.returned
                              ? " · no commission"
                              : <> · you earn <strong className="text-ink">{money(p.commission_paisa)}</strong></>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
        )}
        <Pager total={referrals.total} page={referralPage} param="page" other={{ payouts: payoutPage }} />
      </section>

      {payouts.payouts.length > 0 || payouts.adjustments.length > 0 ? (
        <section aria-labelledby="payouts-heading">
          <h2 id="payouts-heading" className="text-lg font-bold">Payments to you</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {payouts.payouts.map((p, i) => (
              <li key={i} className="flex justify-between gap-3 rounded-md border border-line p-3">
                <span>
                  {dateOnly.format(new Date(p.paid_on))} · {p.orders} {p.orders === 1 ? "sale" : "sales"}
                  {p.reference ? <span className="block text-xs text-muted">Ref. {p.reference}</span> : null}
                </span>
                <span className="font-semibold">{money(p.amount_paisa)}</span>
              </li>
            ))}
            {payouts.adjustments.map((a, i) => (
              <li key={`a${i}`} className="flex justify-between gap-3 rounded-md border border-line p-3">
                <span>
                  {a.reason}
                  <span className="block text-xs text-muted">
                    {dateOnly.format(new Date(a.created_at))} · {a.settled ? "settled in a payout" : "applies to your next payout"}
                  </span>
                </span>
                <span className={a.amount_paisa < 0 ? "font-semibold text-danger" : "font-semibold"}>{money(a.amount_paisa)}</span>
              </li>
            ))}
          </ul>
          <Pager total={payouts.total} page={payoutPage} param="payouts" other={{ page: referralPage }} />
        </section>
      ) : null}
    </div>
  );
}

function Pager({ total, page, param, other }: { total: number; page: number; param: string; other: Record<string, number> }) {
  const pages = Math.ceil(total / AGENT_PAGE_SIZE);
  if (pages <= 1) return null;
  const href = (p: number) => `/agent?${new URLSearchParams({ ...Object.fromEntries(Object.entries(other).map(([k, v]) => [k, String(v)])), [param]: String(p) })}`;
  return (
    <nav aria-label="Pages" className="mt-3 flex items-center gap-3 text-sm">
      {page > 0 ? <Link href={href(page - 1)} prefetch={false} className="font-semibold text-forest link-underline">← Newer</Link> : null}
      <span className="text-muted">Page {page + 1} of {pages}</span>
      {page + 1 < pages ? <Link href={href(page + 1)} prefetch={false} className="font-semibold text-forest link-underline">Older →</Link> : null}
    </nav>
  );
}
