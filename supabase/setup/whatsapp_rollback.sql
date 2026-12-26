-- Rolls back supabase/migrations/20261221120000_whatsapp.sql (README, "WhatsApp → Rollback"),
-- with the later WhatsApp migrations: 20261222120000_website_order_receipts.sql
-- and 20261226120000_whatsapp_hidden_numbers.sql (hidden-number customers:
-- their columns go with the tables, their functions with the rest below).
--
-- FIRST turn the WhatsApp flags off and redeploy the website version from
-- before WhatsApp: the newer website calls functions this script removes.
-- Then run this once in the SQL Editor. Tested by db-tests/whatsapp-rollback.test.ts.
--
-- Removed: every WhatsApp table (messages, contacts, consent records, the
-- outbox, drafts, tokens, webhook events, settings, worker keys), function
-- and trigger. Save anything you want to keep first, e.g. the consent
-- records: select * from public.whatsapp_consent_events;
--
-- Restored: admin_confirm_order and admin_dispatch_order exactly as in
-- 20261031130000_guest_orders.sql.
--
-- Kept on purpose (harmless to the older website, and removing them would
-- delete order history): orders.source, orders.tracking_url, and the order
-- history kinds 'tracking_updated' and 'whatsapp'. The last block, commented
-- out, removes them too.

begin;
drop function if exists public.place_website_order(text,text,jsonb,boolean,text);

drop trigger if exists orders_whatsapp_before_insert on public.orders;
drop trigger if exists orders_whatsapp_after_insert on public.orders;
drop trigger if exists orders_whatsapp_before_update on public.orders;
drop trigger if exists orders_whatsapp_after_update on public.orders;

-- Every function the migration created (both schemas), whatever its arguments.
do $$
declare
  f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p
    where (p.pronamespace = 'public'::regnamespace and (p.proname like 'whatsapp\_%' or p.proname like 'admin\_whatsapp\_%'
             or p.proname = 'admin_update_tracking'))
       or (p.pronamespace = 'private'::regnamespace and (p.proname like 'whatsapp\_%' or p.proname like 'orders\_whatsapp\_%'
             or p.proname in ('require_whatsapp_gateway', 'confirm_order', 'clean_tracking_url')))
  loop
    execute format('drop function %s', f);
  end loop;
end;
$$;

drop table if exists public.whatsapp_outbox, public.whatsapp_messages, public.whatsapp_order_drafts,
  public.whatsapp_order_preferences, public.whatsapp_consent_events, public.whatsapp_contacts,
  public.whatsapp_settings, private.whatsapp_action_tokens, private.whatsapp_status_events,
  private.whatsapp_webhook_events, private.whatsapp_order_state, private.whatsapp_gateway_keys;

delete from private.job_heartbeats where job = 'whatsapp_worker';

-- The admin order functions as they were before WhatsApp.
drop function public.admin_confirm_order(uuid, integer, uuid, text);
drop function public.admin_dispatch_order(uuid, integer, uuid, text, text, text, text);

create function public.admin_confirm_order(p_order_id uuid, p_expected_version integer, p_request_id uuid, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  current_order public.orders := private.admin_order_lock(p_order_id, p_expected_version, p_request_id);
begin
  if current_order is null then
    return private.admin_result(p_order_id, 'replayed');
  end if;
  if current_order.status <> 'awaiting_confirmation' then
    raise exception 'Only an order awaiting confirmation can be confirmed.' using errcode = 'PT409', hint = 'bad_transition';
  end if;
  -- Too late: the hold has run out. Release it now (kept), and say so.
  if current_order.hold_expires_at <= now() then
    perform private.release_order(p_order_id, true, 'system', null, null, 'hold_expired', null);
    return private.admin_result(p_order_id, 'expired');
  end if;
  update public.orders set status = 'confirmed', hold_expires_at = null, confirmed_at = now() where id = p_order_id;
  insert into public.order_events (order_id, kind, from_status, to_status, actor, actor_user_id, request_id, note)
  values (p_order_id, 'confirmed', 'awaiting_confirmation', 'confirmed', 'admin', (select auth.uid()), p_request_id,
    private.clean_text(p_note, 0, 1000, 'note'));
  return private.admin_result(p_order_id, 'done');
end;
$$;

create function public.admin_dispatch_order(
  p_order_id uuid, p_expected_version integer, p_request_id uuid, p_courier text, p_tracking_number text, p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  current_order public.orders := private.admin_order_lock(p_order_id, p_expected_version, p_request_id);
  item public.order_items;
  new_courier text;
  new_tracking text;
begin
  if current_order is null then
    return private.admin_result(p_order_id, 'replayed');
  end if;
  new_courier := private.clean_text(p_courier, 1, 60, 'courier');
  new_tracking := private.clean_text(p_tracking_number, 0, 60, 'tracking number');

  if current_order.status = 'confirmed' then
    -- The parcel leaves the shop: its pairs stop being held.
    perform private.lock_inventory(array(select oi.variant_id from public.order_items oi where oi.order_id = p_order_id));
    for item in select * from public.order_items where order_id = p_order_id order by variant_id loop
      perform private.inventory_apply(item.variant_id, 0, -item.quantity, 'order_dispatch',
        'dispatch:' || item.id, p_order_id, item.id);
    end loop;
  elsif current_order.status <> 'delivery_failed' then
    raise exception 'Only a confirmed order (or a failed delivery being retried) can be dispatched.'
      using errcode = 'PT409', hint = 'bad_transition';
  end if;

  update public.orders set status = 'dispatched', courier = new_courier,
    tracking_number = new_tracking, dispatched_at = now()
  where id = p_order_id;
  insert into public.order_events (order_id, kind, from_status, to_status, actor, actor_user_id, request_id, note, details)
  values (p_order_id, case when current_order.status = 'confirmed' then 'dispatched' else 'redispatched' end,
    current_order.status, 'dispatched', 'admin', (select auth.uid()), p_request_id,
    private.clean_text(p_note, 0, 1000, 'note'), jsonb_build_object('courier', new_courier, 'tracking_number', new_tracking));
  return private.admin_result(p_order_id, 'done');
end;
$$;

revoke execute on function
  public.admin_confirm_order(uuid, integer, uuid, text),
  public.admin_dispatch_order(uuid, integer, uuid, text, text, text)
  from public, anon;
grant execute on function
  public.admin_confirm_order(uuid, integer, uuid, text),
  public.admin_dispatch_order(uuid, integer, uuid, text, text, text)
  to authenticated;

-- Optional, and only if no order history uses the WhatsApp kinds (it deletes nothing; it fails instead):
-- alter table public.orders drop constraint orders_source_valid, drop constraint orders_tracking_url_valid,
--   drop column source, drop column tracking_url;
-- alter table public.order_events drop constraint order_events_kind_valid;
-- alter table public.order_events add constraint order_events_kind_valid check (kind in (
--   'placed', 'confirmed', 'cancelled', 'expired', 'dispatched', 'redispatched', 'delivered',
--   'delivery_failed', 'returned', 'payment_collected', 'payment_settled', 'refund_recorded', 'note', 'sale'));

commit;
