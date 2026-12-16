import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { AffiliateCatalogue, type AffiliateShoe } from "@/components/affiliate/affiliate-catalogue";
import { AFFILIATE_TOKEN_PATTERN, affiliatePrice, sizesInStock, whatsappText } from "@/lib/affiliates/links";
import { formatPercent } from "@/lib/agents/code";
import { getAllProducts, sortProducts } from "@/lib/catalog/catalog";
import { CONDITION_LABELS } from "@/lib/catalog/labels";
import { isInStock, productHref } from "@/lib/catalog/product-utils";
import { getSupabase } from "@/lib/supabase/server";

/*
 * An affiliate's private catalogue (supabase/migrations/20261216120000_affiliate_links.sql).
 * The address carries the link's secret token; the page checks it on every
 * visit, so a link that's turned off or replaced stops opening at once. Never
 * indexed (the root layout says noindex) and the address isn't sent on as a
 * referrer.
 */

export const metadata: Metadata = {
  title: "Shoes for affiliates",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function AffiliatePage({ params }: PageProps<"/affiliate/[token]">) {
  return (
    <div className="container-page py-6 md:py-8">
      <Suspense fallback={<p className="text-sm text-muted">Loading the shoes…</p>}>
        <Catalogue params={params} />
      </Suspense>
    </div>
  );
}

async function Catalogue({ params }: Pick<PageProps<"/affiliate/[token]">, "params">) {
  const { token } = await params;
  if (!AFFILIATE_TOKEN_PATTERN.test(token)) notFound();
  // Checked on every visit (a link turned off stops at once): never during a prerender.
  await connection();
  const { data, error } = await getSupabase().rpc("affiliate_link", { p_token: token });
  if (error) {
    console.error("[affiliate] Checking a link failed:", error.code);
    return <p role="alert" className="text-sm text-danger">This page couldn’t be loaded right now. Try again in a moment.</p>;
  }
  const link = data as { name: string; discount_bp: number } | null;
  if (!link) notFound();

  const products = sortProducts((await getAllProducts()).filter(isInStock), "newest");
  const shoes: AffiliateShoe[] = products.map((p) => ({
    id: p.id,
    brand: p.brand,
    name: p.name,
    condition: CONDITION_LABELS[p.condition],
    sizes: sizesInStock(p),
    sections: p.department === "unisex" ? ["men", "women"] : [p.department],
    shopPrice: p.price,
    yourPrice: affiliatePrice(p.price, link.discount_bp),
    images: p.images.map((i) => ({ src: i.src, alt: i.alt, width: i.width, height: i.height })),
    text: whatsappText(p),
    href: productHref(p),
  }));

  return (
    <>
      <header className="mb-6">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">For {link.name}</p>
        <h1 className="mt-1 text-2xl font-extrabold tracking-tight md:text-3xl">Shoes to sell</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted">
          Every shoe in stock right now. <strong className="text-ink">Your price</strong> is the shop price less{" "}
          {formatPercent(link.discount_bp)}. Tap <strong className="text-ink">Send on WhatsApp</strong> to send a shoe’s photos
          with its name, condition and size, then add your own price. Message us to buy a pair. Please don’t share this link.
        </p>
      </header>
      <AffiliateCatalogue shoes={shoes} discount={formatPercent(link.discount_bp)} />
    </>
  );
}
