"use client";

import Image from "next/image";
import { useMemo, useRef, useState } from "react";
import { WhatsAppIcon } from "@/components/icons";
import { formatPrice } from "@/lib/format";

export type AffiliateShoe = {
  id: string;
  brand: string;
  name: string;
  condition: string;
  sizes: number[];
  sections: string[];
  shopPrice: number;
  yourPrice: number;
  images: { src: string; alt: string; width: number; height: number }[];
  /** Brand and name, condition and size, for WhatsApp. */
  text: string;
  href: string;
};

const FILTERS = [
  { value: "all", label: "All" },
  { value: "men", label: "Men" },
  { value: "women", label: "Women" },
  { value: "kids", label: "Kids" },
] as const;

/** The affiliate's shoes, filterable by section, each with its share buttons. */
export function AffiliateCatalogue({ shoes, discount }: { shoes: AffiliateShoe[]; discount: string }) {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["value"]>("all");
  const shown = useMemo(() => (filter === "all" ? shoes : shoes.filter((s) => s.sections.includes(filter))), [shoes, filter]);

  return (
    <>
      <div role="group" aria-label="Show" className="mb-5 flex flex-wrap gap-2">
        {FILTERS.map((f) => {
          const count = f.value === "all" ? shoes.length : shoes.filter((s) => s.sections.includes(f.value)).length;
          return (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              onClick={() => setFilter(f.value)}
              className={`rounded-full border px-4 py-1.5 text-sm font-semibold ${
                filter === f.value ? "border-forest bg-forest text-white" : "border-line bg-white text-ink hover:border-forest"
              }`}
            >
              {f.label} ({count})
            </button>
          );
        })}
      </div>
      {shown.length === 0 ? (
        <p className="text-sm text-muted">Nothing in stock here right now.</p>
      ) : (
        <ul className="grid gap-x-4 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((shoe, index) => (
            <li key={shoe.id}>
              <ShoeCard shoe={shoe} discount={discount} eager={index < 3} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ShoeCard({ shoe, discount, eager }: { shoe: AffiliateShoe; discount: string; eager: boolean }) {
  const title = shoe.brand.trim().toLowerCase() === "unbranded" ? shoe.name : `${shoe.brand} ${shoe.name}`;
  return (
    <article className="flex h-full flex-col">
      {/* Every photo, side by side: swipe on a phone. */}
      <div className="flex snap-x snap-mandatory gap-2 overflow-x-auto rounded-md pb-1" aria-label={`Photos of ${title}`}>
        {shoe.images.map((image, i) => (
          <div key={`${i}-${image.src}`} className="relative aspect-square w-[85%] shrink-0 snap-start overflow-hidden rounded-md bg-cream">
            <Image
              src={image.src}
              alt={image.alt}
              fill
              sizes="(min-width: 1024px) 28vw, (min-width: 640px) 42vw, 85vw"
              className="object-cover"
              {...(eager && i === 0 ? { loading: "eager" as const, fetchPriority: "high" as const } : {})}
            />
          </div>
        ))}
      </div>
      <p className="mt-1 text-xs text-muted">{shoe.images.length} photos · swipe to see them all</p>

      <h2 className="mt-2 text-base font-semibold leading-snug">{title}</h2>
      <p className="text-sm text-muted">
        {shoe.sizes.length > 1 ? "Sizes" : "Size"}: <span className="font-medium text-ink">EU {shoe.sizes.join(", ")}</span>
        <span aria-hidden="true"> · </span>
        {shoe.condition}
      </p>

      <dl className="mt-3 grid grid-cols-2 gap-2 rounded-md border border-line p-3 text-sm">
        <div>
          <dt className="text-xs text-muted">Shop price</dt>
          <dd className="font-semibold">{formatPrice(shoe.shopPrice)}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted">Your price ({discount} off)</dt>
          <dd className="text-lg font-extrabold text-forest">{formatPrice(shoe.yourPrice)}</dd>
        </div>
      </dl>

      <ShareButtons shoe={shoe} title={title} />
    </article>
  );
}

type Status = { kind: "idle" | "working" | "ready" | "done" | "error"; message?: string };

/** A photo as a JPEG file (WhatsApp treats WebP photos as stickers), at most 1600 px. */
async function jpegFile(src: string, name: string): Promise<File> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(`photo ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob());
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.9));
  if (!blob) throw new Error("no jpeg");
  return new File([blob], name, { type: "image/jpeg" });
}

const fileBase = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "shoe";

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * "Send on WhatsApp": on a phone, opens the share sheet with every photo and
 * the text (pick WhatsApp and a chat). The text is also copied, because some
 * apps drop it when several photos are shared. Where sharing photos isn't
 * possible (most computers), the text is copied and the photos are saved, to
 * attach in WhatsApp Web. Photos are prepared once; if the phone asks for a
 * second tap after preparing them, the button says so.
 */
function ShareButtons({ shoe, title }: { shoe: AffiliateShoe; title: string }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const files = useRef<File[] | null>(null);

  async function share() {
    if (status.kind === "working") return;
    const copied = copyText(shoe.text);
    try {
      if (!files.current) {
        setStatus({ kind: "working", message: "Preparing the photos…" });
        const base = fileBase(title);
        files.current = await Promise.all(shoe.images.map((image, i) => jpegFile(image.src, `${base}-${i + 1}.jpg`)));
      }
      const prepared = files.current;
      if (typeof navigator.canShare === "function" && navigator.canShare({ files: prepared })) {
        try {
          await navigator.share({ files: prepared, text: shoe.text });
          setStatus({ kind: "done", message: (await copied) ? "Sent. The text is also copied, if you need to paste it." : "Sent." });
        } catch (error) {
          const name = (error as Error).name;
          if (name === "AbortError") setStatus({ kind: "idle" });
          // Preparing took too long for the phone to count it as your tap: one more tap sends.
          else if (name === "NotAllowedError") setStatus({ kind: "ready", message: "Photos ready: tap again to send." });
          else throw error;
        }
        return;
      }
      // No photo sharing here: save the photos and copy the text.
      for (const file of prepared) {
        const url = URL.createObjectURL(file);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
      setStatus({
        kind: "done",
        message: `${prepared.length} photos saved${(await copied) ? " and the text copied" : ""}. In WhatsApp, attach the photos and paste the text.`,
      });
    } catch {
      files.current = null;
      setStatus({ kind: "error", message: "The photos couldn’t be prepared. Check your connection and try again." });
    }
  }

  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={share} disabled={status.kind === "working"} className="btn btn-forest h-11 flex-1">
          <WhatsAppIcon width={18} height={18} />
          {status.kind === "working" ? "Preparing…" : status.kind === "ready" ? "Tap to send" : "Send on WhatsApp"}
        </button>
        <button
          type="button"
          className="btn btn-outline h-11"
          onClick={async () =>
            setStatus((await copyText(shoe.text)) ? { kind: "done", message: "Text copied." } : { kind: "error", message: "Couldn’t copy: select the text and copy it." })
          }
        >
          Copy text
        </button>
      </div>
      {status.message ? (
        <p aria-live="polite" className={`text-xs ${status.kind === "error" ? "font-medium text-danger" : "text-muted"}`}>
          {status.message}
        </p>
      ) : null}
    </div>
  );
}
