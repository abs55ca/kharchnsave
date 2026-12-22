import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ConditionBadge, LightUpBadge, SaleBadge, StatusBadge } from "@/components/product/badges";
import { CameraIcon } from "@/components/icons";
import { MoreInSize } from "@/components/product/more-in-size";
import { ProductGallery } from "@/components/product/product-gallery";
import { ProductPrice } from "@/components/product/product-price";
import { PurchasePanel } from "@/components/product/purchase-panel";
import { getAllProducts, getProductBySlug } from "@/lib/catalog/catalog";
import { shopDescription } from "@/lib/catalog/grade-copy";
import { CONDITIONS, DEPARTMENTS, STATUS_LABELS, STYLE_LABELS } from "@/lib/catalog/labels";
import { getMoreInSize, sectionQuery, sectionsOf } from "@/lib/catalog/merchandising";
import { catalogHref } from "@/lib/catalog/query";
import { lightUpDisclosure, showsLightUpBadge } from "@/lib/catalog/light-up";
import { isOnSale, saleBadgeText } from "@/lib/catalog/pricing";
import { fullName, isInStock, sizeLabel } from "@/lib/catalog/product-utils";
import { formatPrice } from "@/lib/format";
import { SITE_ORIGIN } from "@/lib/links";
import { sizeGuideHref } from "@/lib/sizes";
import { getWhatsAppConfig, publicWhatsApp } from "@/lib/whatsapp/config";

// Prerenders the products published at build time; others render on first
// request. Cache Components needs at least one entry, so an empty catalogue
// gets a placeholder that resolves to the not-found page.
export async function generateStaticParams() {
  const products = await getAllProducts();
  if (products.length === 0) return [{ slug: "no-products-yet" }];
  return products.map((product) => ({ slug: product.slug }));
}

export async function generateMetadata({
  params,
}: PageProps<"/products/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) return { title: "Product not found" };
  return {
    title: fullName(product),
    description: `${STATUS_LABELS[product.status]} ${product.name} — ${formatPrice(product.price)}${
      isOnSale(product) ? ` (sale; was ${formatPrice(product.regularPrice!)})` : ""
    }. ${shopDescription(product.description)}`,
  };
}

// The page shell is shared by every product link, so the part that reads the
// URL (`params`) streams in behind Suspense.
export default function ProductPage({ params }: PageProps<"/products/[slug]">) {
  return (
    <div className="container-page py-6 md:py-8">
      <Suspense fallback={<ProductSkeleton />}>
        <ProductDetails params={params} />
      </Suspense>
    </div>
  );
}

