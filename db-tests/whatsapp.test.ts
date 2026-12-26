import { createHash, randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRole, createDatabase, simultaneously, type Claims, type TestDatabase } from "./lib/db";

/*
 * WhatsApp (supabase/migrations/20261221120000_whatsapp.sql) on real
 * PostgreSQL with every migration applied: the owner-alert outbox written in
 * the order's transaction, customer preferences, the worker's claims and
 * results, delivery statuses, inbound messages, STOP, order lookups,
 * confirming from a button, tracking, and WhatsApp-assisted orders.
 * Calls are made as Supabase's API makes them (anon or authenticated, one
 * transaction per call). Nothing here talks to Meta.
 */

const GATEWAY = "db-tests-gateway-secret-not-a-real-one-000007";
const WORKER = "db-tests-whatsapp-worker-secret-not-real-0007";
const ADMIN = "a7a7a7a7-0000-4000-8000-0000000000a7";
const USER = "b7b7b7b7-0000-4000-8000-0000000000b7";
const ADMIN2: Claims = { sub: ADMIN, role: "authenticated", aal: "aal2" };
const USER2: Claims = { sub: USER, role: "authenticated", aal: "aal2" };

let db: TestDatabase;

type Result<T> = { data: T | null; error: { code?: string; message?: string; hint?: string } | null };

async function call<T = unknown>(c: pg.PoolClient, who: Claims, sql: string, params: unknown[] = []): Promise<Result<T>> {
  try {
    const result = await asRole<{ r: T }>(c, who ? "authenticated" : "anon", who, sql, params);
    return { data: result.rows[0]?.r ?? null, error: null };
  } catch (error) {
    const e = error as { code?: string; message?: string; hint?: string };
    return { data: null, error: { code: e.code, message: e.message, hint: e.hint } };
  }
}

async function once<T = unknown>(who: Claims, sql: string, params: unknown[] = []) {
  const c = await db.pool.connect();
  try {
    return await call<T>(c, who, sql, params);
  } finally {
    c.release();
  }
}

async function must<T = Record<string, unknown>>(who: Claims, sql: string, params: unknown[] = []): Promise<T> {
  const { data, error } = await once<T>(who, sql, params);
  if (error) throw new Error(`${sql}: ${error.code} ${error.message}`);
  return data as T;
}
const admin = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => must<T>(ADMIN2, sql, params);
const worker = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => must<T>(null, sql, [WORKER, ...params]);

let productCount = 0;
async function product(price = 500000, stock = 5) {
  const code = `WA-${++productCount}`;
  await db.exec(`
    insert into public.products (item_code, slug, name, brand, department, styles, item_status, condition,
      colour, description, price_paisa, publication_status, listed_at)
    values ('${code}', 'wa-${productCount}', 'WhatsApp ${code}', 'Testbrand', 'men', '{sneakers}', 'new', 'new',
      'Black', 'Test', ${price}, 'draft', current_date);
    insert into public.product_variants (product_id, item_status, sku, size_eu, stock)
    select id, item_status, '${code}-40', 40, ${stock} from public.products where item_code = '${code}';
    insert into public.product_images (product_id, src, alt, width, height)
    select id, '/images/test.jpg', 'Test', 800, 800 from public.products where item_code = '${code}';
    update public.products set publication_status = 'published' where item_code = '${code}';`);
  return { sku: `${code}-40`, price, code };
}

