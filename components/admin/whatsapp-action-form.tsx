"use client";

import { useActionState } from "react";
import { whatsappAction, type WhatsAppActionState } from "@/app/admin/whatsapp/actions";

const INITIAL: WhatsAppActionState = { ok: true, message: null };

/** One staff action on /admin/whatsapp; the result is announced next to the button. */
export function WhatsAppActionForm({
  action,
  fields = {},
  submitLabel,
  tone = "outline",
  confirmText,
  disabled = false,
  className = "space-y-3",
  children,
}: {
  action: string;
  fields?: Record<string, string | number>;
  submitLabel: string;
  tone?: "forest" | "outline" | "danger";
  confirmText?: string;
  disabled?: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const [state, formAction, pending] = useActionState(whatsappAction, INITIAL);
  const toneClass = tone === "forest" ? "btn-forest" : tone === "danger" ? "btn-outline text-danger" : "btn-outline";
  return (
    <form
      action={formAction}
      className={className}
      onSubmit={(event) => {
        if (confirmText && !window.confirm(confirmText)) event.preventDefault();
      }}
    >
      <input type="hidden" name="action" value={action} />
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={String(value)} />
      ))}
      {children}
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className={`btn ${toneClass} h-10`} disabled={pending || disabled}>
          {pending ? "Saving…" : submitLabel}
        </button>
        <p aria-live="polite" className={`text-sm ${state.ok ? "text-muted" : "font-medium text-danger"}`}>
          {state.message}
        </p>
      </div>
    </form>
  );
}
