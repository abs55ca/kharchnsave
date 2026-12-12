import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { IMAGE_EXTENSIONS, looksLikeProductName } from "./filename";

/*
 * Finds the pairs in a folder tree. Every folder is handled on its own (photos
 * are never combined across folders), and inside a folder the order is the
 * photos' own: natural order of their names (20261206_115826 before
 * 20261206_120412; "photo 2" before "photo 10"), then the product-information
 * photo LAST.
 *
 * One product-information photo in a folder: every photo there is that pair.
 * Several: the folder is split only when every photo has a capture time (the
 * timestamp in its name, or the camera's EXIF "date taken") and each
 * product-information photo closes a run of photos. Anything else is flagged
 * for review, never guessed.
 */

export type Group = {
  /** Folder relative to the source folder ("" for the source folder itself). */
  folder: string;
  dir: string;
  /** File names in upload order: the first is the main photo, the last the product-information photo. */
  photos: string[];
  metadata: string;
};

export type ScanIssue = { folder: string; files: string[]; reason: string };

export type ScanResult = {
  folders: number;
  images: number;
  groups: Group[];
  /** Photos that belong to no product (each is listed; nothing is dropped silently). */
  issues: ScanIssue[];
  /** Files that aren't JPEG, PNG or WebP photos (listed, never uploaded). */
  otherFiles: string[];
};

export const naturalCompare = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare;

/** Capture time from a camera-style name: 20261206_115826, IMG_20261206_115826, 20261206-115826. */
export function timeFromName(name: string): number | null {
  const m = /(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})(\d{2})/.exec(name);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  const t = Date.UTC(y, mo - 1, d, h, mi, s);
  return Number.isNaN(t) ? null : t;
}

export type CaptureTime = (path: string) => Promise<number | null>;

export async function scanSource(root: string, captureTime: CaptureTime): Promise<ScanResult> {
  const result: ScanResult = { folders: 0, images: 0, groups: [], issues: [], otherFiles: [] };

  async function visit(dir: string) {
    const entries = (await readdir(dir, { withFileTypes: true })).sort((a, b) => naturalCompare(a.name, b.name));
    const folder = relative(root, dir).replace(/\\/g, "/");
    result.folders++;
    const images = entries.filter((e) => e.isFile() && IMAGE_EXTENSIONS.test(e.name)).map((e) => e.name);
    for (const e of entries) {
      if (e.isFile() && !IMAGE_EXTENSIONS.test(e.name) && !/^(desktop\.ini|thumbs\.db|\.ds_store)$/i.test(e.name)) {
        result.otherFiles.push(folder ? `${folder}/${e.name}` : e.name);
      }
    }
    result.images += images.length;
    if (images.length) await groupFolder(dir, folder, images);
    for (const e of entries) if (e.isDirectory()) await visit(join(dir, e.name));
  }

  async function groupFolder(dir: string, folder: string, images: string[]) {
    const metas = images.filter(looksLikeProductName);
    const others = images.filter((f) => !metas.includes(f));
    if (metas.length === 0) {
      result.issues.push({ folder, files: images, reason: "No product-information photo (named \"BRAND - SHOE NAME - GENDER - CONDITION - PERCENTAGE - EU SIZE\"); these photos weren't imported." });
      return;
    }
    if (metas.length === 1) {
      result.groups.push({ folder, dir, photos: [...others, metas[0]], metadata: metas[0] });
      return;
    }

    // Several pairs in one folder: only with a capture time for every photo.
    const timed: { name: string; time: number | null; meta: boolean }[] = [];
    for (const name of images) {
      const meta = metas.includes(name);
      const time = (meta ? null : timeFromName(name)) ?? (await captureTime(join(dir, name)));
      timed.push({ name, time, meta });
    }
    const untimed = timed.filter((t) => t.time === null);
    if (untimed.length) {
      result.issues.push({
        folder,
        files: images,
        reason: `${metas.length} product-information photos in one folder, and ${untimed.length} photo(s) have no capture time (${untimed.slice(0, 3).map((t) => t.name).join(", ")}${untimed.length > 3 ? ", …" : ""}), so which photos belong to which pair can't be told reliably. Put each pair in its own folder.`,
      });
      return;
    }
    timed.sort((a, b) => a.time! - b.time! || naturalCompare(a.name, b.name));
    const ties = timed.some((t, i) => i > 0 && t.time === timed[i - 1].time);
    const groups: Group[] = [];
    let run: string[] = [];
    for (const t of timed) {
      run.push(t.name);
      if (t.meta) {
        groups.push({ folder, dir, photos: run, metadata: t.name });
        run = [];
      }
    }
    const problem = ties
      ? "two photos have the same capture time"
      : run.length
        ? `${run.length} photo(s) were taken after the last product-information photo`
        : groups.some((g) => g.photos.length === 1)
          ? "a product-information photo directly follows another"
          : null;
    if (problem) {
      result.issues.push({ folder, files: images, reason: `${metas.length} product-information photos in one folder and ${problem}, so the pairs can't be separated reliably. Put each pair in its own folder.` });
      return;
    }
    result.groups.push(...groups);
  }

  await visit(root);
  result.groups.sort((a, b) => naturalCompare(a.folder, b.folder));
  return result;
}

/**
 * The EXIF "date taken" (DateTimeOriginal, tag 0x9003) from the raw EXIF
 * block sharp returns, as UTC milliseconds of the camera's local clock (only
 * compared with other photos' times). Null when it isn't there.
 */
export function exifDateTaken(exif: Buffer | undefined): number | null {
  if (!exif) return null;
  let tiff = exif.indexOf("Exif\0\0", 0, "latin1");
  tiff = tiff >= 0 ? tiff + 6 : 0;
  if (exif.length < tiff + 8) return null;
  const order = exif.toString("latin1", tiff, tiff + 2);
  if (order !== "II" && order !== "MM") return null;
  const le = order === "II";
  const u16 = (o: number) => (le ? exif.readUInt16LE(tiff + o) : exif.readUInt16BE(tiff + o));
  const u32 = (o: number) => (le ? exif.readUInt32LE(tiff + o) : exif.readUInt32BE(tiff + o));
  const findTag = (ifd: number, tag: number): number | null => {
    if (tiff + ifd + 2 > exif.length) return null;
    const count = u16(ifd);
    for (let i = 0; i < count; i++) {
      const entry = ifd + 2 + i * 12;
      if (tiff + entry + 12 > exif.length) return null;
      if (u16(entry) === tag) return entry;
    }
    return null;
  };
  try {
    const pointer = findTag(u32(4), 0x8769);
    if (pointer === null) return null;
    const entry = findTag(u32(pointer + 8), 0x9003);
    if (entry === null) return null;
    const text = exif.toString("latin1", tiff + u32(entry + 8), tiff + u32(entry + 8) + 19);
    const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(text);
    if (!m) return null;
    const [, y, mo, d, h, mi, s] = m.map(Number);
    return Date.UTC(y, mo - 1, d, h, mi, s);
  } catch {
    return null;
  }
}
