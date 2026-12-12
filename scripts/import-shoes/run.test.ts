import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { photoId, sha256 } from "./ids";
import { makePlan, type PhotoCheck } from "./plan";
import { runImport, type Backend, type ImportState } from "./run";
import type { Group } from "./scan";

/* The import against an in-memory stand-in for the database and Storage. */

type FakeProduct = { slug: string; name: string; version: number; photoIds: string[] };

function fakeShop(options: { failUpload?: (path: string, attempt: number) => boolean; loseCreateAnswer?: number } = {}) {
  const products = new Map<string, FakeProduct>();
  const storage = new Set<string>();
  const uploads: string[] = [];
  const attempts = new Map<string, number>();
  let creates = 0;
  const backend: Backend = {
    listProducts: async () => [...products].map(([id, p]) => ({ id, slug: p.slug })),
    get: async (id) => {
      const p = products.get(id);
      return p ? { version: p.version, slug: p.slug, name: p.name, photoIds: [...p.photoIds] } : null;
    },
    create: async (fields) => {
      creates++;
      if ([...products.values()].some((p) => p.slug === fields.slug)) return { data: null, error: { code: "23505", message: "duplicate slug" } };
      const id = randomUUID();
      products.set(id, { slug: fields.slug, name: fields.name, version: 1, photoIds: [] });
      if (creates === options.loseCreateAnswer) return { data: null, error: { message: "fetch failed" } };
      return { data: { id }, error: null };
    },
    prepare: async () => ({ data: Buffer.from("webp"), width: 1500, height: 2000 }),
    upload: async (path) => {
      const n = (attempts.get(path) ?? 0) + 1;
      attempts.set(path, n);
      // Answers arrive in a random order of time; the import still waits for each.
      await new Promise((r) => setTimeout(r, Math.random() * 3));
      if (options.failUpload?.(path, n)) return { ok: false, message: "network down" };
      uploads.push(path);
      storage.add(path);
      return { ok: true };
    },
    addImage: async (a) => {
      const p = products.get(a.productId)!;
      if (p.photoIds.includes(a.imageId)) return { data: p.version, error: null };
      if (p.version !== a.version) return { data: null, error: { code: "PT409", hint: "version_conflict" } };
      p.photoIds.push(a.imageId);
      p.version++;
      return { data: p.version, error: null };
    },
    removeUpload: async (path) => void storage.delete(path),
    sleep: async () => {},
  };
  return { backend, products, uploads, attempts };
}

const check = async (path: string): Promise<PhotoCheck> => ({ ok: true, sha256: sha256(path), width: 1500, height: 2000, storedBytes: 1 });
const G = (folder: string, meta: string, n = 3): Group => ({
  folder,
  dir: `/src/${folder}`,
  photos: [...Array.from({ length: n }, (_, i) => `20261206_1000${String(i).padStart(2, "0")}.jpg`), meta],
  metadata: meta,
});
const GROUPS = [G("Folder 1", "PUMA - Rebound V6 Low - u - p - 50 - 43.jpg"), G("Folder 2", "NIKE - Air Max 90 - m - p+ - 65 - 41-5.jpg", 5)];

async function plan(groups = GROUPS, state?: ImportState, taken: string[] = []) {
  const known = new Map(Object.entries(state?.products ?? {}));
  return (await makePlan(groups, [], { checkPhoto: check, known, takenSlugs: taken })).products;
}
const newState = (): ImportState => ({ project: "test", products: {} });
const quiet = () => {};

