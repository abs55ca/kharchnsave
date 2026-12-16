import { CONDITION_LABELS, STATUS_LABELS } from "@/lib/catalog/labels";
import type { Condition, ItemStatus } from "@/lib/catalog/types";

export function StatusBadge({
  status,
  className = "",
}: {
  status: ItemStatus;
  className?: string;
}) {
  const colours = status === "new" ? "bg-lime text-forest" : "bg-forest text-white";
  return (
    <span
      className={`inline-flex items-center rounded-sm px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${colours} ${className}`}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}

export function ConditionLabel({ condition }: { condition: Condition }) {
  return (
    <span>
      <span className="text-muted">Condition: </span>
      <span className="font-medium text-ink">{CONDITION_LABELS[condition]}</span>
    </span>
  );
}

/**
 * The two top pre-loved grades get a tag of their own; other grades show as
 * text only. Premium+ (dark, lime star) reads as a step above Premium (light).
 */
export function ConditionBadge({ condition, className = "" }: { condition: Condition; className?: string }) {
  if (condition !== "premium-plus" && condition !== "premium") return null;
  const colours =
    condition === "premium-plus" ? "bg-forest-deep text-lime" : "bg-forest-soft text-forest ring-1 ring-forest/30";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${colours} ${className}`}
    >
      {condition === "premium-plus" ? <span aria-hidden="true">★</span> : null}
      {CONDITION_LABELS[condition]}
    </span>
  );
}

/** Only for light-up soles checked to work in both shoes (showsLightUpBadge). */
export function LightUpBadge({ className = "" }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-sm bg-ink px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-lime ${className}`}
    >
      Light-up
    </span>
  );
}

/** "20% OFF" (rounded down), or "Sale" under 1%: saleBadgeText. White on the danger red: 7:1 contrast. */
export function SaleBadge({ text, className = "" }: { text: string; className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-sm bg-danger px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white ${className}`}
    >
      {text}
    </span>
  );
}

/** A full-width "SOLD" band along the bottom of a sold pair's photo, clear of the shoe. */
export function SoldStamp() {
  return (
    <span className="pointer-events-none absolute inset-x-0 bottom-0 bg-danger py-1.5 text-center text-sm font-extrabold uppercase tracking-[0.3em] text-white sm:text-base">
      Sold
    </span>
  );
}
