import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { ContactForm } from "@/components/contact/contact-form";
import { SupportChannels } from "@/components/contact/support-channels";
import { PageHeader } from "@/components/layout/page-header";
import { getCheckoutConfig } from "@/lib/checkout/config";
import { isContactTopic } from "@/lib/contact/input";
import { contactFormProblems, getPublicSupport } from "@/lib/contact/support";
import { getEmailConfig } from "@/lib/email/resend";
import { getWhatsAppConfig, publicWhatsApp } from "@/lib/whatsapp/config";
import { HELP_DRAFTS, whatsappLink } from "@/lib/whatsapp/links";

export const metadata: Metadata = {
  title: "Contact Us",
  description: "Help with an order, returns and refunds, exchanges, complaints or anything else: send Kharch n Save a message.",
};

const QUICK_LINKS = [
  { href: "/delivery-returns", label: "Delivery & Returns", text: "Cash on delivery and delivery charges." },
  { href: "/size-guide", label: "Size Guide", text: "Find the right EU size, with kids' ages." },
  { href: "/condition-guide", label: "Condition Guide", text: "What each condition grade means." },
];

export default function ContactPage({ searchParams }: PageProps<"/contact">) {
  // The shop's public WhatsApp number (WHATSAPP_CHAT_LINKS + SUPPORT_WHATSAPP); nothing when off.
  const chat = publicWhatsApp(getWhatsAppConfig()).chatDigits;
  const whatsapp = chat
    ? [
        { label: "Talk to us", href: whatsappLink(chat, HELP_DRAFTS.talk)! },
        { label: "Track my order", href: whatsappLink(chat, HELP_DRAFTS.track)! },
        { label: "Place an order", href: whatsappLink(chat, HELP_DRAFTS.order)! },
      ]
    : [];
  return (
    <div className="container-page py-6 md:py-8">
      <PageHeader
        title="Contact Us"
        intro="Help with an order, a return or refund, a size exchange, a complaint or anything else: send us a message and we'll get back to you."
      />
      <div className="grid gap-10 lg:grid-cols-[1fr_340px] lg:items-start">
        <div className="max-w-2xl">
          <Suspense fallback={<div className="h-[640px] rounded-lg bg-cream" aria-busy="true" />}>
            <Form searchParams={searchParams} />
          </Suspense>
        </div>
        <aside aria-labelledby="quick-heading" className="rounded-lg bg-cream p-5">
          {whatsapp.length ? (
            <div className="mb-6" data-testid="contact-whatsapp">
              <h2 className="text-base font-bold">On WhatsApp</h2>
              <ul className="mt-3 flex flex-wrap gap-2">
                {whatsapp.map((w) => (
                  <li key={w.label}>
                    <a href={w.href} target="_blank" rel="noopener noreferrer" className="btn btn-outline h-10 bg-white text-sm">
                      {w.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <h2 id="quick-heading" className="text-base font-bold">Quick answers</h2>
          <ul className="mt-3 space-y-4 text-sm">
            {QUICK_LINKS.map((l) => (
              <li key={l.href}>
                <Link href={l.href} className="font-semibold text-forest link-underline">{l.label}</Link>
                <p className="mt-0.5 text-ink/80">{l.text}</p>
              </li>
            ))}
            <li>
              <p className="font-semibold">Checking an order?</p>
              <p className="mt-0.5 text-ink/80">Open the private order link you saved after ordering to see its status.</p>
            </li>
          </ul>
        </aside>
      </div>
    </div>
  );
}

// Whether messages can be sent depends on server-only settings, read at request time.
async function Form({ searchParams }: Pick<PageProps<"/contact">, "searchParams">) {
  await connection();
  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const topic = one(query.topic);
  const order = one(query.order).toUpperCase();
  const config = getCheckoutConfig();
  const siteKey = config.turnstileSiteKey;
  const support = getPublicSupport();
  // The form needs the bot check (both keys) and an inbox to send to; the action checks the same.
  const problems = contactFormProblems(config, !!getEmailConfig());
  if (!siteKey || problems.length > 0) {
    // For the owner: which settings are missing, by name only (server log, never the page).
    console.warn(`[contact] The contact form is off. Missing settings: ${problems.join(", ")}.`);
    return (
      <div role="status" className="rounded-lg border border-line p-6">
        <h2 className="text-lg font-bold">Our message form isn&apos;t available right now</h2>
        {support.length > 0 ? (
          <>
            <p className="mt-2 text-sm text-ink/85">You can still reach us here:</p>
            <SupportChannels channels={support} className="mt-4" />
          </>
        ) : (
          <p className="mt-2 text-sm text-ink/85">Please try again later.</p>
        )}
      </div>
    );
  }
  return (
    <ContactForm
      siteKey={siteKey}
      topic={isContactTopic(topic) ? topic : null}
      order={/^[A-Z0-9-]{1,30}$/.test(order) ? order : ""}
      support={support}
    />
  );
}