describe("runImport", () => {
  it("creates one draft per pair with every photo in the source order (main photo first, information photo last)", async () => {
    const shop = fakeShop();
    const state = newState();
    const products = await plan();
    const outcomes = await runImport(products, shop.backend, state, async () => {}, quiet);
    expect(outcomes.map((o) => o.result)).toEqual(["created", "created"]);
    for (const p of products) {
      const id = state.products[p.key!].productId!;
      expect(shop.products.get(id)!.photoIds).toEqual(p.photos.map((x) => photoId(id, x.sha256!)));
      expect(state.products[p.key!].done).toBe(true);
    }
    expect(shop.uploads).toHaveLength(4 + 6);
  });

  it("running again creates and uploads nothing", async () => {
    const shop = fakeShop();
    const state = newState();
    await runImport(await plan(), shop.backend, state, async () => {}, quiet);
    const uploads = shop.uploads.length;
    const again = await plan(GROUPS, state, [...shop.products.values()].map((p) => p.slug));
    expect(again.map((p) => p.status)).toEqual(["duplicate", "duplicate"]);
    const outcomes = await runImport(again.filter((p) => p.status === "ready"), shop.backend, state, async () => {}, quiet);
    expect(outcomes).toEqual([]);
    expect(shop.products.size).toBe(2);
    expect(shop.uploads).toHaveLength(uploads);
  });

  it("recognises earlier imports by their photos when the state file is lost", async () => {
    const shop = fakeShop();
    await runImport(await plan(), shop.backend, newState(), async () => {}, quiet);
    const lost = newState();
    const products = await plan(GROUPS, lost, [...shop.products.values()].map((p) => p.slug));
    expect(products.map((p) => p.fields!.slug)).toEqual(["puma-rebound-v6-low-eu43-2", "nike-air-max-90-eu41-5-2"]);
    const outcomes = await runImport(products, shop.backend, lost, async () => {}, quiet);
    expect(outcomes.map((o) => o.result)).toEqual(["duplicate", "duplicate"]);
    expect(shop.products.size).toBe(2);
  });

  it("retries a failed upload, and after a lasting failure moves on and resumes that pair later without re-uploading", async () => {
    let down = true;
    // The third photo's upload fails every time while "down"; everything else works.
    const shop = fakeShop({ failUpload: () => down && shop.attempts.size === 3 });
    const state = newState();
    const products = await plan();
    const first = await runImport(products, shop.backend, state, async () => {}, quiet);
    expect(first[0]).toMatchObject({ result: "failed", photosUploaded: 2 });
    expect(first[0].message).toMatch(/couldn't upload 20261206_100002\.jpg/);
    expect(first[1].result).toBe("created"); // the next pair still imported
    const failedId = state.products[products[0].key!].productId!;
    expect(shop.products.get(failedId)!.photoIds).toHaveLength(2); // an unpublished draft, completed below

    down = false;
    const uploadsBefore = shop.uploads.length;
    const second = await runImport(await plan(GROUPS, state), shop.backend, state, async () => {}, quiet);
    expect(second.map((o) => o.result)).toEqual(["resumed", "duplicate"]);
    expect(second[0].photosUploaded).toBe(2);
    expect(shop.uploads.length - uploadsBefore).toBe(2);
    expect(shop.products.get(failedId)!.photoIds).toEqual(products[0].photos.map((x) => photoId(failedId, x.sha256!)));
  });

  it("retries a temporary upload failure and carries on", async () => {
    const shop = fakeShop({ failUpload: (_, attempt) => attempt === 1 });
    const outcomes = await runImport(await plan(), shop.backend, newState(), async () => {}, quiet);
    expect(outcomes.map((o) => o.result)).toEqual(["created", "created"]);
    expect([...shop.attempts.values()].every((n) => n === 2)).toBe(true);
  });

  it("finds a product whose creation answer was lost, by the web address saved first", async () => {
    const shop = fakeShop({ loseCreateAnswer: 1 });
    const state = newState();
    const outcomes = await runImport(await plan(), shop.backend, state, async () => {}, quiet);
    expect(outcomes.map((o) => o.result)).toEqual(["created", "created"]);
    expect(shop.products.size).toBe(2);
  });

  it("imports two physical pairs with identical details as two products", async () => {
    const shop = fakeShop();
    const meta = "NIKE - Air Max 90 - m - p+ - 65 - 41-5.jpg";
    const twins = [G("A", meta), { ...G("B", meta), photos: ["other_1.jpg", "other_2.jpg", meta] }];
    const outcomes = await runImport(await plan(twins), shop.backend, newState(), async () => {}, quiet);
    expect(outcomes.map((o) => o.result)).toEqual(["created", "created"]);
    expect([...shop.products.values()].map((p) => p.slug).sort()).toEqual(["nike-air-max-90-eu41-5", "nike-air-max-90-eu41-5-2"]);
  });

  it("stops (for that pair only) when its product has photos that aren't its source sequence", async () => {
    const shop = fakeShop();
    const state = newState();
    const products = await plan();
    await runImport(products, shop.backend, state, async () => {}, quiet);
    const entry = state.products[products[0].key!];
    entry.done = false;
    shop.products.get(entry.productId!)!.photoIds.reverse();
    const outcomes = await runImport(await plan(GROUPS, state), shop.backend, state, async () => {}, quiet);
    expect(outcomes[0]).toMatchObject({ result: "failed" });
    expect(outcomes[0].message).toMatch(/aren't this pair's source sequence/);
  });
});
