"use client";

import Link, { useLinkStatus } from "next/link";

/** Fixed-width label, so the button doesn't change size while loading. */
function Label() {
  const { pending } = useLinkStatus();
  return (
    <span className="grid">
      <span className={`col-start-1 row-start-1 ${pending ? "invisible" : ""}`}>Show all</span>
      <span className={`col-start-1 row-start-1 ${pending ? "" : "invisible"}`} aria-hidden={!pending}>
        Loading…
      </span>
    </span>
  );
}

/**
 * The rest of the results. A plain link (it works before the page's
 * JavaScript has loaded) that keeps the scroll position, so the new cards
 * appear below the ones already seen. Not prefetched: on a slow connection,
 * only shoppers who ask for the full list download it.
 */
export function ShowAll({ href, shown, total }: { href: string; shown: number; total: number }) {
  return (
    <div className="mt-10 flex flex-col items-center gap-3">
      <p className="text-sm text-muted">
        Showing {shown} of {total}
      </p>
      <Link
        href={href}
        scroll={false}
        replace
        prefetch={false}
        className="inline-flex h-11 items-center justify-center rounded-md border border-forest px-6 text-sm font-semibold text-forest hover:bg-forest hover:text-white"
      >
        <Label />
      </Link>
    </div>
  );
}
