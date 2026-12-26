import { expect, it } from "vitest";
import { createDatabase, MIGRATIONS, migrationSteps, read, type TestDatabase } from "./lib/db";

/*
 * supabase/setup/whatsapp_rollback.sql: after it, the database has the same
 * functions (definition and grants), tables and triggers as before the
 * WhatsApp migration. The two order columns and the two order-history kinds
 * it keeps on purpose are checked separately.
 */

const WHATSAPP = "supabase/migrations/20261221120000_whatsapp.sql";
// The newest WhatsApp migration: the rollback must undo everything up to it.
const LATEST = "supabase/migrations/20261226120000_whatsapp_hidden_numbers.sql";

async function shape(db: TestDatabase) {
  const functions = await db.query<{ f: string }>(`
    select n.nspname || '.' || p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' ||
      coalesce((select string_agg(a::text, ',' order by a::text) from unnest(p.proacl) a), '') as f
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f' order by 1`);
  const tables = await db.query<{ t: string }>(`
    select table_schema || '.' || table_name as t from information_schema.tables
    where table_schema in ('public', 'private') order by 1`);
  const triggers = await db.query<{ t: string }>(`
    select c.relname || '.' || g.tgname as t from pg_trigger g join pg_class c on c.oid = g.tgrelid
    where not g.tgisinternal order by 1`);
  return { functions: functions.rows.map((r) => r.f), tables: tables.rows.map((r) => r.t), triggers: triggers.rows.map((r) => r.t) };
}

it("puts the database back as it was before WhatsApp, keeping order history", { timeout: 240_000 }, async () => {
  expect(MIGRATIONS).toContain(WHATSAPP);
  expect(MIGRATIONS).toContain(LATEST);
  // One after the other: the Supabase stand-in creates cluster-wide roles.
  const before = await createDatabase("wa_before", migrationSteps().filter(([name]) => name < WHATSAPP), 4);
  const after = await createDatabase("wa_after", [...migrationSteps().filter(([name]) => name <= LATEST), ["rollback", read("supabase/setup/whatsapp_rollback.sql")]], 4);
  try {
    const [a, b] = await Promise.all([shape(before), shape(after)]);
    expect(b.tables).toEqual(a.tables);
    expect(b.triggers).toEqual(a.triggers);
    expect(b.functions).toEqual(a.functions);

    const kept = await after.query<{ column_name: string }>(
      "select column_name from information_schema.columns where table_schema = 'public' and table_name = 'orders' and column_name in ('source', 'tracking_url') order by 1");
    expect(kept.rows.map((r) => r.column_name)).toEqual(["source", "tracking_url"]);

    // Running it twice fails loudly instead of half-applying.
    await expect(after.exec(read("supabase/setup/whatsapp_rollback.sql"))).rejects.toThrow();
  } finally {
    await Promise.all([before.close(), after.close()]);
  }
});
