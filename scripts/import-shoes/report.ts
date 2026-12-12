import { CONDITION_LABELS } from "@/lib/catalog/labels";
import { formatPrice } from "@/lib/format";
import { GENDERS } from "./filename";
import type { PlannedProduct } from "./plan";
import type { Outcome } from "./run";
import type { ScanResult } from "./scan";

/* The dry-run preview, the ordered image manifest and the import summary. */

export type PriceInfo = { label: string; estimate: (score: number) => number | null };

const rs = (paisa: number | null | undefined) => (paisa == null ? "" : formatPrice(paisa / 100));
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

export function statusText(p: PlannedProduct) {
  if (p.status === "invalid") return "SKIP (invalid)";
  if (p.status === "duplicate") return "SKIP (already imported)";
  if (p.existing) return "RESUME (partly imported)";
  return "READY";
}

export function previewRows(products: PlannedProduct[], price: PriceInfo | null) {
  return products.map((p) => ({
    "#": String(p.number),
    Folder: p.folder || ".",
    Brand: p.fields?.brand ?? p.parsed?.brand ?? "",
    "Shoe name": p.parsed?.model ?? "",
    Gender: p.parsed ? GENDERS[p.parsed.genderCode].label : "",
    Condition: p.parsed ? CONDITION_LABELS[p.parsed.condition] : "",
    "%": p.parsed ? `${p.parsed.percent}%` : "",
    Price: p.parsed && price ? (rs(price.estimate(p.parsed.percent)) || (p.parsed.percent === 0 ? "needs pricing" : "too small")) : "group not set",
    "EU size": p.parsed ? String(p.parsed.size) : "",
    Images: String(p.photos.length),
    "Main image": p.photos[0]?.name ?? "",
    "Last image": p.photos.at(-1)?.name ?? "",
    Status: statusText(p),
    "Errors / warnings": [...p.errors.map((e) => `ERROR: ${e}`), ...p.warnings].join(" · "),
  }));
}

export function markdownTable(rows: Record<string, string>[]) {
  if (!rows.length) return "_None._\n";
  const head = Object.keys(rows[0]);
  return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${head.map((h) => cell(r[h])).join(" | ")} |`)].join("\n") + "\n";
}

export function csv(rows: Record<string, string>[]) {
  if (!rows.length) return "";
  const head = Object.keys(rows[0]);
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return "﻿" + [head.map(q).join(","), ...rows.map((r) => head.map((h) => q(r[h])).join(","))].join("\r\n") + "\r\n";
}

export function manifest(products: PlannedProduct[]) {
  const lines: string[] = [];
  for (const p of products) {
    lines.push(`### #${p.number} ${p.folder || "."} (${statusText(p)})`, "");
    p.photos.forEach((photo, i) => {
      const role = i === 0 ? " (main photo and thumbnail)" : i === p.photos.length - 1 ? " (product information, last)" : "";
      const sha = photo.sha256 ? ` · sha256 ${photo.sha256.slice(0, 12)}…` : ` · ${photo.error}`;
      lines.push(`${i + 1}. \`${photo.name}\`${role}${sha}`);
    });
    if (p.key) lines.push("", `Import key: \`${p.key}\``);
    lines.push("");
  }
  return lines.join("\n");
}

export function scanSection(scan: ScanResult) {
  const out = [`- Folders scanned: ${scan.folders}`, `- Images found: ${scan.images}`, `- Products identified: ${scan.groups.length}`];
  if (scan.issues.length) {
    out.push("", "**Photos that belong to no product (need your review):**", "");
    for (const i of scan.issues) out.push(`- \`${i.folder || "."}\`: ${i.reason} Files: ${i.files.map((f) => `\`${f}\``).join(", ")}`);
  }
  if (scan.otherFiles.length) out.push("", `**Other files (not photos; ignored):** ${scan.otherFiles.map((f) => `\`${f}\``).join(", ")}`);
  return out.join("\n") + "\n";
}

export function counts(products: PlannedProduct[]) {
  return {
    ready: products.filter((p) => p.status === "ready").length,
    duplicate: products.filter((p) => p.status === "duplicate").length,
    invalid: products.filter((p) => p.status === "invalid").length,
    readyPhotos: products.filter((p) => p.status === "ready").reduce((n, p) => n + p.photos.length, 0),
  };
}

export function outcomeSection(outcomes: Outcome[], products: PlannedProduct[]) {
  const by = (r: Outcome["result"]) => outcomes.filter((o) => o.result === r);
  const lines = [
    `- Products created now: ${by("created").length}`,
    `- Products resumed from an interrupted run: ${by("resumed").length}`,
    `- Products found from an earlier run (state file lost) and completed: ${by("found").length}`,
    `- Duplicates skipped (already imported): ${by("duplicate").length + products.filter((p) => p.status === "duplicate" && !outcomes.some((o) => o.number === p.number)).length}`,
    `- Products skipped as invalid: ${products.filter((p) => p.status === "invalid").length}`,
    `- Failed (left as unpublished drafts; run again): ${by("failed").length}`,
    `- Images uploaded now: ${outcomes.reduce((n, o) => n + o.photosUploaded, 0)}`,
  ];
  const failed = by("failed");
  if (failed.length) {
    lines.push("", "**Failures:**", "");
    for (const f of failed) lines.push(`- #${f.number} ${f.folder}: ${f.message}`);
  }
  return lines.join("\n") + "\n";
}
