import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRole, createDatabase, type Claims, type TestDatabase } from "./lib/db";

/*
 * Affiliate catalogue links (supabase/migrations/20261216120000_affiliate_links.sql)
 * on real PostgreSQL with every migration: who may create and change links,
 * retries, versions, and what an anonymous visitor learns from a token.
 */

const ADMIN = "a4100000-0000-4000-8000-0000000000a4";
const USER = "b4100000-0000-4000-8000-0000000000b4";
const claims = (sub: string, aal: "aal1" | "aal2" = "aal1"): Claims => ({ sub, role: "authenticated", aal });
const ADMIN2 = claims(ADMIN, "aal2");
let db: TestDatabase;

type Err = { code?: string; hint?: string };
type Link = { id: string; name: string; token: string; discount_bp: number; active: boolean; version: number; replayed?: boolean };

async function call<T>(who: Claims, sql: string, params: unknown[] = []): Promise<{ data: T | null; error: Err | null }> {
  const c = await db.pool.connect();
  try {
    const r = await asRole<{ r: T }>(c, who ? "authenticated" : "anon", who, sql, params);
    return { data: r.rows[0]?.r ?? null, error: null };
  } catch (e) {
    const err = e as Err;
    return { data: null, error: { code: err.code, hint: err.hint } };
  } finally {
    c.release();
  }
}
const create = (who: Claims, request: string, name: string, bp: number) =>
  call<Link>(who, "select public.admin_create_affiliate_link($1, $2, $3) as r", [request, name, bp]);
const update = (who: Claims, id: string, version: number, name: string, bp: number, active: boolean, renew = false) =>
  call<Link>(who, "select public.admin_update_affiliate_link($1, $2, $3, $4, $5, $6) as r", [id, version, name, bp, active, renew]);
const open = (token: string, who: Claims = null) => call<{ name: string; discount_bp: number } | null>(who, "select public.affiliate_link($1) as r", [token]);

beforeAll(async () => {
  db = await createDatabase("affiliate_links");
  await db.exec(`
    insert into auth.users (id, email) values ('${ADMIN}', 'af-admin@test.invalid'), ('${USER}', 'af-user@test.invalid');
    insert into public.admin_members (user_id) values ('${ADMIN}');`);
}, 240_000);

afterAll(async () => {
  await db?.close();
});

describe("affiliate links", () => {
  it("a verified admin creates a link; a retry returns the same link; a different payload is refused", async () => {
    const request = randomUUID();
    const first = await create(ADMIN2, request, "  Ahmed   Lahore ", 2500);
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ name: "Ahmed Lahore", discount_bp: 2500, active: true, version: 1 });
    expect(first.data!.token).toMatch(/^[0-9a-f]{64}$/);

    const again = await create(ADMIN2, request, "Ahmed Lahore", 2500);
    expect(again.data).toMatchObject({ id: first.data!.id, token: first.data!.token, replayed: true });

    const other = await create(ADMIN2, request, "Someone else", 2500);
    expect(other.error).toMatchObject({ code: "PT409", hint: "request_mismatch" });
  });

  it("refuses anyone who isn't a verified admin, and bad input", async () => {
    expect((await create(claims(ADMIN, "aal1"), randomUUID(), "X", 1000)).error).not.toBeNull();
    expect((await create(claims(USER, "aal2"), randomUUID(), "X", 1000)).error).not.toBeNull();
    expect((await create(null, randomUUID(), "X", 1000)).error).not.toBeNull();
    expect((await call(claims(USER, "aal2"), "select public.admin_list_affiliate_links() as r")).error).not.toBeNull();
    expect((await create(ADMIN2, randomUUID(), "   ", 1000)).error).toMatchObject({ hint: "bad_name" });
    expect((await create(ADMIN2, randomUUID(), "X", 9001)).error).toMatchObject({ hint: "bad_discount" });
    expect((await create(ADMIN2, randomUUID(), "X", -1)).error).toMatchObject({ hint: "bad_discount" });
  });

  it("anyone with an active link's token sees only its name and discount; nothing else answers", async () => {
    const link = (await create(ADMIN2, randomUUID(), "Sana", 3000)).data!;
    expect((await open(link.token)).data).toEqual({ name: "Sana", discount_bp: 3000 });
    expect((await open(link.token, claims(USER))).data).toEqual({ name: "Sana", discount_bp: 3000 });
    expect((await open("f".repeat(64))).data).toBeNull();
    expect((await open("not-a-token")).data).toBeNull();
    // The table itself is closed to every API role.
    expect((await call(null, "select count(*) as r from public.affiliate_links")).error).toMatchObject({ code: "42501" });
    expect((await call(ADMIN2, "select count(*) as r from public.affiliate_links")).error).toMatchObject({ code: "42501" });
  });

  it("edits need the current version; off stops the link; a new address stops the old one", async () => {
    const link = (await create(ADMIN2, randomUUID(), "Bilal", 2000)).data!;
    const saved = await update(ADMIN2, link.id, 1, "Bilal K", 2500, true);
    expect(saved.data).toMatchObject({ name: "Bilal K", discount_bp: 2500, version: 2, token: link.token });
    expect((await update(ADMIN2, link.id, 1, "Late", 2500, true)).error).toMatchObject({ code: "PT409", hint: "stale" });
    expect((await update(claims(USER, "aal2"), link.id, 2, "Nope", 2500, true)).error).not.toBeNull();

    expect((await update(ADMIN2, link.id, 2, "Bilal K", 2500, false)).data).toMatchObject({ active: false, version: 3 });
    expect((await open(link.token)).data).toBeNull();

    const renewed = (await update(ADMIN2, link.id, 3, "Bilal K", 2500, true, true)).data!;
    expect(renewed.token).not.toBe(link.token);
    expect((await open(link.token)).data).toBeNull();
    expect((await open(renewed.token)).data).toEqual({ name: "Bilal K", discount_bp: 2500 });

    const list = (await call<Link[]>(ADMIN2, "select public.admin_list_affiliate_links() as r")).data!;
    expect(list.find((l) => l.id === link.id)).toMatchObject({ token: renewed.token, version: 4 });
  });
});