const checkoutKey = () => randomBytes(32).toString("base64url");
const randomPhone = () => `+92301${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
const sha = (value: string) => createHash("sha256").update(value).digest();

type Placed = { result: string; order?: { order_number: string } };

async function placeOrder(phone = randomPhone(), p?: { sku: string; price: number }) {
  const item = p ?? (await product());
  const lines = [{ sku: item.sku, quantity: 1, unit_price_paisa: item.price }];
  const key = checkoutKey();
  const placed = await must<Placed>(null, "select public.place_cod_order($1, $2, $3) as r", [GATEWAY, key, JSON.stringify({
    lines, delivery_paisa: 30000, total_paisa: item.price + 30000,
    customer: { name: "Ayesha Test", phone, city: "Lahore", address: "House 1, Street 2, Test Town" },
  })]);
  if (placed.result !== "placed") throw new Error(JSON.stringify(placed));
  const { rows } = await db.query<{ id: string; source: string; version: number }>(
    "select id, source, version from public.orders where order_number = $1", [placed.order!.order_number]);
  return { id: rows[0].id, number: placed.order!.order_number, key, phone, source: rows[0].source, sku: item.sku };
}

const version = async (orderId: string) =>
  (await db.query<{ version: number }>("select version from public.orders where id = $1", [orderId])).rows[0].version;
const confirm = async (orderId: string) =>
  admin("select public.admin_confirm_order($1, $2, $3) as r", [orderId, await version(orderId), randomUUID()]);
const dispatch = async (orderId: string, tracking = "TCS123", url: string | null = null) =>
  admin("select public.admin_dispatch_order($1, $2, $3, 'TCS', $4, null, $5) as r", [orderId, await version(orderId), randomUUID(), tracking, url]);

const jobs = async (orderId: string) =>
  (await db.query<{ id: number; kind: string; status: string; dedupe_key: string; phone: string | null }>(
    "select id::int as id, kind, status, dedupe_key, phone from public.whatsapp_outbox where order_id = $1 order by id", [orderId])).rows;

const setPreference = (key: string, optedIn: boolean, source = "checkout") =>
  must<{ result: string; opted_in?: boolean }>(null, "select public.whatsapp_set_order_preference($1, $2, $3, 'v1', $4) as r",
    [GATEWAY, key, optedIn, source]);

async function settings(changes: { proactive?: boolean; tracking?: boolean; replies?: boolean }) {
  const { rows } = await db.query<{ version: number; proactive_confirmation: boolean; auto_tracking: boolean; auto_replies: boolean }>(
    "select * from public.whatsapp_settings");
  const s = rows[0];
  await admin("select public.admin_whatsapp_update_settings($1, $2, $3, $4) as r",
    [s.version, changes.proactive ?? s.proactive_confirmation, changes.tracking ?? s.auto_tracking, changes.replies ?? s.auto_replies]);
}

/** Every queued job is claimed (so tests start from an empty queue). */
async function drain() {
  await db.query("update public.whatsapp_outbox set status = 'cancelled' where status in ('queued', 'sending')");
}

beforeAll(async () => {
  db = await createDatabase("whatsapp");
  await db.exec(`
    insert into private.checkout_gateway_keys (key_hash, label) values (sha256(convert_to('${GATEWAY}', 'UTF8')), 'db-tests');
    insert into private.whatsapp_gateway_keys (key_hash, label) values (sha256(convert_to('${WORKER}', 'UTF8')), 'db-tests');
    insert into auth.users (id, email) values ('${ADMIN}', 'wa-admin@test.invalid'), ('${USER}', 'wa-user@test.invalid');
    insert into public.admin_members (user_id) values ('${ADMIN}');
    -- TEST VALUES ONLY.
    update public.shop_settings set delivery_area_mode = 'nationwide', standard_delivery_fee_paisa = 30000,
      free_delivery_enabled = false, max_lines_per_order = 10, max_units_per_order = 50, max_units_per_line = 20,
      max_open_orders_per_phone = 20, place_attempts_per_ip_10min = 1000, place_attempts_per_ip_day = 10000,
      lookups_per_ip_10min = 1000, quotes_per_ip_10min = 1000, orders_per_minute_global = 10000, orders_open = true;`);
});

afterAll(async () => {
  await db?.close();
});

// ---------------------------------------------------------------------------

describe("website checkout", () => {
  it.each([true, false, null])("confirms once and respects WhatsApp consent %s", async (answer) => {
    const { sku, price } = await product();
    const phone = randomPhone();
    const key = checkoutKey();
    const body = JSON.stringify({
      lines: [{ sku, quantity: 1, unit_price_paisa: price }], delivery_paisa: 30000, total_paisa: price + 30000,
      customer: { name: "Website Test", phone, city: "Lahore", address: "House 1, Street 2, Test Town" },
    });
    const place = (consent: boolean | null) => must<Placed>(null,
      "select public.place_website_order($1,$2,$3,$4,'checkout-v1') as r", [GATEWAY, key, body, consent]);
    const result = await place(answer);
    expect(result).toMatchObject({ result: "placed", order: { status: "confirmed", hold_expires_at: null } });
    expect(await place(!answer)).toMatchObject({ result: "existing", order: { status: "confirmed" } });
    const id = (await db.query("select id from public.orders where order_number=$1", [result.order!.order_number])).rows[0].id;
    expect((await jobs(id)).map(j => j.kind)).toEqual(answer ? ["owner_new_order", "customer_confirmation"] : ["owner_new_order"]);
    expect((await db.query("select kind from public.order_events where order_id=$1 order by id", [id])).rows)
      .toEqual([{ kind: "placed" }, { kind: "confirmed" }]);
    if (answer) {
      expect((await db.query("select payload from public.whatsapp_outbox where order_id=$1 and kind='customer_confirmation'", [id])).rows[0].payload)
        .toEqual({ type: "website_receipt" });
      await setPreference(key, false, "order_page");
      expect((await jobs(id))[1].status).toBe("cancelled");
    }
  });
});

describe("1. the owner alert is written with the order", () => {
  it("one owner alert per online order, in the order's own transaction; the order is marked as from the website", async () => {
    const o = await placeOrder();
    expect(o.source).toBe("website");
    const j = await jobs(o.id);
    expect(j).toEqual([expect.objectContaining({ kind: "owner_new_order", status: "queued", dedupe_key: `owner_new_order:${o.id}`, phone: null })]);
  });

  it("a retry of the same order (same key) adds nothing", async () => {
    const o = await placeOrder();
    const again = await must<Placed>(null, "select public.place_cod_order($1, $2, $3) as r", [GATEWAY, o.key, JSON.stringify({
      lines: [{ sku: o.sku, quantity: 1, unit_price_paisa: 500000 }], delivery_paisa: 30000, total_paisa: 530000,
      customer: { name: "Ayesha Test", phone: o.phone, city: "Lahore", address: "House 1, Street 2, Test Town" },
    })]);
    expect(again.result).toBe("existing");
    expect(await jobs(o.id)).toHaveLength(1);
  });

  it("a refused order (price changed) writes no alert", async () => {
    const before = (await db.query("select count(*)::int n from public.whatsapp_outbox")).rows[0].n;
    const p = await product(400000);
    const refused = await must<Placed>(null, "select public.place_cod_order($1, $2, $3) as r", [GATEWAY, checkoutKey(), JSON.stringify({
      lines: [{ sku: p.sku, quantity: 1, unit_price_paisa: 1 }], delivery_paisa: 30000, total_paisa: 30001,
      customer: { name: "Ayesha Test", phone: randomPhone(), city: "Lahore", address: "House 1, Street 2, Test Town" },
    })]);
    expect(refused.result).toBe("quote_changed");
    expect((await db.query("select count(*)::int n from public.whatsapp_outbox")).rows[0].n).toBe(before);
  });

  it("an order's source can't be changed afterwards", async () => {
    const o = await placeOrder();
    await expect(db.query("update public.orders set source = 'whatsapp' where id = $1", [o.id])).rejects.toThrow(/source never changes/);
  });
});

describe("2. customer preference for WhatsApp updates", () => {
  it("checkout records the answer once, with its copy version; a retry doesn't change it", async () => {
    const o = await placeOrder();
    expect((await setPreference(o.key, true)).result).toBe("saved");
    expect((await setPreference(o.key, false)).result).toBe("unchanged");
    const { rows } = await db.query("select phone, opted_in, copy_version, source from public.whatsapp_order_preferences where order_id = $1", [o.id]);
    expect(rows[0]).toEqual({ phone: o.phone, opted_in: true, copy_version: "v1", source: "checkout" });
    const events = await db.query("select kind, source from public.whatsapp_consent_events where order_id = $1", [o.id]);
    expect(events.rows).toEqual([{ kind: "opt_in", source: "checkout" }]);
  });

  it("the order page can turn it on and off; off cancels queued customer messages", async () => {
    await settings({ proactive: true });
    try {
      const o = await placeOrder();
      await setPreference(o.key, false);
      expect((await jobs(o.id)).map((j) => j.kind)).toEqual(["owner_new_order"]);
      await setPreference(o.key, true, "order_page");
      expect((await jobs(o.id)).map((j) => `${j.kind}:${j.status}`)).toEqual(["owner_new_order:queued", "customer_confirmation:queued"]);
      await setPreference(o.key, false, "order_page");
      expect((await jobs(o.id)).map((j) => `${j.kind}:${j.status}`)).toEqual(["owner_new_order:queued", "customer_confirmation:cancelled"]);
      // On again: the same confirmation request isn't queued a second time.
      await setPreference(o.key, true, "order_page");
      expect((await jobs(o.id)).filter((j) => j.kind === "customer_confirmation")).toHaveLength(1);
    } finally {
      await settings({ proactive: false });
    }
  });

  it("needs the checkout gateway secret and a real order key; nothing leaks for a wrong key", async () => {
    const o = await placeOrder();
    const wrong = await once(null, "select public.whatsapp_set_order_preference($1, $2, true, 'v1', 'checkout') as r", ["x".repeat(40), o.key]);
    expect(wrong.error?.code).toBe("42501");
    expect(await setPreference(checkoutKey(), true)).toEqual({ result: "not_found" });
    const read = await must(null, "select public.whatsapp_order_preference($1, $2) as r", [GATEWAY, o.key]);
    expect(read).toEqual({ opted_in: null, phone_last_digits: o.phone.slice(-3) });
  });
});

describe("3. who may call what", () => {
  it("worker functions refuse a wrong secret, and signed-in users can't call them at all", async () => {
    const bad = await once(null, "select public.whatsapp_claim_outbox($1, 5) as r", ["y".repeat(40)]);
    expect(bad.error?.code).toBe("42501");
    const signedIn = await once(USER2, "select public.whatsapp_claim_outbox($1, 5) as r", [WORKER]);
    expect(signedIn.error?.code).toBe("42501");
  });

  it("admin functions refuse anyone but a verified admin", async () => {
    for (const who of [null, USER2, { sub: ADMIN, role: "authenticated", aal: "aal1" } as Claims]) {
      const r = await once(who, "select public.admin_whatsapp_health() as r");
      expect(r.error?.code, JSON.stringify(who)).toBe("42501");
    }
    expect(await admin("select public.admin_whatsapp_health() as r")).toMatchObject({ gateway_registered: true });
  });

  it("only a verified admin reads the WhatsApp tables; nobody writes them directly", async () => {
    for (const table of ["whatsapp_outbox", "whatsapp_messages", "whatsapp_contacts", "whatsapp_order_preferences", "whatsapp_order_drafts"]) {
      const c = await db.pool.connect();
      try {
        const asUser = await asRole<{ n: number }>(c, "authenticated", USER2, `select count(*)::int n from public.${table}`);
        expect(asUser.rows[0].n, table).toBe(0);
        const anon = await call(c, null, `select count(*)::int r from public.${table}`);
        expect(anon.error?.code, table).toBe("42501");
        const write = await call(c, ADMIN2, `delete from public.${table} where false`);
        expect(write.error?.code, table).toBe("42501");
      } finally {
        c.release();
      }
    }
    const owner = await db.query("select count(*)::int n from public.whatsapp_outbox");
    const asAdmin = await must<number>(ADMIN2, "select count(*)::int r from public.whatsapp_outbox");
    expect(asAdmin).toBe(owner.rows[0].n);
  });
});

describe("4. the worker's queue", () => {
  it("concurrent workers never claim the same job", async () => {
    await drain();
    for (let i = 0; i < 6; i++) await placeOrder();
    const results = await simultaneously(db, 4, async (c, _i, wait) => {
      await wait();
      const r = await call<{ id: number }[]>(c, null, "select public.whatsapp_claim_outbox($1, 3) as r", [WORKER]);
      return (r.data ?? []).map((j) => j.id);
    });
    const ids = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });

  it("a claimed job carries the order; sent is recorded once; a second result is ignored", async () => {
    await drain();
    const o = await placeOrder();
    const [job] = await worker<{ id: number; kind: string; order: { order_number: string; customer_phone: string; items: unknown[] } }[]>(
      "select public.whatsapp_claim_outbox($1, 10) as r");
    expect(job.kind).toBe("owner_new_order");
    expect(job.order.order_number).toBe(o.number);
    expect(job.order.items).toHaveLength(1);
    const finish = (outcome: string) => worker("select public.whatsapp_finish_outbox($1, $2, $3, $4, null, null, 'body', null, null, false) as r",
      [job.id, outcome, `wamid.${randomUUID()}`]);
    expect(await finish("sent")).toEqual({ result: "saved" });
    expect(await finish("failed")).toEqual({ result: "not_claimed" });
    expect((await jobs(o.id))[0].status).toBe("sent");
  });

  it("a temporary failure is retried later, then gives up after 8 attempts", async () => {
    await drain();
    const o = await placeOrder();
    for (let attempt = 1; attempt <= 8; attempt++) {
      await db.query("update public.whatsapp_outbox set next_attempt_at = now() where order_id = $1", [o.id]);
      const claimed = await worker<{ id: number; attempts: number }[]>("select public.whatsapp_claim_outbox($1, 10) as r");
      expect(claimed.map((j) => j.attempts)).toEqual([attempt]);
      await worker("select public.whatsapp_finish_outbox($1, $2, 'retry', null, 'HTTP 503', 30, null, null, null, false) as r", [claimed[0].id]);
    }
    const [row] = (await db.query("select status, last_error from public.whatsapp_outbox where order_id = $1", [o.id])).rows;
    expect(row).toEqual({ status: "failed", last_error: "HTTP 503" });
  });

  it("a job left 'sending' by a worker that stopped becomes 'uncertain', never resent by itself", async () => {
    await drain();
    const o = await placeOrder();
    await worker("select public.whatsapp_claim_outbox($1, 10) as r");
    await db.query("update public.whatsapp_outbox set locked_until = now() - interval '1 second' where order_id = $1", [o.id]);
    expect(await worker("select public.whatsapp_claim_outbox($1, 10) as r")).toEqual([]);
    expect((await jobs(o.id))[0].status).toBe("uncertain");
    // Staff checked WhatsApp: it didn't arrive. Send again.
    const [job] = await jobs(o.id);
    await admin("select public.admin_whatsapp_resolve_job($1, 'resend') as r", [job.id]);
    expect((await jobs(o.id))[0].status).toBe("queued");
  });
});

describe("5. delivery statuses", () => {
  async function sentJob() {
    await drain();
    const o = await placeOrder();
    await setPreference(o.key, true);
    await confirm(o.id);
    await dispatch(o.id);
    await admin("select public.admin_whatsapp_send_tracking($1, $2, false) as r", [o.id, randomUUID()]);
    const claimed = await worker<{ id: number; kind: string }[]>("select public.whatsapp_claim_outbox($1, 10) as r");
    return { o, job: claimed.find((j) => j.kind === "customer_tracking")! };
  }

  it("never go backwards, and duplicates are ignored", async () => {
    const { o, job } = await sentJob();
    const wamid = `wamid.${randomUUID()}`;
    await worker("select public.whatsapp_finish_outbox($1, $2, 'sent', $3, null, null, 'Tracking', 'tracking', null, false) as r", [job.id, wamid]);
    const status = (s: string, code: string | null = null) => worker("select public.whatsapp_record_status($1, $2, $3, now(), $4) as r", [wamid, s, code]);
    expect(await status("read")).toEqual({ result: "saved" });
    expect(await status("delivered")).toEqual({ result: "saved" });
    expect(await status("failed", "131026")).toEqual({ result: "saved" });
    expect(await status("read")).toEqual({ result: "duplicate" });
    const msg = await db.query("select status from public.whatsapp_messages where provider_message_id = $1", [wamid]);
    expect(msg.rows[0].status).toBe("read");
    const j = await db.query("select delivery_status from public.whatsapp_outbox where id = $1", [job.id]);
    expect(j.rows[0].delivery_status).toBe("read");
    expect((await jobs(o.id)).find((x) => x.id === job.id)?.status).toBe("sent");
  });

  it("a status that arrives before the send was saved is applied when it is", async () => {
    const { job } = await sentJob();
    const wamid = `wamid.${randomUUID()}`;
    await worker("select public.whatsapp_record_status($1, $2, 'delivered', now(), null) as r", [wamid]);
    await worker("select public.whatsapp_finish_outbox($1, $2, 'sent', $3, null, null, 'Tracking', 'tracking', null, false) as r", [job.id, wamid]);
    const j = await db.query("select delivery_status from public.whatsapp_outbox where id = $1", [job.id]);
    expect(j.rows[0].delivery_status).toBe("delivered");
  });
});

describe("6. inbound messages, the 24-hour window and STOP", () => {
  it("a message is recorded once (Meta's retries are recognised) and opens the window", async () => {
    const phone = randomPhone();
    const id = `wamid.in.${randomUUID()}`;
    const first = await worker<{ duplicate: boolean; contact: { window_open: boolean } }>(
      "select public.whatsapp_record_inbound($1, $2, $3, 'text', 'Salam', 'Ayesha', now()) as r", [phone, id]);
    expect(first.duplicate).toBe(false);
    expect(first.contact.window_open).toBe(true);
    const again = await worker("select public.whatsapp_record_inbound($1, $2, $3, 'text', 'Salam', 'Ayesha', now()) as r", [phone, id]);
    expect(again).toEqual({ duplicate: true });
    const c = await db.query("select unread, needs_reply, profile_name from public.whatsapp_contacts where phone = $1", [phone]);
    expect(c.rows[0]).toEqual({ unread: 1, needs_reply: true, profile_name: "Ayesha" });
  });

  it("staff replies only inside the window; a reply takes the conversation over", async () => {
    const phone = randomPhone();
    const closed = await once(ADMIN2, "select public.admin_whatsapp_reply($1, $2, 'Hello') as r", [phone, randomUUID()]);
    expect(closed.error?.hint).toBe("window_closed");
    await worker("select public.whatsapp_record_inbound($1, $2, $3, 'text', 'Hi', null, now() - interval '25 hours') as r", [phone, `wamid.${randomUUID()}`]);
    expect((await once(ADMIN2, "select public.admin_whatsapp_reply($1, $2, 'Hello') as r", [phone, randomUUID()])).error?.hint).toBe("window_closed");
    await worker("select public.whatsapp_record_inbound($1, $2, $3, 'text', 'Hi', null, now()) as r", [phone, `wamid.${randomUUID()}`]);
    const requestId = randomUUID();
    expect(await admin("select public.admin_whatsapp_reply($1, $2, 'Hello') as r", [phone, requestId])).toEqual({ result: "queued" });
    expect(await admin("select public.admin_whatsapp_reply($1, $2, 'Hello') as r", [phone, requestId])).toEqual({ result: "replayed" });
    const c = await db.query("select takeover_by from public.whatsapp_contacts where phone = $1", [phone]);
    expect(c.rows[0].takeover_by).toBe(ADMIN);
    await admin("select public.admin_whatsapp_takeover($1, false) as r", [phone]);
    expect((await db.query("select takeover_by from public.whatsapp_contacts where phone = $1", [phone])).rows[0].takeover_by).toBeNull();
  });

  it("STOP cancels queued proactive messages and blocks new ones until the customer opts in again", async () => {
    await settings({ tracking: true });
    try {
      const o = await placeOrder();
      await setPreference(o.key, true);
      await confirm(o.id);
      await worker("select public.whatsapp_set_opt_out($1, $2, true) as r", [o.phone]);
      await dispatch(o.id);
      expect((await jobs(o.id)).map((j) => j.kind)).toEqual(["owner_new_order"]);

      // A new explicit opt-in (order page) after STOP: automatic tracking works again.
      await setPreference(o.key, false, "order_page");
      await setPreference(o.key, true, "order_page");
      const o2 = await placeOrder(o.phone);
      await setPreference(o2.key, true);
      await confirm(o2.id);
      await dispatch(o2.id, "TCS999");
      expect((await jobs(o2.id)).map((j) => j.kind)).toEqual(["owner_new_order", "customer_tracking"]);
    } finally {
      await settings({ tracking: false });
    }
  });

  it("STOP cancels what's already queued", async () => {
    await settings({ proactive: true });
    try {
      const o = await placeOrder();
      await setPreference(o.key, true);
      expect((await jobs(o.id)).find((j) => j.kind === "customer_confirmation")?.status).toBe("queued");
      expect(await worker("select public.whatsapp_set_opt_out($1, $2, true) as r", [o.phone])).toEqual({ cancelled: 1 });
      expect((await jobs(o.id)).find((j) => j.kind === "customer_confirmation")?.status).toBe("cancelled");
    } finally {
      await settings({ proactive: false });
    }
  });
});

describe("7. which order a sender may ask about", () => {
  it("reference and sender number must both match; every mismatch gets the same answer", async () => {
    const o = await placeOrder();
    const lookup = (phone: string, ref: string) => worker<{ result: string; order?: { order_number: string } }>(
      "select public.whatsapp_lookup_order($1, $2, $3) as r", [phone, ref]);
    expect((await lookup(o.phone, o.number)).order?.order_number).toBe(o.number);
    expect((await lookup(o.phone, o.number.replace("-", "").toLowerCase())).result).toBe("found");
    expect(await lookup(randomPhone(), o.number)).toEqual({ result: "not_verified" });
    expect(await lookup(o.phone, "KO-999999")).toEqual({ result: "not_verified" });
    expect(await lookup(o.phone, "hello")).toEqual({ result: "not_verified" });
  });

  it("guessing is rate-limited per number", async () => {
    const phone = randomPhone();
    const results: string[] = [];
    for (let i = 0; i < 12; i++) results.push((await worker<{ result: string }>("select public.whatsapp_lookup_order($1, $2, 'KO-100000') as r", [phone])).result);
    expect(results.slice(0, 10).every((r) => r === "not_verified")).toBe(true);
    expect(results.slice(10)).toEqual(["rate_limited", "rate_limited"]);
  });
});

describe("8. confirming an order from a WhatsApp button", () => {
  const token = () => randomBytes(24).toString("base64url");
  const issue = (t: string, orderId: string, phone: string) => worker<{ result: string }>(
    "select public.whatsapp_issue_token($1, $2, 'confirm_order', $3, null, $4, 60) as r", [sha(t), orderId, phone]);
  const press = (t: string, phone: string) => worker<{ result: string }>("select public.whatsapp_confirm_order($1, $2, $3) as r", [sha(t), phone]);

  it("confirms through the staff confirmation; a second press is harmless", async () => {
    const o = await placeOrder();
    const t = token();
    expect((await issue(t, o.id, o.phone)).result).toBe("issued");
    expect((await press(t, o.phone)).result).toBe("confirmed");
    expect((await press(t, o.phone)).result).toBe("already");
    const ev = await db.query("select kind, actor, details from public.order_events where order_id = $1 and kind = 'confirmed'", [o.id]);
    expect(ev.rows).toEqual([{ kind: "confirmed", actor: "customer", details: { via: "whatsapp" } }]);
  });

  it("refused from another number, after the order changed, or for an unknown token", async () => {
    const o = await placeOrder();
    expect((await issue(token(), o.id, randomPhone())).result).toBe("not_allowed");
    const t = token();
    await issue(t, o.id, o.phone);
    expect((await press(t, randomPhone())).result).toBe("invalid");
    expect((await press(token(), o.phone)).result).toBe("invalid");
    await db.query("update public.orders set delivery_note = 'changed' where id = $1", [o.id]);
    expect((await press(t, o.phone)).result).toBe("stale");
    expect((await db.query("select status from public.orders where id = $1", [o.id])).rows[0].status).toBe("awaiting_confirmation");
  });

  it("an expired hold releases the order instead", async () => {
    const o = await placeOrder();
    const t = token();
    await issue(t, o.id, o.phone);
    await db.exec(`set local session_replication_role = replica;
      update public.orders set hold_expires_at = now() - interval '1 minute' where id = '${o.id}';`);
    expect((await press(t, o.phone)).result).toBe("expired");
    expect((await db.query("select status from public.orders where id = $1", [o.id])).rows[0].status).toBe("cancelled");
  });

  it("a cancelled order can't be confirmed", async () => {
    const o = await placeOrder();
    const t = token();
    await issue(t, o.id, o.phone);
    await admin("select public.admin_cancel_order($1, $2, $3, 'customer_request') as r", [o.id, await version(o.id), randomUUID()]);
    expect((await press(t, o.phone)).result).toBe("not_allowed");
  });

  it("staff confirmation still works as before", async () => {
    const o = await placeOrder();
    const requestId = randomUUID();
    const v = await version(o.id);
    expect(await admin("select public.admin_confirm_order($1, $2, $3) as r", [o.id, v, requestId])).toMatchObject({ result: "done", status: "confirmed" });
    expect(await admin("select public.admin_confirm_order($1, $2, $3) as r", [o.id, v, requestId])).toMatchObject({ result: "replayed" });
  });
});

describe("9. tracking", () => {
  it("saving tracking before dispatch never dispatches; dispatch keeps it", async () => {
    const o = await placeOrder();
    await confirm(o.id);
    await admin("select public.admin_update_tracking($1, $2, $3, 'Leopards', 'LP-1', 'https://leopardscourier.com/track?cn=LP-1') as r",
      [o.id, await version(o.id), randomUUID()]);
    const before = (await db.query("select status, courier, tracking_number, tracking_url from public.orders where id = $1", [o.id])).rows[0];
    expect(before).toEqual({ status: "confirmed", courier: "Leopards", tracking_number: "LP-1", tracking_url: "https://leopardscourier.com/track?cn=LP-1" });
    await admin("select public.admin_dispatch_order($1, $2, $3, 'Leopards', null) as r", [o.id, await version(o.id), randomUUID()]);
    const after = (await db.query("select status, tracking_number, tracking_url from public.orders where id = $1", [o.id])).rows[0];
    expect(after).toEqual({ status: "dispatched", tracking_number: "LP-1", tracking_url: "https://leopardscourier.com/track?cn=LP-1" });
    const ev = await db.query("select kind from public.order_events where order_id = $1 order by id", [o.id]);
    expect(ev.rows.map((r) => r.kind)).toEqual(["placed", "confirmed", "tracking_updated", "dispatched"]);
  });

  it("refuses unsafe tracking links and an order not yet confirmed", async () => {
    const o = await placeOrder();
    const early = await once(ADMIN2, "select public.admin_update_tracking($1, $2, $3, 'TCS', 'T1', null) as r", [o.id, await version(o.id), randomUUID()]);
    expect(early.error?.hint).toBe("bad_transition");
    await confirm(o.id);
    for (const url of ["http://tcs.com.pk/track", "javascript:alert(1)", "https://x"]) {
      const r = await once(ADMIN2, "select public.admin_update_tracking($1, $2, $3, 'TCS', 'T1', $4) as r", [o.id, await version(o.id), randomUUID(), url]);
      expect(r.error?.hint, url).toBe("invalid_tracking_url");
    }
  });

  it("automatic and staff sends share one key; a resend is deliberate and audited", async () => {
    await settings({ tracking: true });
    try {
      const o = await placeOrder();
      await setPreference(o.key, true);
      await confirm(o.id);
      await dispatch(o.id, "TCS-7");
      expect((await jobs(o.id)).filter((j) => j.kind === "customer_tracking")).toHaveLength(1);
      const manual = await admin("select public.admin_whatsapp_send_tracking($1, $2, false) as r", [o.id, randomUUID()]);
      expect(manual).toMatchObject({ result: "already" });
      const resendId = randomUUID();
      expect(await admin("select public.admin_whatsapp_send_tracking($1, $2, true) as r", [o.id, resendId])).toMatchObject({ result: "queued" });
      expect(await admin("select public.admin_whatsapp_send_tracking($1, $2, true) as r", [o.id, resendId])).toEqual({ result: "replayed" });
      expect((await jobs(o.id)).filter((j) => j.kind === "customer_tracking")).toHaveLength(2);
      const audit = await db.query("select note from public.order_events where order_id = $1 and kind = 'whatsapp'", [o.id]);
      expect(audit.rows).toEqual([{ note: "Tracking re-sent on WhatsApp" }]);

      // Corrected tracking: a new message (new details), once.
      await admin("select public.admin_update_tracking($1, $2, $3, 'TCS', 'TCS-8', null) as r", [o.id, await version(o.id), randomUUID()]);
      expect((await jobs(o.id)).filter((j) => j.kind === "customer_tracking")).toHaveLength(3);
    } finally {
      await settings({ tracking: false });
    }
  });

  it("no automatic tracking without the customer's opt-in or with the setting off", async () => {
    await settings({ tracking: true });
    try {
      const o = await placeOrder();
      await confirm(o.id);
      await dispatch(o.id);
      expect((await jobs(o.id)).map((j) => j.kind)).toEqual(["owner_new_order"]);
    } finally {
      await settings({ tracking: false });
    }
    const o2 = await placeOrder();
    await setPreference(o2.key, true);
    await confirm(o2.id);
    await dispatch(o2.id);
    expect((await jobs(o2.id)).map((j) => j.kind)).toEqual(["owner_new_order"]);
  });

  it("the staff button needs a dispatched order with tracking", async () => {
    const o = await placeOrder();
    await confirm(o.id);
    const r = await once(ADMIN2, "select public.admin_whatsapp_send_tracking($1, $2, false) as r", [o.id, randomUUID()]);
    expect(r.error?.hint).toBe("not_dispatched");
  });
});

describe("10. WhatsApp-assisted orders", () => {
  type Draft = { id: string; status: string; version: number; quote_version: number; quote: { total_paisa: number; exact: boolean } | null };
  const customer = { name: "Bilal Test", city: "Karachi", address: "Flat 4, Block 5, Test Society" };

  async function quotedDraft(phone = randomPhone()) {
    const p = await product(700000);
    await worker("select public.whatsapp_record_inbound($1, $2, $3, 'text', 'Is this available?', null, now()) as r", [phone, `wamid.${randomUUID()}`]);
    let d = await admin<Draft>("select public.admin_whatsapp_save_draft(null, null, $1, $2, $3) as r",
      [phone, JSON.stringify([{ sku: p.sku, quantity: 1 }]), JSON.stringify(customer)]);
    d = await admin<Draft>("select public.admin_whatsapp_quote_draft($1, $2) as r", [d.id, d.version]);
    return { d, p, phone };
  }

  async function placeDraft(draft: { lines: { sku: string; quantity: number }[]; quote: { priced_lines: { sku: string; quantity: number; unit_price_paisa: number }[]; delivery_paisa: number; total_paisa: number } }, key: string, phone: string) {
    return must<Placed>(null, "select public.place_cod_order($1, $2, $3) as r", [GATEWAY, key, JSON.stringify({
      lines: draft.quote.priced_lines, delivery_paisa: draft.quote.delivery_paisa, total_paisa: draft.quote.total_paisa,
      customer: { ...customer, phone },
    })]);
  }

  it("quote from live data â†’ customer accepts (button) â†’ one order, source whatsapp, normal confirmation", async () => {
    const { d, phone } = await quotedDraft();
    expect(d.status).toBe("quoted");
    expect(d.quote).toMatchObject({ exact: true, total_paisa: 730000 });
    expect(await admin("select public.admin_whatsapp_send_quote($1, $2) as r", [d.id, d.version])).toEqual({ result: "queued" });
    expect(await admin("select public.admin_whatsapp_send_quote($1, $2) as r", [d.id, d.version])).toEqual({ result: "already" });

    const t = randomBytes(24).toString("base64url");
    expect((await worker<{ result: string }>("select public.whatsapp_issue_token($1, $2, 'accept_quote', null, $3, $4, 60) as r", [sha(t), d.id, phone])).result).toBe("issued");
    const key = checkoutKey();
    const accepted = await worker<{ result: string; draft: Parameters<typeof placeDraft>[0] }>(
      "select public.whatsapp_accept_quote($1, $2, $3, $4) as r", [sha(t), phone, sha(key)]);
    expect(accepted.result).toBe("accepted");
    // A repeated press: the same acceptance.
    expect((await worker<{ result: string }>("select public.whatsapp_accept_quote($1, $2, $3, $4) as r", [sha(t), phone, sha(key)])).result).toBe("accepted");

    const placed = await placeDraft(accepted.draft, key, phone);
    expect(placed.result).toBe("placed");
    const order = (await db.query("select id, source, status from public.orders where order_number = $1", [placed.order!.order_number])).rows[0];
    expect(order).toMatchObject({ source: "whatsapp", status: "awaiting_confirmation" });
    const draft = (await db.query("select status, order_id from public.whatsapp_order_drafts where id = $1", [d.id])).rows[0];
    expect(draft).toEqual({ status: "placed", order_id: order.id });
    expect((await jobs(order.id)).map((j) => j.kind)).toEqual(["owner_new_order"]);
    // Placing again with the same key: the same order.
    expect((await placeDraft(accepted.draft, key, phone)).result).toBe("existing");
    expect((await worker<{ result: string }>("select public.whatsapp_accept_quote($1, $2, $3, $4) as r", [sha(t), phone, sha(key)])).result).toBe("placed");
  });

  it("a price change after acceptance is refused like web checkout; staff must quote again", async () => {
    const { d, p, phone } = await quotedDraft();
    const key = checkoutKey();
    const accepted = await admin<{ result: string; draft: Parameters<typeof placeDraft>[0] }>(
      "select public.admin_whatsapp_accept_draft($1, $2, $3) as r", [d.id, d.version, sha(key)]);
    expect(accepted.result).toBe("accepted");
    await db.query("update public.products set price_paisa = 800000 where item_code = $1", [p.code]);
    expect((await placeDraft(accepted.draft, key, phone)).result).toBe("quote_changed");
    await worker("select public.whatsapp_draft_needs_requote($1, $2, 'quote_changed') as r", [d.id]);
    const after = (await db.query("select status, request_key_hash from public.whatsapp_order_drafts where id = $1", [d.id])).rows[0];
    expect(after).toEqual({ status: "draft", request_key_hash: null });
  });

  it("an old quote's button can't accept a newer quote", async () => {
    const { d, phone } = await quotedDraft();
    const t = randomBytes(24).toString("base64url");
    await worker("select public.whatsapp_issue_token($1, $2, 'accept_quote', null, $3, $4, 60) as r", [sha(t), d.id, phone]);
    const again = await admin<Draft>("select public.admin_whatsapp_quote_draft($1, $2) as r", [d.id, d.version]);
    expect(again.quote_version).toBe(d.quote_version + 1);
    expect((await worker<{ result: string }>("select public.whatsapp_accept_quote($1, $2, $3, $4) as r", [sha(t), phone, sha(checkoutKey())])).result).toBe("stale");
  });

  it("sold out items can't be quoted as exact", async () => {
    const p = await product(500000, 0);
    const phone = randomPhone();
    let d = await admin<Draft>("select public.admin_whatsapp_save_draft(null, null, $1, $2, $3) as r",
      [phone, JSON.stringify([{ sku: p.sku, quantity: 1 }]), JSON.stringify(customer)]);
    d = await admin<Draft>("select public.admin_whatsapp_quote_draft($1, $2) as r", [d.id, d.version]);
    expect(d.status).toBe("draft");
    expect(d.quote?.exact).toBe(false);
  });

  it("bad drafts are refused", async () => {
    for (const lines of [[{ sku: "X", quantity: 0 }], [{ sku: "X", quantity: "1; drop" }], [{ sku: "A", quantity: 1 }, { sku: "A", quantity: 2 }], {}]) {
      const r = await once(ADMIN2, "select public.admin_whatsapp_save_draft(null, null, $1, $2, '{}') as r", [randomPhone(), JSON.stringify(lines)]);
      expect(r.error?.hint, JSON.stringify(lines)).toBe("invalid_order");
    }
  });
});

describe("11. webhook events", () => {
  it("payloads are saved, claimed once, and finished", async () => {
    const id = await worker<number>("select public.whatsapp_ingest($1, $2) as r", [JSON.stringify({ object: "whatsapp_business_account", entry: [] })]);
    const claimed = await worker<{ id: number }[]>("select public.whatsapp_claim_events($1, 50) as r");
    expect(claimed.map((e) => e.id)).toContain(Number(id));
    expect((await worker<{ id: number }[]>("select public.whatsapp_claim_events($1, 50) as r")).map((e) => e.id)).not.toContain(Number(id));
    await worker("select public.whatsapp_finish_event($1, $2, null) as r", [id]);
    const row = (await db.query("select processed_at is not null as done from private.whatsapp_webhook_events where id = $1", [id])).rows[0];
    expect(row.done).toBe(true);
  });

  it("retention clears old message text but keeps the record", async () => {
    const phone = randomPhone();
    await worker("select public.whatsapp_record_inbound($1, $2, $3, 'text', 'old text', null, now()) as r", [phone, `wamid.${randomUUID()}`]);
    await db.query("update public.whatsapp_messages set created_at = now() - interval '100 days' where phone = $1", [phone]);
    await worker("select public.whatsapp_purge($1, 90) as r");
    const row = (await db.query("select body, redacted_at is not null as redacted from public.whatsapp_messages where phone = $1", [phone])).rows[0];
    expect(row).toEqual({ body: null, redacted: true });
  });

  it("the worker's status (for deployment checks): last run and counts only, with the secret", async () => {
    await worker("select public.whatsapp_heartbeat($1, null) as r");
    const status = await worker<Record<string, unknown>>("select public.whatsapp_worker_status($1) as r");
    expect(Object.keys(status).sort()).toEqual(["consecutive_failures", "last_finished_at", "last_succeeded_at", "now", "pending_events", "queued_jobs"]);
    expect(status.consecutive_failures).toBe(0);
    expect(Date.parse(status.now as string) - Date.parse(status.last_finished_at as string)).toBeLessThan(60_000);
    const refused = await once(null, "select public.whatsapp_worker_status($1) as r", ["not-the-secret-0000000000000000000000"]);
    expect(refused.error?.code).toBe("42501");
  });
});

describe("12. customers with hidden numbers (business-scoped user IDs)", () => {
  type Inbound = { duplicate: boolean; chat: string; contact: { window_open: boolean; number_hidden: boolean; takeover: boolean } };
  type Draft = { id: string; phone: string; status: string; version: number; quote_version: number; customer: Record<string, unknown> };
  // Synthetic IDs shaped like Meta's: a country code, a dot, letters and digits.
  const hiddenId = () => `PK.${randomUUID().replace(/-/g, "")}`;
  const inbound = (phone: string | null, userId: string | null, body = "Salam", username: string | null = null) =>
    worker<Inbound>("select public.whatsapp_record_inbound($1, $2, $3, 'text', $4, 'Test Name', now(), $5, $6) as r",
      [phone, `wamid.${randomUUID()}`, body, userId, username]);
  const contactRow = async (phone: string) =>
    (await db.query(`select phone, user_id, username, profile_name, needs_reply, unread, takeover_by,
        opted_out_at is not null and (opted_in_at is null or opted_in_at < opted_out_at) as opted_out
      from public.whatsapp_contacts where phone = $1`, [phone])).rows[0];
  const messageCount = async (phone: string) =>
    (await db.query<{ n: number }>("select count(*)::int as n from public.whatsapp_messages where phone = $1", [phone])).rows[0].n;
  const customer = { name: "Sana Test", city: "Karachi", address: "Flat 4, Block 5, Test Society" };

  it("ID only: one conversation under the ID, with the username; the window and replies work", async () => {
    const id = hiddenId();
    const first = await inbound(null, id, "Salam", "hidden.test");
    expect(first).toMatchObject({ duplicate: false, chat: id, contact: { window_open: true, number_hidden: true } });
    expect(await contactRow(id)).toMatchObject({ phone: id, user_id: id, username: "hidden.test", profile_name: "Test Name", needs_reply: true, unread: 1 });
    await inbound(null, id, "Again");
    expect(await messageCount(id)).toBe(2);
    const queued = await worker<{ result: string }>("select public.whatsapp_enqueue_reply($1, $2, $3, $4, null) as r",
      [id, `test:${randomUUID()}`, JSON.stringify({ type: "text", text: "Hi" })]);
    expect(queued.result).toBe("queued");
    expect((await db.query("select phone from public.whatsapp_outbox where kind = 'reply' and phone = $1", [id])).rows).toHaveLength(1);
  });

  it("phone only: exactly as before; both: the phone conversation, with the ID saved", async () => {
    const phone = randomPhone();
    const plain = await inbound(phone, null);
    expect(plain).toMatchObject({ chat: phone, contact: { number_hidden: false } });
    expect(await contactRow(phone)).toMatchObject({ user_id: null, username: null, unread: 1 });

    const both = randomPhone();
    const id = hiddenId();
    expect((await inbound(both, id, "Hi", "both.test")).chat).toBe(both);
    expect(await contactRow(both)).toMatchObject({ user_id: id, username: "both.test" });
    expect(await contactRow(id)).toBeUndefined();
    // Later, the number hidden again: the same conversation.
    expect((await inbound(null, id)).chat).toBe(both);
    expect(await messageCount(both)).toBe(2);
  });

  it("linked later: one conversation, with its history, STOP, takeover, queued replies and draft", async () => {
    const id = hiddenId();
    const phone = randomPhone();
    await inbound(null, id, "Is this available?", "sana");
    await worker("select public.whatsapp_set_opt_out($1, $2, true) as r", [id]);
    await admin("select public.admin_whatsapp_takeover($1, true) as r", [id]);
    await inbound(null, id, "Still there?");
    const p = await product(700000);
    let d = await admin<Draft>("select public.admin_whatsapp_save_draft(null, null, $1, $2, $3, $4) as r",
      ["+923211234567", JSON.stringify([{ sku: p.sku, quantity: 1 }]), JSON.stringify(customer), id]);
    d = await admin<Draft>("select public.admin_whatsapp_quote_draft($1, $2) as r", [d.id, d.version]);
    expect(d).toMatchObject({ phone: id, status: "quoted", customer: { phone: "+923211234567" } });
    const t = randomBytes(24).toString("base64url");
    expect((await worker<{ result: string }>("select public.whatsapp_issue_token($1, $2, 'accept_quote', null, $3, $4, 60) as r", [sha(t), d.id, id])).result).toBe("issued");
    const replyKey = `test:${randomUUID()}`;
    await worker("select public.whatsapp_enqueue_reply($1, $2, $3, $4, null) as r", [id, replyKey, JSON.stringify({ type: "text", text: "Hi" })]);

    // The person now writes with their number visible.
    const linked = await inbound(phone, id, "My number is visible now");
    expect(linked.chat).toBe(phone);
    expect(linked.contact.takeover).toBe(true);
    expect(await contactRow(id)).toBeUndefined();
    expect(await contactRow(phone)).toMatchObject({ user_id: id, username: "sana", takeover_by: ADMIN, opted_out: true, needs_reply: true, unread: 3 });
    expect(await messageCount(phone)).toBe(3);
    expect(await messageCount(id)).toBe(0);
    expect((await db.query("select kind from public.whatsapp_consent_events where phone = $1", [phone])).rows).toEqual([{ kind: "opt_out" }]);
    expect((await db.query("select phone from public.whatsapp_outbox where dedupe_key = $1", [`reply:${replyKey}`])).rows[0].phone).toBe(phone);
    const moved = (await db.query("select phone, customer ->> 'phone' as delivery from public.whatsapp_order_drafts where id = $1", [d.id])).rows[0];
    expect(moved).toEqual({ phone, delivery: "+923211234567" });
    // The quote's button still works from the (now visible) number.
    const accepted = await worker<{ result: string; draft: { customer: { phone: string } } }>(
      "select public.whatsapp_accept_quote($1, $2, $3, $4) as r", [sha(t), phone, sha(checkoutKey())]);
    expect(accepted.result).toBe("accepted");
    expect(accepted.draft.customer.phone).toBe("+923211234567");
  });

  it("STOP and START, staff replies, takeover and mark handled work in a hidden-number chat", async () => {
    const id = hiddenId();
    await inbound(null, id);
    await worker("select public.whatsapp_set_opt_out($1, $2, true) as r", [id]);
    expect(await contactRow(id)).toMatchObject({ opted_out: true });
    await worker("select public.whatsapp_set_opt_out($1, $2, false) as r", [id]);
    expect(await contactRow(id)).toMatchObject({ opted_out: false });
    expect((await db.query("select kind, source from public.whatsapp_consent_events where phone = $1 order by id", [id])).rows)
      .toEqual([{ kind: "opt_out", source: "whatsapp" }, { kind: "restart", source: "whatsapp" }]);

    expect(await admin("select public.admin_whatsapp_reply($1, $2, 'Ji, bataiye') as r", [id, randomUUID()])).toEqual({ result: "queued" });
    expect((await db.query("select phone from public.whatsapp_outbox where kind = 'staff_reply' and phone = $1", [id])).rows).toHaveLength(1);
    expect(await contactRow(id)).toMatchObject({ takeover_by: ADMIN, needs_reply: false, unread: 0 });
    await admin("select public.admin_whatsapp_takeover($1, false) as r", [id]);
    expect((await contactRow(id)).takeover_by).toBeNull();
    await inbound(null, id);
    expect(await contactRow(id)).toMatchObject({ needs_reply: true, unread: 1 });
    await admin("select public.admin_whatsapp_mark_read($1) as r", [id]);
    expect(await contactRow(id)).toMatchObject({ needs_reply: false, unread: 0 });
  });

  it("orders are never matched to a hidden number", async () => {
    const order = await placeOrder();
    const id = hiddenId();
    await inbound(null, id, order.number);
    const lookup = await once(null, "select public.whatsapp_lookup_order($1, $2, $3) as r", [WORKER, id, order.number]);
    expect(lookup.error?.hint).toBe("invalid_phone");
    const t = randomBytes(24).toString("base64url");
    expect((await worker<{ result: string }>("select public.whatsapp_issue_token($1, $2, 'confirm_order', $3, null, $4, 60) as r",
      [sha(t), order.id, id])).result).toBe("not_allowed");
  });

  it("an assisted order from a hidden-number chat needs a Pakistani delivery number", async () => {
    const id = hiddenId();
    await inbound(null, id);
    const lines = JSON.stringify([{ sku: "WA-1-40", quantity: 1 }]);
    for (const phone of [null, "+447700900123"]) {
      const r = await once(ADMIN2, "select public.admin_whatsapp_save_draft(null, null, $1, $2, $3, $4) as r", [phone, lines, JSON.stringify(customer), id]);
      expect(r.error?.hint, String(phone)).toBe("invalid_phone");
    }
    const bad = await once(ADMIN2, "select public.admin_whatsapp_save_draft(null, null, '+923211234567', $1, $2, 'not-an-id') as r", [lines, JSON.stringify(customer)]);
    expect(bad.error?.hint).toBe("invalid_phone");
    // The table itself refuses a hidden-number draft without a delivery number.
    await expect(db.query("insert into public.whatsapp_order_drafts (phone, customer) values ($1, '{}')", [id])).rejects.toThrow(/whatsapp_order_drafts_phone/);
    // From a phone chat, as before (no p_chat): the number is the delivery number.
    const d = await admin<Draft>("select public.admin_whatsapp_save_draft(null, null, '+923211234567', $1, $2) as r", [lines, JSON.stringify(customer)]);
    expect(d.phone).toBe("+923211234567");
    expect(d.customer).not.toHaveProperty("phone");
  });

  it("a changed ID keeps the conversation (number hidden, or shared with the new ID)", async () => {
    const before = hiddenId();
    const after = hiddenId();
    await inbound(null, before, "Hi");
    expect(await worker("select public.whatsapp_identity_changed($1, $2, $3, null) as r", [before, after])).toEqual({ chat: after });
    expect(await contactRow(before)).toBeUndefined();
    expect(await contactRow(after)).toMatchObject({ user_id: after, unread: 1 });
    expect(await messageCount(after)).toBe(1);

    const again = hiddenId();
    const phone = randomPhone();
    expect(await worker("select public.whatsapp_identity_changed($1, $2, $3, $4) as r", [after, again, phone])).toEqual({ chat: phone });
    expect(await contactRow(after)).toBeUndefined();
    expect(await contactRow(phone)).toMatchObject({ user_id: again, unread: 1 });
    expect(await messageCount(phone)).toBe(1);
    const bad = await once(null, "select public.whatsapp_identity_changed($1, 'nope', $2, null) as r", [WORKER, again]);
    expect(bad.error?.hint).toBe("invalid_user_id");
  });

  it("messages from one person at the same moment never make two conversations", async () => {
    const id = hiddenId();
    const phone = randomPhone();
    const results = await simultaneously(db, 5, (c, i, wait) =>
      asRole(c, "anon", null, "select public.whatsapp_record_inbound($1, $2, $3, 'text', 'Hi', null, now(), $4, null) as r",
        [WORKER, i === 0 ? phone : null, `wamid.${randomUUID()}`, id], wait));
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled", "fulfilled", "fulfilled"]);
    expect(await contactRow(id)).toBeUndefined();
    expect(await contactRow(phone)).toMatchObject({ user_id: id, unread: 5 });
    expect(await messageCount(phone)).toBe(5);
  });

  it("messages dropped before this change are recovered from stored events, as needing a reply, with nothing sent", async () => {
    const id = hiddenId();
    const seen = hiddenId();
    const phone = randomPhone();
    const at = Math.floor(Date.now() / 1000) - 60;
    const payload = {
      object: "whatsapp_business_account",
      entry: [{ id: "waba", changes: [{ field: "messages", value: {
        metadata: { phone_number_id: "106540352242922" },
        contacts: [
          { profile: { name: "Dropped Test", username: "dropped.test" }, user_id: id },
          { profile: { name: "Seen Test" }, wa_id: phone.slice(1), user_id: seen },
        ],
        messages: [
          { from_user_id: id, id: `wamid.${randomUUID()}`, timestamp: String(at), type: "text", text: { body: "Is this available?" } },
          { from_user_id: id, id: `wamid.${randomUUID()}`, timestamp: String(at + 1), type: "interactive", interactive: { type: "button_reply", button_reply: { id: "h", title: "Talk to us" } } },
          // Had a number, so it was answered at the time: only its ID is remembered.
          { from: phone.slice(1), from_user_id: seen, id: `wamid.${randomUUID()}`, timestamp: String(at), type: "text", text: { body: "Hi" } },
        ],
      } }] }],
    };
    const eventId = await worker<number>("select public.whatsapp_ingest($1, $2) as r", [JSON.stringify(payload)]);
    await worker("select public.whatsapp_finish_event($1, $2, null) as r", [eventId]);
    const queuedBefore = (await db.query<{ n: number }>("select count(*)::int as n from public.whatsapp_outbox")).rows[0].n;

    const recover = async (numberId: string | null = null) =>
      (await db.query<{ n: number }>("select private.whatsapp_recover_hidden_number_messages($1) as n", [numberId])).rows[0].n;
    expect(await recover("999")).toBe(0);
    expect(await recover()).toBe(2);
    expect(await contactRow(id)).toMatchObject({ user_id: id, username: "dropped.test", profile_name: "Dropped Test", needs_reply: true, unread: 2 });
    expect((await db.query("select body, direction from public.whatsapp_messages where phone = $1 order by id", [id])).rows)
      .toEqual([{ body: "Is this available?", direction: "in" }, { body: "[Talk to us]", direction: "in" }]);
    expect(await contactRow(phone)).toMatchObject({ user_id: seen });
    expect((await db.query<{ n: number }>("select count(*)::int as n from public.whatsapp_outbox")).rows[0].n).toBe(queuedBefore);
    // Safe to run again.
    expect(await recover()).toBe(0);
    expect(await contactRow(id)).toMatchObject({ unread: 2 });
  });
});
