"use client";

import Link from "next/link";
import { SupportChannels } from "@/components/contact/support-channels";
import type { SupportChannel } from "@/lib/contact/support";
import { useEffect, useId, useState, useTransition } from "react";
import { sendContactMessage, type ContactResult } from "@/app/contact/actions";
import { TurnstileWidget } from "@/components/checkout/turnstile-widget";
import { newCheckoutKey, turnstileCData } from "@/lib/checkout/request-key";
import { CONTACT_LIMITS, CONTACT_TOPICS, validateContact, type ContactErrors, type ContactInput, type ContactTopic } from "@/lib/contact/input";

const INPUT =
  "w-full rounded-md border border-line bg-white px-3 text-[15px] focus:border-forest focus:outline-none aria-[invalid=true]:border-danger";
const LABEL = "mb-1.5 block text-sm font-semibold";
const ERROR = "mt-1.5 text-sm font-medium text-danger";

const FAILURES: Record<Exclude<ContactResult["status"], "sent" | "invalid">, string> = {
  verify_again: "The security check expired. Please complete it again, then send.",
  verify_failed: "The security check didn't pass. Please try it again.",
  unavailable: "Messages can't be sent right now. Please try again a little later.",
  error: "Something went wrong and your message wasn't sent. Please try again.",
};