async function ProductDetails({ params }: Pick<PageProps<"/products/[slug]">, "params">) {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) notFound();

  const department = DEPARTMENTS[product.department];
  const condition = CONDITIONS.find((c) => c.value === product.condition)!;
  const lights = product.lightUp ? lightUpDisclosure(product.lightUp) : null;
  const preloved = product.status === "preloved";
  const soldOut = !isInStock(product);
  const description = shopDescription(product.description);
  const notes = product.conditionNotes.filter((n) => n.trim() !== "");
  const section = sectionsOf(product)[0] ?? "men";
  const sizes = product.variants.map((v) => v.size);
  const sizeText = sizeLabel(product);
  // Public chat number only (WHATSAPP_CHAT_LINKS + SUPPORT_WHATSAPP), read when the page is rendered.
  const chatDigits = publicWhatsApp(getWhatsAppConfig()).chatDigits;

  // Exact-size alternatives: in the same section and size, never a nearby size.
  const LIMIT = 4;
  const alternatives = await getMoreInSize(product, LIMIT);
  const more = (
    <MoreInSize
      headingId="more-in-size-heading"
      products={alternatives}
      limit={LIMIT}
      title={preloved ? `More in ${sizeText}` : `More kids' shoes in ${sizeText}`}
      viewAll={{
        href: catalogHref(sectionQuery(section, { sizes })),
        label: `View all in ${sizeText}`,
      }}
      broader={{
        href: catalogHref(sectionQuery(section)),
        label: preloved ? `All ${DEPARTMENTS[section].possessive.toLowerCase()} pre-loved pairs (any size)` : "All kids' shoes (any size)",
      }}
      changeSizeHref={section === "kids" ? "/size-guide#kids-sizes" : "/#find-your-fit"}
    />
  );

  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-4 text-xs text-muted">
        {/* One line on phones: the product's name (also the heading below) is cut with "…". */}
        <ol className="flex gap-1.5 whitespace-nowrap sm:flex-wrap">
          <li>
            <Link href="/" className="hover:text-forest hover:underline">
              Home
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li>
            <Link href={department.href} className="hover:text-forest hover:underline">
              {department.title}
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page" className="min-w-0 truncate text-ink sm:whitespace-normal">
            {product.name}
          </li>
        </ol>
      </nav>

      <div className="grid gap-8 lg:grid-cols-[1.1fr_1fr] lg:gap-12">
        {/* min-w-0: the gallery's photo strip must not widen the grid column on phones. */}
        <div className="min-w-0">
          <ProductGallery images={product.images} name={product.name} />
          {preloved ? (
            <p className="mt-3 flex items-center gap-2 text-sm font-medium text-forest">
              <CameraIcon width={18} height={18} aria-hidden="true" />
              Photos show this exact pair{product.images.length > 1 ? ` (${product.images.length} photos)` : ""}.
            </p>
          ) : null}
        </div>

        <div>
          {product.brand.trim().toLowerCase() !== "unbranded" ? (
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{product.brand}</p>
          ) : null}
          <h1 className="mt-1 text-2xl font-extrabold leading-tight tracking-tight md:text-3xl">
            {product.name}
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <StatusBadge status={product.status} />
            <ConditionBadge condition={product.condition} />
            {showsLightUpBadge(product.lightUp) ? <LightUpBadge /> : null}
            {preloved ? (
              <span>
                <span className="text-muted">Condition: </span>
                <Link href="/condition-guide" className="font-medium link-underline">
                  {condition.label}
                </Link>
              </span>
            ) : null}
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1">
            <ProductPrice product={product} size="page" />
            {isOnSale(product) ? <SaleBadge text={saleBadgeText(product.regularPrice!, product.price)} /> : null}
          </div>
          {product.referralExcluded ? (
            <p className="mt-2 text-sm text-muted">Referral codes don’t apply to this item (clearance price).</p>
          ) : null}

          <div className="mt-6 border-t border-line pt-6">
            <PurchasePanel
              product={product}
              lights={
                product.lightUp && lights
                  ? { text: lights.text, warning: lights.warning, activationLabel: lights.activationLabel, activation: product.lightUp.activation }
                  : null
              }
              grade={preloved ? { label: condition.label, summary: condition.summary, notes } : null}
              whatsapp={
                chatDigits
                  ? { digits: chatDigits, url: `${SITE_ORIGIN}/products/${product.slug}`, condition: preloved ? `Pre-loved, ${condition.label}` : "New" }
                  : null
              }
            />
          </div>

          {soldOut ? <div className="mt-8">{more}</div> : null}


          <section aria-labelledby="details-heading" className="mt-8">
            <h2 id="details-heading" className="text-base font-bold">
              Details
            </h2>
            {description ? <p className="mt-2 text-sm leading-relaxed text-ink/85">{description}</p> : null}
            <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
              <dt className="text-muted">Brand</dt>
              <dd>{product.brand}</dd>
              <dt className="text-muted">Department</dt>
              <dd>{department.label}</dd>
              <dt className="text-muted">Size</dt>
              <dd>
                {sizeText}{" "}
                <Link href={sizeGuideHref(product.department, sizes.length === 1 ? sizes[0] : undefined)} className="text-forest link-underline">
                  Size guide
                </Link>
              </dd>
              <dt className="text-muted">Style</dt>
              <dd>{product.styles.map((s) => STYLE_LABELS[s]).join(", ")}</dd>
              <dt className="text-muted">Colour</dt>
              <dd>{product.colour}</dd>
              <dt className="text-muted">Item code</dt>
              <dd>{product.itemCode}</dd>
            </dl>
          </section>
        </div>
      </div>

      {soldOut ? null : <div className="mt-16">{more}</div>}
    </>
  );
}

function ProductSkeleton() {
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading product…</span>
      <div className="mb-4 h-3 w-48 rounded bg-cream" />
      <div className="grid gap-8 lg:grid-cols-[1.1fr_1fr] lg:gap-12">
        <div className="aspect-square rounded-lg bg-cream" />
        <div>
          <div className="h-3 w-20 rounded bg-cream" />
          <div className="mt-2 h-8 w-3/4 rounded bg-cream" />
          <div className="mt-3 h-5 w-40 rounded bg-cream" />
          <div className="mt-4 h-7 w-28 rounded bg-cream" />
          <div className="mt-6 space-y-3 border-t border-line pt-6">
            <div className="h-4 w-32 rounded bg-cream" />
            <div className="h-12 rounded-md bg-cream" />
          </div>
          <div className="mt-8 h-32 rounded-lg bg-cream" />
        </div>
      </div>
    </div>
  );
}
