import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { exifDateTaken, scanSource, timeFromName } from "./scan";

let root = "";
afterEach(() => root && rmSync(root, { recursive: true, force: true }));

function tree(files: Record<string, string>) {
  root = mkdtempSync(join(tmpdir(), "shoe-scan-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

const noExif = async () => null;
const META = "PUMA - Rebound V6 Low - u - p - 50 - 43.jpg";

describe("grouping and order", () => {
  it("one folder, one pair: camera photos in natural order, then the product-information photo last", async () => {
    const r = await scanSource(tree({
      [`Folder 1/${META}`]: "m",
      "Folder 1/20261206_120412.jpg": "f",
      "Folder 1/20261206_115826.jpg": "a",
      "Folder 1/20261206_115951.jpg": "c",
      "Folder 1/20261206_115913.jpg": "b",
    }), noExif);
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0].photos).toEqual(["20261206_115826.jpg", "20261206_115913.jpg", "20261206_115951.jpg", "20261206_120412.jpg", META]);
    expect(r.groups[0].metadata).toBe(META);
  });

  it("orders numbered names naturally (2 before 10) and folders naturally (Folder 2 before Folder 10)", async () => {
    const r = await scanSource(tree({
      "Folder 10/photo 10.jpg": "x", "Folder 10/photo 2.jpg": "y", [`Folder 10/${META}`]: "m",
      [`Folder 2/${META}`]: "m2", "Folder 2/a.png": "z",
    }), noExif);
    expect(r.groups.map((g) => g.folder)).toEqual(["Folder 2", "Folder 10"]);
    expect(r.groups[1].photos).toEqual(["photo 2.jpg", "photo 10.jpg", META]);
  });

  it("scans subfolders recursively and never mixes folders", async () => {
    const r = await scanSource(tree({
      [`Men/Batch A/${META}`]: "1", "Men/Batch A/20261206_100000.jpg": "2",
      [`Men/Batch B/${META}`]: "3", "Men/Batch B/20261206_090000.jpg": "4",
    }), noExif);
    expect(r.folders).toBe(4);
    expect(r.groups.map((g) => [g.folder, g.photos.length])).toEqual([["Men/Batch A", 2], ["Men/Batch B", 2]]);
  });

  it("lists photos without a product-information photo, and non-photo files, instead of dropping them", async () => {
    const r = await scanSource(tree({ "Loose/20261206_100000.jpg": "1", "Loose/notes.txt": "n", "Loose/shot.heic": "h" }), noExif);
    expect(r.groups).toEqual([]);
    expect(r.issues[0]).toMatchObject({ folder: "Loose", files: ["20261206_100000.jpg"] });
    expect(r.otherFiles).toEqual(["Loose/notes.txt", "Loose/shot.heic"]);
  });
});

describe("several pairs in one folder", () => {
  const A = "NIKE - Air Max 90 - m - p+ - 65 - 41-5.jpg";
  const B = "ASICS - GEL-KAYANO 30 - m - g - 30 - 44-5.jpg";

  it("is flagged for review when the product-information photos have no capture time", async () => {
    const r = await scanSource(tree({ "F/20261206_100000.jpg": "1", [`F/${A}`]: "2", "F/20261206_110000.jpg": "3", [`F/${B}`]: "4" }), noExif);
    expect(r.groups).toEqual([]);
    expect(r.issues[0].reason).toMatch(/can't be told reliably/);
    expect(r.issues[0].files).toHaveLength(4);
  });

  it("is split by capture time when every photo has one", async () => {
    const times: Record<string, number> = { [A]: Date.UTC(2026, 11, 6, 10, 5), [B]: Date.UTC(2026, 11, 6, 11, 5) };
    const r = await scanSource(
      tree({ "F/20261206_100000.jpg": "1", "F/20261206_100100.jpg": "2", [`F/${A}`]: "3", "F/20261206_110000.jpg": "4", [`F/${B}`]: "5" }),
      async (path) => times[path.split(/[\\/]/).pop()!] ?? null,
    );
    expect(r.issues).toEqual([]);
    expect(r.groups.map((g) => g.photos)).toEqual([
      ["20261206_100000.jpg", "20261206_100100.jpg", A],
      ["20261206_110000.jpg", B],
    ]);
  });

  it("is flagged when photos come after the last product-information photo", async () => {
    const times: Record<string, number> = { [A]: Date.UTC(2026, 11, 6, 10, 5), [B]: Date.UTC(2026, 11, 6, 11, 5) };
    const r = await scanSource(
      tree({ "F/20261206_100000.jpg": "1", [`F/${A}`]: "2", "F/20261206_110000.jpg": "3", [`F/${B}`]: "4", "F/20261206_120000.jpg": "5" }),
      async (path) => times[path.split(/[\\/]/).pop()!] ?? null,
    );
    expect(r.groups).toEqual([]);
    expect(r.issues[0].reason).toMatch(/after the last/);
  });
});

describe("capture times", () => {
  it("reads camera-style names", () => {
    expect(timeFromName("20261206_115826.jpg")).toBe(Date.UTC(2026, 11, 6, 11, 58, 26));
    expect(timeFromName("IMG_20261206_115826.jpg")).toBe(Date.UTC(2026, 11, 6, 11, 58, 26));
    expect(timeFromName("photo.jpg")).toBeNull();
  });

  it("reads EXIF DateTimeOriginal (little-endian TIFF)", () => {
    // TIFF header, IFD0 with one entry (ExifIFD pointer), Exif IFD with one entry (DateTimeOriginal).
    const b = Buffer.alloc(80);
    b.write("II", 0, "latin1"); b.writeUInt16LE(42, 2); b.writeUInt32LE(8, 4);
    b.writeUInt16LE(1, 8); b.writeUInt16LE(0x8769, 10); b.writeUInt16LE(4, 12); b.writeUInt32LE(1, 14); b.writeUInt32LE(26, 18);
    b.writeUInt16LE(1, 26); b.writeUInt16LE(0x9003, 28); b.writeUInt16LE(2, 30); b.writeUInt32LE(20, 32); b.writeUInt32LE(44, 36);
    b.write("2026:12:06 11:58:26\0", 44, "latin1");
    expect(exifDateTaken(Buffer.concat([Buffer.from("Exif\0\0", "latin1"), b]))).toBe(Date.UTC(2026, 11, 6, 11, 58, 26));
    expect(exifDateTaken(undefined)).toBeNull();
    expect(exifDateTaken(Buffer.from("nonsense"))).toBeNull();
  });
});
