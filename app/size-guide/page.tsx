import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { getAllProducts } from "@/lib/catalog/catalog";
import { sizeShortcutHref } from "@/lib/catalog/merchandising";
import { catalogHref } from "@/lib/catalog/query";
import { sizeAnchor, sizeGuideRows, type SizeGroup, type SizeGuideRow } from "@/lib/sizes";

export const metadata: Metadata = {
  title: "Size Guide",
  description:
    "EU, UK and US shoe size conversions for adults and kids, with approximate foot length and kids' ages, and how to measure a foot.",
};

const th = "px-3 py-2.5 text-left font-semibold";
const td = "px-3 py-2.5";

/** Sizes listed in the shop, by guide section. If the catalogue can't be read, the guide still shows its table. */
async function listedSizes(): Promise<Record<SizeGroup, number[]>> {
  try {
    const products = await getAllProducts();
    const sizes = (kids: boolean) =>
      [...new Set(products.filter((p) => (p.department === "kids") === kids).flatMap((p) => p.variants.map((v) => v.size)))];
    return { adult: sizes(false), kids: sizes(true) };
  } catch {
    return { adult: [], kids: [] };
  }
}

function Missing() {
  return (
    <span className="text-muted">
      <span aria-hidden="true">—</span>
      <span className="sr-only">Not measured yet</span>
    </span>
  );
}

function cell(value: number | string | null, suffix = "") {
  return value === null ? <Missing /> : `${value}${suffix}`;
}

function ShopLink({ row, group }: { row: SizeGuideRow; group: SizeGroup }) {
  if (!row.listed) return <>{row.eu}</>;
  // Adult rows open pre-loved pairs in that exact size (men's and women's); kids' rows the kids' range.
  const href =
    group === "kids"
      ? sizeShortcutHref("kids", row.eu)
      : catalogHref({ categories: ["men", "women"], types: ["preloved"], sizes: [row.eu], inStock: true });
  return (
    <Link href={href} className="link-underline" aria-label={`Shop EU ${row.eu}`}>
      {row.eu}
    </Link>
  );
}

export default async function SizeGuidePage() {
  const listed = await listedSizes();
  const adult = sizeGuideRows("adult", listed.adult);
  const kids = sizeGuideRows("kids", listed.kids);
  const gaps = [...adult, ...kids].some((r) => r.footCm === null);

  return (
    <div className="container-page py-6 md:py-8">
      <PageHeader
        title="Size Guide"
        intro="Every pair on Kharch n Save is listed in its EU size. Use these tables to compare UK and US sizes, or measure a foot and match its length."
      />

      <nav aria-label="On this page" className="mb-8 flex flex-wrap gap-2 text-sm">
        <a href="#adult-sizes" className="btn btn-outline h-11">Adult sizes</a>
        <a href="#kids-sizes" className="btn btn-outline h-11">Kids&apos; sizes</a>
        <a href="#measure" className="btn btn-outline h-11">How to measure</a>
      </nav>

      <div className="grid gap-10 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0 space-y-10">
          <section aria-labelledby="adult-sizes-heading" id="adult-sizes" className="scroll-mt-6">
            <h2 id="adult-sizes-heading" className="text-xl font-bold">
              Adult sizes
            </h2>
            <p className="mt-1 text-sm text-muted">Pre-loved men&apos;s, women&apos;s and unisex pairs. Underlined sizes are in the shop now.</p>
            <div className="relative mt-3 overflow-x-auto rounded-md border border-line">
              <table className="w-full min-w-[520px] text-sm">
                <caption className="sr-only">
                  Adult shoe sizes: EU with approximate UK, US men&apos;s and US women&apos;s sizes and foot length
                </caption>
                <thead className="bg-cream">
                  <tr>
                    <th scope="col" className={th}>EU</th>
                    <th scope="col" className={th}>UK</th>
                    <th scope="col" className={th}>US men</th>
                    <th scope="col" className={th}>US women</th>
                    <th scope="col" className={th}>Foot length</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {adult.map((row) => (
                    <tr key={row.eu} id={sizeAnchor(row.eu, "adult")} className="scroll-mt-24 target:bg-lime/25">
                      <th scope="row" className={th}>
                        <ShopLink row={row} group="adult" />
                      </th>
                      <td className={td}>{cell(row.uk)}</td>
                      <td className={td}>{cell(row.usMen)}</td>
                      <td className={td}>{cell(row.usWomen)}</td>
                      <td className={td}>{cell(row.footCm, " cm")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section aria-labelledby="kids-sizes-heading" id="kids-sizes" className="scroll-mt-6">
            <h2 id="kids-sizes-heading" className="text-xl font-bold">
              Kids&apos; sizes
            </h2>
            <p className="mt-1 text-sm text-muted">Brand-new kids&apos; shoes. Ages are typical, not a rule: go by foot length.</p>
            <div className="relative mt-3 overflow-x-auto rounded-md border border-line">
              <table className="w-full min-w-[520px] text-sm">
                <caption className="sr-only">
                  Kids&apos; shoe sizes: EU with approximate UK and US sizes, foot length and typical age
                </caption>
                <thead className="bg-cream">
                  <tr>
                    <th scope="col" className={th}>EU</th>
                    <th scope="col" className={th}>UK</th>
                    <th scope="col" className={th}>US</th>
                    <th scope="col" className={th}>Foot length</th>
                    <th scope="col" className={th}>Typical age</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {kids.map((row) => (
                    <tr key={row.eu} id={sizeAnchor(row.eu, "kids")} className="scroll-mt-24 target:bg-lime/25">
                      <th scope="row" className={th}>
                        <ShopLink row={row} group="kids" />
                      </th>
                      <td className={td}>{cell(row.uk)}</td>
                      <td className={td}>{cell(row.us)}</td>
                      <td className={td}>{cell(row.footCm, " cm")}</td>
                      <td className={td}>{cell(row.age)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="space-y-2 text-sm text-muted">
            <p>
              <strong className="font-semibold text-ink">All conversions, foot lengths and ages are approximate.</strong> Fit
              varies between brands and styles, so compare the size on each listing with a pair you already own.
            </p>
            <p>
              <strong className="font-semibold text-ink">Foot length is the length of a foot, not of a shoe.</strong> A shoe&apos;s
              insole is a little longer than the foot it fits. We don&apos;t list insole measurements yet.
            </p>
            {gaps ? (
              <p>
                A dash (<span aria-hidden="true">—</span><span className="sr-only">dash</span>) means we haven&apos;t measured that
                size yet. We never guess between sizes: for those,{" "}
                <a href="#measure" className="link-underline">measure the foot</a> and compare with a pair that fits, or{" "}
                <Link href="/contact" className="link-underline">ask us</Link>.
              </p>
            ) : null}
          </div>
        </div>

        <aside aria-labelledby="measure-heading" id="measure" className="h-fit scroll-mt-6 rounded-lg bg-cream p-5 lg:sticky lg:top-6">
          <h2 id="measure-heading" className="text-base font-bold">
            How to measure a foot
          </h2>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-ink/85">
            <li>Stand on a sheet of paper with the heel against a wall.</li>
            <li>Mark the tip of the longest toe on the paper.</li>
            <li>Measure from the wall to the mark in centimetres.</li>
            <li>Measure both feet and use the longer one.</li>
            <li>Find the closest foot length in the table, then check the EU size on the listing.</li>
          </ol>
          <p className="mt-3 text-sm text-ink/85">
            Feet are often slightly larger later in the day, so measuring in the evening gives a more comfortable fit. For
            growing kids, leave a little room in front of the toes.
          </p>
        </aside>
      </div>
    </div>
  );
}
