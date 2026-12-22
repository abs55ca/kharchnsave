"use client";

import { usePathname } from "next/navigation";
import { Suspense, useEffect, useId, useRef, useState } from "react";
import { ChatIcon, CloseIcon } from "@/components/icons";
import { HELP_DRAFTS, whatsappLink } from "@/lib/whatsapp/links";

/*
 * A small WhatsApp help button (Talk to us / Track my order / Place an
 * order) on browsing and information pages only. Never on the cart,
 * checkout, order, product pages (they have their own WhatsApp buttons and
 * a sticky Add to cart bar on phones), the staff areas or the links page,
 * so it can't cover anything that matters. Links open a chat; nothing is
 * sent until the shopper sends it.
 */

const SHOWN_ON = ["/", "/about", "/condition-guide", "/delivery-returns", "/size-guide"];
const SHOWN_UNDER = ["/shop"];

export const showsHelpButton = (path: string) => SHOWN_ON.includes(path) || SHOWN_UNDER.some((p) => path === p || path.startsWith(`${p}/`));

function Menu({ digits }: { digits: string }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onClick = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("click", onClick);
    };
  }, [open]);

  const items = [
    { label: "Talk to us", text: HELP_DRAFTS.talk },
    { label: "Track my order", text: HELP_DRAFTS.track },
    { label: "Place an order", text: HELP_DRAFTS.order },
  ];

  return (
    <div ref={root} className="fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] right-4 z-20 flex flex-col items-end gap-2" data-testid="whatsapp-help">
      {open ? (
        <ul id={menuId} className="w-56 overflow-hidden rounded-lg border border-line bg-white text-sm shadow-lg">
          {items.map((item) => (
            <li key={item.label}>
              <a
                href={whatsappLink(digits, item.text)!}
                target="_blank"
                rel="noopener noreferrer"
                className="block px-4 py-3 font-medium hover:bg-cream focus-visible:bg-cream"
                onClick={() => setOpen(false)}
              >
                {item.label}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((o) => !o)}
        className="btn btn-forest h-11 rounded-full px-4 shadow-lg"
      >
        {open ? <CloseIcon width={18} height={18} aria-hidden="true" /> : <ChatIcon width={18} height={18} aria-hidden="true" />}
        {open ? "Close" : "Help"}
        <span className="sr-only"> on WhatsApp</span>
      </button>
    </div>
  );
}

function OnAllowedPages({ digits }: { digits: string }) {
  return showsHelpButton(usePathname()) ? <Menu digits={digits} /> : null;
}

export function WhatsAppHelpButton({ digits }: { digits: string | null }) {
  if (!digits) return null;
  return (
    <Suspense fallback={null}>
      <OnAllowedPages digits={digits} />
    </Suspense>
  );
}
