import type { Metadata } from "next";
import { Suspense } from "react";
import { AccessNotice } from "@/components/admin/access-notice";
import { AdminNav } from "@/components/admin/admin-nav";
import { AffiliateLinkCard, CreateAffiliateLinkForm, type AffiliateLinkRow } from "@/components/admin/affiliate-forms";
import { RequestScope } from "@/components/admin/agent-forms";
import { getAdminPageClient } from "@/lib/auth/admin";
import { SITE_ORIGIN } from "@/lib/links";

export const metadata: Metadata = {
  title: "Affiliates",
};

export default function AffiliatesPage() {
  return (
    <Suspense fallback={<p className="text-sm text-muted">Loading…</p>}>
      <Affiliates />
    </Suspense>
  );
}

async function Affiliates() {
  const { access, supabase } = await getAdminPageClient("/admin/affiliates");
  if (!supabase) return <AccessNotice access={access} retryHref="/admin/affiliates" />;
  const { data, error } = await supabase.rpc("admin_list_affiliate_links");
  if (error) console.error("[admin] Listing affiliate links failed:", error.code);
  const links = (data ?? []) as AffiliateLinkRow[];

  return (
    <>
      <AdminNav current="affiliates" email={access.email} />
      <h1 className="text-2xl font-extrabold tracking-tight md:text-3xl">Affiliates</h1>
      <p className="mt-1 mb-6 max-w-2xl text-sm text-muted">
        A private link for each affiliate. It shows every shoe that’s in stock, with its photos, the shop price and their price
        (the shop price less their discount), and a button to send each shoe on WhatsApp. Only people with the link can open it;
        turn it off or make a new one at any time. Affiliates message you to buy: nothing here changes the shop’s prices or
        checkout.
      </p>
      <div className="max-w-3xl space-y-8">
        <RequestScope>
          <CreateAffiliateLinkForm />
        </RequestScope>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            The links couldn’t be loaded right now. If this is new, run the migration 20261216120000_affiliate_links.sql first.
          </p>
        ) : links.length === 0 ? (
          <p className="text-sm text-muted">No links yet.</p>
        ) : (
          <ul className="space-y-4">
            {links.map((link) => (
              <AffiliateLinkCard key={link.id} link={link} url={`${SITE_ORIGIN}/affiliate/${link.token}`} />
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
