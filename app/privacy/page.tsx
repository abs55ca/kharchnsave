import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "What personal information Kharch n Save collects, why, who it is shared with and how to ask for it to be changed or deleted.",
};

export default function PrivacyPage() {
  return (
    <div className="container-page py-6 md:py-8">
      <PageHeader title="Privacy Policy" intro="What we collect when you shop with us, why, and the choices you have." />
      <div className="max-w-3xl space-y-8 text-sm leading-relaxed text-ink/85">
        <section aria-labelledby="who-heading">
          <h2 id="who-heading" className="text-base font-bold text-ink">
            Who we are
          </h2>
          <p className="mt-2">
            Kharch n Save is an online footwear shop in Pakistan at kharchnsave.pk. This page explains how we handle
            your personal information on this website and on WhatsApp.
          </p>
        </section>

        <section aria-labelledby="collect-heading">
          <h2 id="collect-heading" className="text-base font-bold text-ink">
            What we collect
          </h2>
          <ul className="mt-2 list-disc space-y-1.5 pl-5">
            <li>
              <span className="font-semibold text-ink">When you order:</span> your name, mobile number, city, delivery
              address, and the landmark and note if you add them.
            </li>
            <li>
              <span className="font-semibold text-ink">When you use the contact form:</span> your name, phone number or
              email, your order number if you give one, and your message.
            </li>
            <li>
              <span className="font-semibold text-ink">On WhatsApp:</span> when you message us or agree to order
              updates, your WhatsApp number, your WhatsApp profile name, the messages, your choice about updates, and
              whether our messages were delivered and read.
            </li>
            <li>
              <span className="font-semibold text-ink">Basic technical data:</span> a security check from Cloudflare
              Turnstile at checkout and on the contact form, and your connection&apos;s IP address to limit repeated
              attempts. We don&apos;t store the IP address itself, only a scrambled code made from it.
            </li>
          </ul>
        </section>

        <section aria-labelledby="why-heading">
          <h2 id="why-heading" className="text-base font-bold text-ink">
            Why we use it
          </h2>
          <p className="mt-2">
            To process and deliver your order, answer your questions, send the order updates you asked for, and
            prevent fraud and abuse.
          </p>
        </section>

        <section aria-labelledby="whatsapp-heading">
          <h2 id="whatsapp-heading" className="text-base font-bold text-ink">
            WhatsApp
          </h2>
          <p className="mt-2">
            Order updates on WhatsApp are optional: the box at checkout is never ticked for you. You can reply STOP at
            any time to stop them. Our WhatsApp messages are handled through Meta&apos;s WhatsApp Business Platform.
          </p>
        </section>

        <section aria-labelledby="share-heading">
          <h2 id="share-heading" className="text-base font-bold text-ink">
            Who we share it with
          </h2>
          <p className="mt-2">
            The courier who delivers your order, and the companies that run this site for us: Netlify (hosting),
            Supabase (our database), Resend (emails to our shop inbox), Cloudflare Turnstile (security checks) and
            Meta (WhatsApp). We don&apos;t sell your personal data.
          </p>
        </section>

        <section aria-labelledby="storage-heading">
          <h2 id="storage-heading" className="text-base font-bold text-ink">
            Your browser
          </h2>
          <p className="mt-2">
            Your cart is saved in your own browser on your device, along with a record of a checkout in progress so
            that trying again can&apos;t place the same order twice. This site uses cookies only to keep our staff and
            sales agents signed in.
          </p>
        </section>

        <section aria-labelledby="keep-heading">
          <h2 id="keep-heading" className="text-base font-bold text-ink">
            How long we keep it
          </h2>
          <p className="mt-2">
            We clear the text of WhatsApp messages from our message history after about 180 days. Order records are
            kept for as long as we need them for your order and for our business records.
          </p>
        </section>

        <section aria-labelledby="data-deletion">
          <h2 id="data-deletion" className="text-base font-bold text-ink">
            Your choices
          </h2>
          <p className="mt-2">
            To see, correct or delete the personal information we hold about you,{" "}
            <Link href="/contact" className="font-semibold text-forest link-underline">
              send us a message
            </Link>{" "}
            and tell us what you&apos;d like us to do. Some order records may need to be kept for our business records.
          </p>
        </section>

        <p className="text-muted">Last updated: 22 December 2026.</p>
      </div>
    </div>
  );
}
