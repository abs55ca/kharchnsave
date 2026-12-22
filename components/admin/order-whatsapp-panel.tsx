import { randomUUID } from "node:crypto";
import { CopyButton } from "@/components/copy-button";
import { OrderActionForm } from "@/components/admin/order-action-form";
import {
  FALLBACK_LABELS,
  JOB_LABELS,
  STATUS_LABELS,
  optedOut,
  trackingEligibility,
  windowOpen,
  type ContactRow,
  type OutboxRow,
  type PreferenceRow,
} from "@/lib/admin/whatsapp";
import type { AdminOrder } from "@/lib/admin/orders";
import type { WhatsAppConfig } from "@/lib/whatsapp/config";
import { trackingText } from "@/lib/whatsapp/messages";
import { maskPhone } from "@/lib/whatsapp/phone";

const dateTime = new Intl.DateTimeFormat("en-PK", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi" });
const when = (iso: string | null) => (iso ? dateTime.format(new Date(iso)) : "—");

/**
 * WhatsApp for one order: the customer's answer to the updates opt-in, the
 * staff alert's outcome, and "Send tracking on WhatsApp" with who it goes to,
 * whether it can be sent (and why not), exactly what it says, and what
 * happened to earlier sends. A copyable summary works without WhatsApp
 * being set up at all.
 */
export function OrderWhatsAppPanel({
  order,
  preference,
  contact,
  jobs,
  config,
}: {
  order: AdminOrder;
  preference: PreferenceRow | null;
  contact: ContactRow | null;
  jobs: OutboxRow[];
  config: WhatsAppConfig;
}) {
  const eligibility = trackingEligibility(order, preference, contact, config);
  const tracking = jobs.filter((j) => j.kind === "customer_tracking");
  const lastTracking = tracking.find((j) => j.status === "sent") ?? null;
  const ownerAlert = jobs.find((j) => j.kind === "owner_new_order") ?? null;
  const preview = order.tracking_number
    ? trackingText({ order_number: order.order_number, courier: order.courier, tracking_number: order.tracking_number, tracking_url: order.tracking_url })
    : null;
  const summary = [
    `Order ${order.order_number}`,
    order.courier ? `Courier: ${order.courier}` : null,
    order.tracking_number ? `Tracking ID: ${order.tracking_number}` : null,
    order.tracking_url ? `Track: ${order.tracking_url}` : null,
  ]
    .filter(Boolean)
    .join("\n");
  const form = (action: string) => ({ action, orderId: order.id, version: order.version, requestId: randomUUID() });

  return (
    <section aria-labelledby="whatsapp-heading" className="rounded-lg border border-line p-4 text-sm" data-testid="admin-order-whatsapp">
      <h2 id="whatsapp-heading" className="font-bold">WhatsApp</h2>
      <dl className="mt-2 space-y-1">
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-muted">Order updates:</dt>
          <dd>
            {preference === null
              ? "Not asked"
              : preference.opted_in
                ? `Agreed (${preference.source === "checkout" ? "at checkout" : "on the order page"}, ${when(preference.updated_at)})`
                : "Declined"}
            {optedOut(contact) ? <span className="text-danger"> · replied STOP {when(contact!.opted_out_at)}</span> : null}
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-2">
          <dt className="text-muted">24-hour window:</dt>
          <dd>{windowOpen(contact) ? `open (last message ${when(contact!.last_inbound_at)})` : "closed"}</dd>
        </div>
        {ownerAlert ? (
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted">Staff alert:</dt>
            <dd className={ownerAlert.status === "sent" ? "" : "text-danger"}>
              {STATUS_LABELS[ownerAlert.status]}
              {ownerAlert.delivery_status && ownerAlert.status === "sent" ? ` (${ownerAlert.delivery_status})` : ""}
              {ownerAlert.fallback ? ` · ${FALLBACK_LABELS[ownerAlert.fallback] ?? ownerAlert.fallback}` : ""}
              {ownerAlert.last_error && ownerAlert.status !== "sent" ? ` · ${ownerAlert.last_error}` : ""}
            </dd>
          </div>
        ) : null}
      </dl>

      <div className="mt-4 border-t border-line pt-4">
        <h3 className="font-semibold">Send tracking on WhatsApp</h3>
        <p className="mt-1">
          <span className="text-muted">To: </span>
          {order.customer_phone ? maskPhone(order.customer_phone) : "—"}
          {order.customer_name ? ` (${order.customer_name.split(" ")[0]})` : ""}
        </p>
        {preview ? <pre className="mt-2 whitespace-pre-wrap rounded-md bg-cream p-3 font-sans text-xs">{preview}</pre> : null}
        {eligibility.ok ? (
          <p className="mt-2 text-xs text-muted">{eligibility.note}</p>
        ) : (
          <p className="mt-2 text-xs text-danger" data-testid="whatsapp-disabled-reason">Can’t send: {eligibility.reason}</p>
        )}
        <div className="mt-3 flex flex-wrap items-start gap-3">
          {eligibility.ok && !lastTracking ? (
            <OrderActionForm {...form("whatsapp_tracking")} submitLabel="Send tracking on WhatsApp" tone="forest" />
          ) : null}
          {eligibility.ok && lastTracking ? (
            <OrderActionForm
              {...form("whatsapp_tracking_resend")}
              submitLabel="Resend tracking"
              confirmText="Send the tracking message again? It will be recorded in the order history."
            />
          ) : null}
          {summary && order.tracking_number ? <CopyButton value={summary} label="Copy tracking summary" /> : null}
        </div>
        {lastTracking ? (
          <p className="mt-2 text-xs text-muted">
            Last sent {when(lastTracking.sent_at)}
            {lastTracking.delivery_status ? ` · ${lastTracking.delivery_status}` : ""}
          </p>
        ) : null}
      </div>

      {jobs.length ? (
        <details className="mt-4 border-t border-line pt-3">
          <summary className="cursor-pointer font-semibold">Message log ({jobs.length})</summary>
          <ul className="mt-2 space-y-1.5 text-xs">
            {jobs.map((j) => (
              <li key={j.id}>
                <span className="font-semibold">{JOB_LABELS[j.kind] ?? j.kind}</span> · {STATUS_LABELS[j.status]}
                {j.delivery_status ? ` (${j.delivery_status})` : ""} · {when(j.sent_at ?? j.updated_at)}
                {j.payload?.trigger ? ` · ${String(j.payload.trigger)}` : ""}
                {j.payload?.resend ? " · resend" : ""}
                {j.provider_message_id?.startsWith("mock.") ? " · mock (not really sent)" : ""}
                {j.fallback ? ` · ${FALLBACK_LABELS[j.fallback] ?? j.fallback}` : ""}
                {j.last_error && j.status !== "sent" ? <span className="block text-muted">{j.last_error}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
