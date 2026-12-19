import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { getAllProducts } from "@/lib/catalog/catalog";
import { sectionQuery } from "@/lib/catalog/merchandising-links";
import { isInStock } from "@/lib/catalog/product-utils";
import { catalogHref } from "@/lib/catalog/query";
import { pluralize } from "@/lib/format";

export const metadata: Metadata = {
  title: "About",
  description:
    "Kharch n Save sells one-off pre-loved shoes for men and women and brand-new shoes for kids in Pakistan, with cash on delivery.",
};

/** What's in stock now; null if the catalogue can't be read (the page still renders). */
async function inStockCounts() {
  try {
    const products = (await getAllProducts()).filter(isInStock);
    return {
      preloved: products.filter((p) => p.status === "preloved").length,
      kids: products.filter((p) => p.department === "kids").length,
    };
  } catch {
    return null;
  }
}

export default async function AboutPage() {
  const counts = await inStockCounts();
  return (
    <div className="container-page py-6 md:py-8">
      <PageHeader title="About Kharch n Save" crumb="About" />
      <div className="max-w-2xl space-y-6 text-[15px] leading-relaxed text-ink/85">
        <p className="font-heading text-2xl font-extrabold leading-tight text-forest">
          Style Zyada. <span className="bg-lime px-1">Kharch Kam.</span>
        </p>

        <section aria-labelledby="buy-heading">
          <h2 id="buy-heading" className="text-lg font-bold text-ink">
            What you can buy today
          </h2>
          <ul className="mt-3 grid gap-3 sm:grid-cols-2">
            <li className="rounded-lg border border-line p-4">
              <p className="font-heading font-bold text-ink">Pre-loved shoes for men and women</p>
              <p className="mt-1 text-sm">
                One-off pairs, each in a single EU size.
                {counts ? ` ${pluralize(counts.preloved, "pair")} in stock now.` : ""}
              </p>
              <Link href={catalogHref({ types: ["preloved"], inStock: true })} className="mt-2 inline-block text-sm font-semibold text-forest link-underline">
                Shop pre-loved
              </Link>
            </li>
            <li className="rounded-lg border border-line p-4">
              <p className="font-heading font-bold text-ink">Brand-new shoes for kids</p>
              <p className="mt-1 text-sm">
                Everyday sneakers and light-up styles, with stock shown for every size.
                {counts ? ` ${pluralize(counts.kids, "style")} in stock now.` : ""}
              </p>
              <Link href={catalogHref(sectionQuery("kids"))} className="mt-2 inline-block text-sm font-semibold text-forest link-underline">
                Shop kids&apos;
              </Link>
            </li>
          </ul>
        </section>

        <section aria-labelledby="assess-heading">
          <h2 id="assess-heading" className="text-lg font-bold text-ink">
            How to judge a pre-loved pair
          </h2>
          <ol className="mt-3 list-decimal space-y-2 pl-5">
            <li>
              <strong className="text-ink">Size.</strong> Every pair is listed in its EU size. Check the{" "}
              <Link href="/size-guide" className="link-underline">size guide</Link> if you usually buy UK or US sizes.
            </li>
            <li>
              <strong className="text-ink">Condition.</strong> Each pair has one grade, from Premium+ to Good. The{" "}
              <Link href="/condition-guide" className="link-underline">condition guide</Link> explains each one.
            </li>
            <li>
              <strong className="text-ink">Photos.</strong> The photos show the exact pair you&apos;ll receive, so look through all
              of them. Any notes we&apos;ve written about its wear are on the product page.
            </li>
            <li>
              <strong className="text-ink">Price.</strong> What you see is what the pair costs. Delivery for your city is shown
              before you order: see <Link href="/delivery-returns" className="link-underline">delivery &amp; returns</Link>.
            </li>
          </ol>
        </section>

        <p className="text-sm text-muted">
          Coming later: China-branded shoes and clothing. See what&apos;s planned on our{" "}
          <Link href="/coming-soon" className="link-underline">
            Coming Soon
          </Link>{" "}
          page.
        </p>
      </div>
    </div>
  );
}
