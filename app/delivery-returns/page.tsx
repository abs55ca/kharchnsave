import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { SupportChannels } from "@/components/contact/support-channels";
import { PageHeader } from "@/components/layout/page-header";
import { getPublicSupport } from "@/lib/contact/support";

export const metadata: Metadata = {
  title: "Delivery & Returns",
  description: "How delivery, payment and returns work at Kharch n Save.",
};

export default function DeliveryReturnsPage() {
  return (
    <div className="container-page py-6 md:py-8">
      <PageHeader title="Delivery & Returns" intro="How your order reaches you, and how you pay for it." />
      <div className="max-w-3xl space-y-8 text-sm leading-relaxed text-ink/85">
        <section aria-labelledby="payment-heading">
          <h2 id="payment-heading" className="text-base font-bold text-ink">
            Payment: cash on delivery
          </h2>
          <p className="mt-2">
            You pay the courier in cash when your order arrives. Nothing is paid online.
          </p>
        </section>

        <section aria-labelledby="delivery-heading">
          <h2 id="delivery-heading" className="text-base font-bold text-ink">
            Delivery charges
          </h2>
          <p className="mt-2">
            Enter your city in your{" "}
            <Link href="/cart" className="font-semibold text-forest link-underline">
              cart
            </Link>{" "}
            to see the delivery charge and the total you&apos;ll pay on delivery. Checkout shows the final amount,
            including any free-delivery threshold, before you place your order.
          </p>
        </section>

        <section aria-labelledby="returns-heading">
          <h2 id="returns-heading" className="text-base font-bold text-ink">
            Returns and exchanges
          </h2>
          <p className="mt-2">
            Need to return a pair, swap a size or ask about a refund?{" "}
            <Link href="/contact?topic=return" className="font-semibold text-forest link-underline">
              Send us a message
            </Link>{" "}
            with your order number and we&apos;ll get back to you.
          </p>
          <Suspense fallback={null}>
            <ReturnsSupport />
          </Suspense>
        </section>

        <p className="text-muted">
          Not sure about fit? Check the{" "}
          <Link href="/size-guide" className="link-underline">
            size guide
          </Link>{" "}
          and the{" "}
          <Link href="/condition-guide" className="link-underline">
            condition guide
          </Link>{" "}
          before you order.
        </p>
      </div>
    </div>
  );
}

/** The owner's public channels, read at request time (lib/contact/support.ts). */
async function ReturnsSupport() {
  await connection();
  const support = getPublicSupport();
  if (support.length === 0) return null;
  return (
    <div className="mt-3">
      <p>Or reach us directly:</p>
      <SupportChannels channels={support} className="mt-2" />
    </div>
  );
}
