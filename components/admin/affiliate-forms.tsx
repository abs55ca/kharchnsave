"use client";

import { useActionState } from "react";
import { createAffiliateLinkAction, updateAffiliateLinkAction } from "@/app/admin/affiliates/actions";
import type { AgentFormState } from "@/app/admin/agents/actions";
import { SubmitButton, useRequestAction } from "@/components/admin/agent-forms";
import { CopyButton } from "@/components/copy-button";
import { basisPointsToInput } from "@/lib/agents/code";

const INPUT =
  "h-11 w-full rounded-md border border-line bg-white px-3 text-sm focus:border-forest focus:outline-none focus-visible:outline-2 focus-visible:outline-forest";
const LABEL = "mb-1 block text-sm font-semibold";

export type AffiliateLinkRow = {
  id: string;
  name: string;
  token: string;
  discount_bp: number;
  active: boolean;
  version: number;
  created_at: string;
};

function Message({ state }: { state: AgentFormState }) {
  if (!state.message) return null;
  return (
    <p aria-live="polite" className={`text-sm ${state.ok ? "text-forest" : "font-medium text-danger"}`}>
      {state.message}
    </p>
  );
}

/** Make a new link: a name for your own list and the affiliate's discount. */
export function CreateAffiliateLinkForm() {
  const r = useRequestAction(createAffiliateLinkAction, { label: "New affiliate link", storageKey: "affiliate-link-create", resetOnDone: true });
  return (
    <form onSubmit={r.onSubmit} className="space-y-4 rounded-lg border border-line p-4 md:p-5">
      <h2 className="text-lg font-bold">New affiliate link</h2>
      <input type="hidden" name="requestId" value={r.requestId} />
      <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
        <div>
          <label htmlFor="affiliate-name" className={LABEL}>Affiliate’s name</label>
          <input id="affiliate-name" name="name" required maxLength={80} placeholder="e.g. Ahmed (Lahore)" className={INPUT} />
          <p className="mt-1 text-xs text-muted">Only you see this. It’s shown at the top of their page.</p>
        </div>
        <div>
          <label htmlFor="affiliate-discount" className={LABEL}>Their discount (%)</label>
          <input id="affiliate-discount" name="discount" required inputMode="decimal" defaultValue="25" className={INPUT} />
          <p className="mt-1 text-xs text-muted">Off the shop price, 0 to 90.</p>
        </div>
      </div>
      <SubmitButton r={r} label="Create link" busy="Creating…" className="btn btn-forest h-11" />
      <Message state={r.state} />
    </form>
  );
}

const INITIAL: AgentFormState = { ok: true, message: null };

/** One link: copy it, change its name or discount, turn it off or on, or give it a new address. */
export function AffiliateLinkCard({ link, url }: { link: AffiliateLinkRow; url: string }) {
  const [state, action, pending] = useActionState(updateAffiliateLinkAction, INITIAL);
  return (
    <li className={`rounded-lg border p-4 md:p-5 ${link.active ? "border-line" : "border-line bg-cream/60"}`}>
      <form action={action} className="space-y-4">
        <input type="hidden" name="id" value={link.id} />
        <input type="hidden" name="version" value={link.version} />
        <input type="hidden" name="active" value={String(link.active)} />
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-bold">{link.name}</h3>
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${link.active ? "bg-forest-soft text-forest" : "bg-line text-muted"}`}>
            {link.active ? "On" : "Off"}
          </span>
          <span className="text-sm text-muted">{basisPointsToInput(link.discount_bp)}% off</span>
        </div>

        {link.active ? (
          <div className="flex flex-wrap items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md bg-cream px-3 py-2 text-xs" title={url}>{url}</code>
            <CopyButton value={url} label="Copy link" className="btn btn-forest h-9 px-3 text-sm" />
            <a href={url} target="_blank" rel="noreferrer" className="btn btn-outline h-9 px-3 text-sm">Open</a>
          </div>
        ) : (
          <p className="text-sm text-muted">This link is off: it doesn’t open for anyone. Turn it on to use it again.</p>
        )}

        <div className="grid gap-3 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
          <div>
            <label htmlFor={`name-${link.id}`} className={LABEL}>Name</label>
            <input id={`name-${link.id}`} name="name" required maxLength={80} defaultValue={link.name} className={INPUT} />
          </div>
          <div>
            <label htmlFor={`discount-${link.id}`} className={LABEL}>Discount (%)</label>
            <input id={`discount-${link.id}`} name="discount" required inputMode="decimal" defaultValue={basisPointsToInput(link.discount_bp)} className={INPUT} />
          </div>
          <button type="submit" name="intent" value="save" disabled={pending} className="btn btn-forest h-11">
            {pending ? "Saving…" : "Save"}
          </button>
        </div>

        <div className="flex flex-wrap gap-2 border-t border-line pt-3">
          {link.active ? (
            <button type="submit" name="intent" value="off" disabled={pending} className="btn btn-outline h-9 px-3 text-sm">
              Turn off
            </button>
          ) : (
            <button type="submit" name="intent" value="on" disabled={pending} className="btn btn-outline h-9 px-3 text-sm">
              Turn on
            </button>
          )}
          <button
            type="submit"
            name="intent"
            value="renew"
            disabled={pending}
            className="btn btn-outline h-9 px-3 text-sm"
            onClick={(e) => {
              if (!window.confirm(`Make a new link for ${link.name}? The current link stops working straight away.`)) e.preventDefault();
            }}
          >
            New link (stop the old one)
          </button>
        </div>
        <Message state={state} />
      </form>
    </li>
  );
}