export function ContactForm({
  siteKey,
  topic,
  order,
  support = [],
}: {
  siteKey: string;
  topic: ContactTopic | null;
  order: string;
  /** Public channels to offer if a message can't be sent. */
  support?: SupportChannel[];
}) {
  const id = useId();
  // A fresh key per message: it binds the security check to this form and stops a retry sending twice.
  const [key, setKey] = useState(() => (typeof window === "undefined" ? "" : newCheckoutKey()));
  const [cData, setCData] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [resetSignal, setResetSignal] = useState(0);
  const [turnstileDown, setTurnstileDown] = useState(false);
  const [fields, setFields] = useState<ContactInput>({ topic: topic ?? "", name: "", phone: "", email: "", order, message: "" });
  const [website, setWebsite] = useState("");
  const [errors, setErrors] = useState<ContactErrors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    turnstileCData(key).then((c) => {
      if (!cancelled) setCData(c);
    });
    return () => {
      cancelled = true;
    };
  }, [key]);

  const update = (field: keyof ContactInput, value: string) => {
    setFields((f) => ({ ...f, [field]: value }));
    // Phone and email answer the same question ("how can we reply?"): typing in either clears both.
    const cleared: (keyof ContactInput)[] = field === "phone" || field === "email" ? ["phone", "email"] : [field];
    if (cleared.some((k) => errors[k])) setErrors((e) => ({ ...e, ...Object.fromEntries(cleared.map((k) => [k, undefined])) }));
  };

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setFailure(null);
    const checked = validateContact(fields);
    if (!checked.ok) {
      setErrors(checked.errors);
      document.getElementById(`${id}-${Object.keys(checked.errors)[0]}`)?.focus();
      return;
    }
    if (!token) {
      setFailure("Please complete the security check first.");
      return;
    }
    start(async () => {
      let result: ContactResult;
      try {
        result = await sendContactMessage({ ...fields, key, token, website });
      } catch {
        result = { status: "error" };
      }
      if (result.status === "sent") {
        setSent(true);
        return;
      }
      if (result.status === "invalid") setErrors(result.errors);
      else setFailure(FAILURES[result.status]);
      // A token works once: get a new one for the next try.
      setToken(null);
      setResetSignal((n) => n + 1);
    });
  }

  if (sent) {
    return (
      <div role="status" className="rounded-lg border border-line p-6 md:p-8">
        <p className="eyebrow text-forest">Message sent</p>
        <h2 className="mt-2 text-xl font-bold md:text-2xl">Thanks, {fields.name.split(" ")[0]}. We&apos;ve got your message.</h2>
        <p className="mt-3 text-sm leading-relaxed text-ink/85">
          We&apos;ll get back to you {fields.email && fields.phone ? "by phone, WhatsApp or email" : fields.email ? "by email" : "by phone or WhatsApp"}.
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          <Link href="/shop" className="btn btn-forest">Continue shopping</Link>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              setSent(false);
              setFields((f) => ({ ...f, order: "", message: "" }));
              setKey(newCheckoutKey());
              setToken(null);
            }}
          >
            Send another message
          </button>
        </div>
      </div>
    );
  }

  const field = (name: keyof ContactInput) => ({
    id: `${id}-${name}`,
    "aria-invalid": !!errors[name],
    "aria-describedby": errors[name] ? `${id}-${name}-error` : undefined,
  });
  const fieldError = (name: keyof ContactInput) =>
    errors[name] ? <p id={`${id}-${name}-error`} className={ERROR}>{errors[name]}</p> : null;

  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <div>
        <label htmlFor={`${id}-topic`} className={LABEL}>What&apos;s it about?</label>
        <select {...field("topic")} value={fields.topic} onChange={(e) => update("topic", e.target.value)} className={`${INPUT} h-12`}>
          <option value="" disabled>Choose one</option>
          {Object.entries(CONTACT_TOPICS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        {fieldError("topic")}
      </div>

      <div>
        <label htmlFor={`${id}-name`} className={LABEL}>Your name</label>
        <input {...field("name")} autoComplete="name" maxLength={CONTACT_LIMITS.name.max} value={fields.name} onChange={(e) => update("name", e.target.value)} className={`${INPUT} h-12`} />
        {fieldError("name")}
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-phone`} className={LABEL}>Phone or WhatsApp</label>
          <input {...field("phone")} type="tel" inputMode="tel" autoComplete="tel" placeholder="0300 1234567" value={fields.phone} onChange={(e) => update("phone", e.target.value)} className={`${INPUT} h-12`} />
          {fieldError("phone")}
        </div>
        <div>
          <label htmlFor={`${id}-email`} className={LABEL}>Email</label>
          <input {...field("email")} type="email" inputMode="email" autoComplete="email" maxLength={CONTACT_LIMITS.email.max} value={fields.email} onChange={(e) => update("email", e.target.value)} className={`${INPUT} h-12`} />
          {fieldError("email")}
        </div>
      </div>
      <p className="-mt-3 text-xs text-muted">Give us at least one, so we can reply.</p>

      <div>
        <label htmlFor={`${id}-order`} className={LABEL}>Order number (optional)</label>
        <input {...field("order")} placeholder="KO-100001" maxLength={CONTACT_LIMITS.order.max} value={fields.order} onChange={(e) => update("order", e.target.value)} className={`${INPUT} h-12 uppercase placeholder:normal-case`} />
        {fieldError("order")}
      </div>

      <div>
        <label htmlFor={`${id}-message`} className={LABEL}>Message</label>
        <textarea {...field("message")} rows={6} maxLength={CONTACT_LIMITS.message.max} value={fields.message} onChange={(e) => update("message", e.target.value)} className={`${INPUT} py-3`} />
        {fieldError("message")}
      </div>

      {/* Hidden from people; bots that fill in every field give themselves away. */}
      <div aria-hidden="true" className="absolute -left-[9999px] size-px overflow-hidden">
        <label>
          Website
          <input tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </label>
      </div>

      {turnstileDown ? (
        <p className={ERROR}>The security check couldn&apos;t load, so messages can&apos;t be sent right now. Check your connection and reload the page.</p>
      ) : cData ? (
        <TurnstileWidget
          siteKey={siteKey}
          cData={cData}
          action="contact"
          resetSignal={resetSignal}
          onToken={setToken}
          onUnavailable={() => setTurnstileDown(true)}
        />
      ) : (
        <div className="min-h-[65px]" />
      )}

      {failure ? <p role="alert" className={ERROR}>{failure}</p> : null}
      {failure && support.length > 0 ? (
        <div className="text-sm">
          <p className="text-ink/85">Or reach us directly:</p>
          <SupportChannels channels={support} className="mt-2" />
        </div>
      ) : null}

      <button type="submit" disabled={pending || !token} className="btn btn-lime h-12 w-full text-[15px] sm:w-auto sm:px-10">
        {pending ? "Sending…" : "Send message"}
      </button>
    </form>
  );
}
