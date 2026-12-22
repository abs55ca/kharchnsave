-- WhatsApp Business (Cloud API) for orders, tracking and customer service.
--
-- What this adds (README, "WhatsApp"):
--   * A durable outbox (public.whatsapp_outbox). Every committed online order
--     gets exactly one owner alert, written by a trigger in the order's own
--     transaction: a failed or refused order writes nothing, and an order is
--     never held up by WhatsApp. A worker (app/api/whatsapp/worker) sends the
--     jobs after commit, with retries, and records what happened.
--   * Customer preferences for WhatsApp order updates, recorded per order with
--     the copy version that was shown; STOP / START; the 24-hour customer
--     service window (last inbound message per number).
--   * Inbound messages and delivery statuses from Meta's webhook, deduplicated
--     by provider id, with statuses that never go backwards.
--   * Confirming an order from a WhatsApp button: a short-lived single-use
--     token bound to the order, the sender's number and the order's version,
--     through the same confirmation as staff (private.confirm_order).
--   * Shipment details: a validated tracking URL, tracking saved before or
--     corrected after dispatch (never inventing dispatch), and staff-triggered
--     or automatic tracking messages sharing one deduplication key.
--   * WhatsApp-assisted orders: a draft built by staff from a conversation,
--     quoted from live data, explicitly accepted, then placed through the
--     normal public.place_cod_order (source 'whatsapp').
--
-- Trust boundary: the worker and the webhook call the whatsapp_* functions
-- as anon with their own secret (WHATSAPP_WORKER_SECRET), whose SHA-256 the
-- owner registers in private.whatsapp_gateway_keys, exactly like the checkout
-- gateway. The checkout pages use the checkout gateway secret for the two
-- preference functions. Admin functions refuse anyone but a verified admin.
-- Nobody writes these tables directly.
--
-- Rollback: see README, "WhatsApp → Rollback". Nothing here changes an
-- existing order, price or stock row.

-- ===========================================================================
-- Orders: where the order came from, and a safe tracking link
-- ===========================================================================

alter table public.orders
  add column source text,
  add column tracking_url text,
  add constraint orders_source_valid check (source is null or (channel = 'online' and source in ('website', 'whatsapp'))),
  add constraint orders_tracking_url_valid check (
    tracking_url is null
    or (char_length(tracking_url) between 12 and 300 and tracking_url ~ '^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(/[^[:space:]<>"]*)?$')
  );

comment on column public.orders.source is
  'Online orders only: website (checkout) or whatsapp (an assisted order placed from a WhatsApp draft). Null on older rows means website.';
comment on column public.orders.tracking_url is
  'The courier''s tracking page for this parcel: https only, built from a known courier pattern or checked against trusted hosts by the website.';

alter table public.order_events drop constraint order_events_kind_valid;
alter table public.order_events add constraint order_events_kind_valid check (kind in (
  'placed', 'confirmed', 'cancelled', 'expired', 'dispatched', 'redispatched', 'delivered',
  'delivery_failed', 'returned', 'payment_collected', 'payment_settled', 'refund_recorded', 'note', 'sale',
  'tracking_updated', 'whatsapp'
));

-- ===========================================================================
-- Tables
-- ===========================================================================

create table private.whatsapp_gateway_keys (
  key_hash bytea primary key,
  label text not null,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  constraint whatsapp_gateway_keys_hash_length check (octet_length(key_hash) = 32),
  constraint whatsapp_gateway_keys_label_length check (char_length(label) between 1 and 60)
);

comment on table private.whatsapp_gateway_keys is
  'SHA-256 hashes of WHATSAPP_WORKER_SECRET (the webhook and worker). Add the new hash, deploy, then set retired_at on the old one.';

-- Operational switches the owner changes in the admin (/admin/whatsapp).
-- The deployment's environment flags must also be on (lib/whatsapp/config.ts).
create table public.whatsapp_settings (
  id boolean primary key default true,
  -- Ask opted-in customers to confirm new orders with an approved template.
  proactive_confirmation boolean not null default false,
  -- Send tracking automatically once an order is dispatched with tracking details.
  auto_tracking boolean not null default false,
  -- Answer customers' messages automatically (order status, help menu).
  auto_replies boolean not null default true,
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  constraint whatsapp_settings_single_row check (id)
);
insert into public.whatsapp_settings default values;

-- One row per WhatsApp number we have heard from or written to.
create table public.whatsapp_contacts (
  phone text primary key,
  profile_name text,
  -- The customer service window runs 24 hours from this.
  last_inbound_at timestamptz,
  last_message_at timestamptz,
  -- STOP: no proactive messages until a later explicit opt-in (opted_in_at).
  opted_out_at timestamptz,
  opted_in_at timestamptz,
  -- A person has taken over: automatic replies pause until they hand back.
  takeover_by uuid,
  takeover_at timestamptz,
  handoff_requested_at timestamptz,
  needs_reply boolean not null default false,
  unread integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint whatsapp_contacts_phone_format check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  constraint whatsapp_contacts_profile_length check (profile_name is null or char_length(profile_name) <= 120),
  constraint whatsapp_contacts_unread check (unread >= 0)
);

create index whatsapp_contacts_recent_idx on public.whatsapp_contacts (last_message_at desc nulls last);

-- The customer's answer to "send me order updates on WhatsApp" for one order.
create table public.whatsapp_order_preferences (
  order_id uuid primary key references public.orders (id) on delete cascade,
  phone text not null,
  opted_in boolean not null,
  copy_version text not null,
  source text not null,
  recorded_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint whatsapp_order_preferences_phone check (phone ~ '^\+923[0-9]{9}$'),
  constraint whatsapp_order_preferences_copy check (copy_version ~ '^[a-z0-9.-]{1,40}$'),
  constraint whatsapp_order_preferences_source check (source in ('checkout', 'order_page'))
);

-- Every consent change, kept for the record.
create table public.whatsapp_consent_events (
  id bigint generated always as identity primary key,
  phone text not null,
  order_id uuid references public.orders (id) on delete set null,
  kind text not null,
  source text not null,
  copy_version text,
  created_at timestamptz not null default now(),
  constraint whatsapp_consent_events_kind check (kind in ('opt_in', 'decline', 'opt_out', 'restart')),
  constraint whatsapp_consent_events_source check (source in ('checkout', 'order_page', 'whatsapp', 'staff'))
);

create index whatsapp_consent_events_phone_idx on public.whatsapp_consent_events (phone, id);

-- Messages in both directions. Bodies can be cleared after the retention period.
create table public.whatsapp_messages (
  id bigint generated always as identity primary key,
  phone text not null,
  direction text not null,
  provider_message_id text,
  kind text not null,
  body text,
  order_id uuid references public.orders (id) on delete set null,
  outbox_id bigint,
  status text not null,
  status_at timestamptz,
  error_code text,
  sent_by uuid,
  created_at timestamptz not null default now(),
  redacted_at timestamptz,
  constraint whatsapp_messages_provider_id_key unique (provider_message_id),
  constraint whatsapp_messages_direction check (direction in ('in', 'out')),
  constraint whatsapp_messages_status check (status in ('received', 'sent', 'delivered', 'read', 'failed')),
  constraint whatsapp_messages_lengths check (
    char_length(kind) between 1 and 40 and (body is null or char_length(body) <= 4096)
    and (provider_message_id is null or char_length(provider_message_id) <= 200)
    and (error_code is null or char_length(error_code) <= 40)
  )
);

create index whatsapp_messages_phone_idx on public.whatsapp_messages (phone, id desc);
create index whatsapp_messages_order_idx on public.whatsapp_messages (order_id) where order_id is not null;

-- Delivery statuses as received (deduplicated by message id + status). A
-- status may arrive before the send's own answer is saved; it is applied then.
create table private.whatsapp_status_events (
  provider_message_id text not null,
  status text not null,
  occurred_at timestamptz,
  error_code text,
  received_at timestamptz not null default now(),
  primary key (provider_message_id, status)
);

-- Webhook payloads, saved (after the signature check) before Meta is answered.
create table private.whatsapp_webhook_events (
  id bigint generated always as identity primary key,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  attempts integer not null default 0,
  locked_until timestamptz,
  last_error text
);

create index whatsapp_webhook_events_pending_idx on private.whatsapp_webhook_events (id) where processed_at is null;

-- WhatsApp-assisted orders, built by staff from a conversation.
create table public.whatsapp_order_drafts (
  id uuid primary key default gen_random_uuid(),
  phone text not null,
  status text not null default 'draft',
  lines jsonb not null default '[]'::jsonb,
  customer jsonb not null default '{}'::jsonb,
  quote jsonb,
  quote_version integer not null default 0,
  quoted_at timestamptz,
  accepted_at timestamptz,
  accepted_via text,
  request_key_hash bytea,
  order_id uuid references public.orders (id) on delete set null,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  constraint whatsapp_order_drafts_status check (status in ('draft', 'quoted', 'accepted', 'placed', 'cancelled')),
  constraint whatsapp_order_drafts_phone check (phone ~ '^\+923[0-9]{9}$'),
  constraint whatsapp_order_drafts_key unique (request_key_hash),
  constraint whatsapp_order_drafts_accepted_via check (accepted_via is null or accepted_via in ('button', 'staff'))
);

create index whatsapp_order_drafts_phone_idx on public.whatsapp_order_drafts (phone, created_at desc);

-- Single-use button tokens. Only their SHA-256 is stored.
create table private.whatsapp_action_tokens (
  token_hash bytea primary key,
  action text not null,
  order_id uuid references public.orders (id) on delete cascade,
  draft_id uuid references public.whatsapp_order_drafts (id) on delete cascade,
  phone text not null,
  order_version integer,
  quote_version integer,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  result text,
  constraint whatsapp_action_tokens_hash check (octet_length(token_hash) = 32),
  constraint whatsapp_action_tokens_action check (
    (action = 'confirm_order' and order_id is not null and order_version is not null)
    or (action = 'accept_quote' and draft_id is not null and quote_version is not null)
  )
);

-- Messages to send. dedupe_key makes each logical message happen once.
create table public.whatsapp_outbox (
  id bigint generated always as identity primary key,
  kind text not null,
  dedupe_key text not null,
  order_id uuid references public.orders (id) on delete cascade,
  draft_id uuid references public.whatsapp_order_drafts (id) on delete cascade,
  recipient_role text not null,
  phone text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'queued',
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  provider_message_id text,
  last_error text,
  fallback text,
  delivery_status text,
  delivery_status_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint whatsapp_outbox_dedupe_key unique (dedupe_key),
  constraint whatsapp_outbox_kind check (kind in (
    'owner_new_order', 'customer_confirmation', 'customer_tracking', 'reply', 'staff_reply', 'quote')),
  constraint whatsapp_outbox_role check (recipient_role in ('owner', 'customer')),
  constraint whatsapp_outbox_recipient check ((recipient_role = 'owner') = (phone is null)),
  constraint whatsapp_outbox_phone check (phone is null or phone ~ '^\+[1-9][0-9]{7,14}$'),
  constraint whatsapp_outbox_status check (status in ('queued', 'sending', 'sent', 'failed', 'uncertain', 'skipped', 'cancelled')),
  constraint whatsapp_outbox_fallback check (fallback is null or fallback in ('email_sent', 'email_failed', 'none_configured')),
  constraint whatsapp_outbox_delivery check (delivery_status is null or delivery_status in ('sent', 'delivered', 'read', 'failed')),
  constraint whatsapp_outbox_lengths check (
    char_length(dedupe_key) between 1 and 200 and (last_error is null or char_length(last_error) <= 300)
  )
);

create index whatsapp_outbox_due_idx on public.whatsapp_outbox (next_attempt_at) where status = 'queued';
create index whatsapp_outbox_order_idx on public.whatsapp_outbox (order_id) where order_id is not null;
create index whatsapp_outbox_provider_idx on public.whatsapp_outbox (provider_message_id) where provider_message_id is not null;

-- When a confirmation prompt went out for an order (a proactive request and a
-- reply to the customer's own question must not both ask).
create table private.whatsapp_order_state (
  order_id uuid primary key references public.orders (id) on delete cascade,
  confirm_prompted_at timestamptz
);

-- ===========================================================================
-- Internal helpers
-- ===========================================================================

create function private.require_whatsapp_gateway(p_key text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_key is null or char_length(p_key) not between 32 and 200 or not exists (
    select 1 from private.whatsapp_gateway_keys k
    where k.key_hash = sha256(convert_to(p_key, 'UTF8')) and k.retired_at is null
  ) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
end;
$$;

create function private.whatsapp_valid_phone(p_phone text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'Invalid WhatsApp number.' using errcode = 'PT400', hint = 'invalid_phone';
  end if;
  return p_phone;
end;
$$;

create function private.whatsapp_window_open(p_phone text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select c.last_inbound_at > now() - interval '24 hours'
                   from public.whatsapp_contacts c where c.phone = p_phone), false);
$$;

-- Proactive (template) messages about an order: the customer opted in for
-- this order and hasn't said STOP since (or said START again afterwards).
create function private.whatsapp_may_send_proactive(p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select p.opted_in and (
      c.opted_out_at is null
      or c.opted_out_at < greatest(p.updated_at, coalesce(c.opted_in_at, '-infinity'::timestamptz))
    )
    from public.whatsapp_order_preferences p
    left join public.whatsapp_contacts c on c.phone = p.phone
    where p.order_id = p_order_id
  ), false);
$$;

create function private.whatsapp_touch_contact(p_phone text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.whatsapp_contacts (phone) values (p_phone) on conflict (phone) do nothing;
$$;

-- Everything the worker needs to write about an order (server-side only).
create function private.whatsapp_order_context(p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', o.id, 'order_number', o.order_number, 'version', o.version, 'status', o.status,
    'payment_status', o.payment_status, 'source', coalesce(o.source, 'website'), 'created_at', o.created_at,
    'hold_expires_at', o.hold_expires_at, 'customer_name', o.customer_name, 'customer_phone', o.customer_phone,
    'city', o.city, 'address', o.address, 'landmark', o.landmark, 'delivery_note', o.delivery_note,
    'courier', o.courier, 'tracking_number', o.tracking_number, 'tracking_url', o.tracking_url,
    'dispatched_at', o.dispatched_at, 'delivered_at', o.delivered_at, 'cancel_reason', o.cancel_reason,
    'subtotal_paisa', o.subtotal_paisa, 'discount_paisa', o.discount_paisa, 'delivery_paisa', o.delivery_paisa,
    'total_paisa', o.total_paisa,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', oi.product_name, 'brand', oi.brand, 'sku', oi.sku, 'size_eu', oi.size_eu,
        'item_status', oi.item_status, 'condition', oi.condition, 'quantity', oi.quantity,
        'unit_price_paisa', oi.unit_price_paisa, 'line_total_paisa', oi.line_total_paisa) order by oi.line_no)
      from public.order_items oi where oi.order_id = o.id), '[]'::jsonb),
    'whatsapp_updates', (select p.opted_in from public.whatsapp_order_preferences p where p.order_id = o.id),
    'proactive_allowed', private.whatsapp_may_send_proactive(o.id),
    'confirm_prompted_at', (select s.confirm_prompted_at from private.whatsapp_order_state s where s.order_id = o.id)
  )
  from public.orders o where o.id = p_order_id;
$$;

create function private.whatsapp_contact_context(p_phone text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'phone', p_phone,
    'window_open', private.whatsapp_window_open(p_phone),
    'last_inbound_at', c.last_inbound_at,
    'opted_out', c.opted_out_at is not null and (c.opted_in_at is null or c.opted_in_at < c.opted_out_at),
    'takeover', c.takeover_by is not null
  )
  from (select p_phone as phone) x
  left join public.whatsapp_contacts c on c.phone = x.phone;
$$;

-- The one confirmation, for staff and for the customer's WhatsApp button.
-- The caller has locked the order and checked it is awaiting confirmation
-- with an unexpired hold.
create function private.confirm_order(
  p_order_id uuid, p_actor text, p_actor_user_id uuid, p_request_id uuid, p_note text, p_details jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.orders set status = 'confirmed', hold_expires_at = null, confirmed_at = now() where id = p_order_id;
  insert into public.order_events (order_id, kind, from_status, to_status, actor, actor_user_id, request_id, note, details)
  values (p_order_id, 'confirmed', 'awaiting_confirmation', 'confirmed', p_actor, p_actor_user_id, p_request_id, p_note, p_details);
end;
$$;

-- Staff confirmation, unchanged in behaviour, now through private.confirm_order.
create or replace function public.admin_confirm_order(p_order_id uuid, p_expected_version integer, p_request_id uuid, p_note text default null)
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
  if current_order.hold_expires_at <= now() then
    perform private.release_order(p_order_id, true, 'system', null, null, 'hold_expired', null);
    return private.admin_result(p_order_id, 'expired');
  end if;
  perform private.confirm_order(p_order_id, 'admin', (select auth.uid()), p_request_id,
    private.clean_text(p_note, 0, 1000, 'note'), null);
  return private.admin_result(p_order_id, 'done');
end;
$$;

-- A tracking link the website has already checked; the database checks the form again.
create function private.clean_tracking_url(p_url text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := nullif(btrim(coalesce(p_url, '')), '');
begin
  if v is not null and (char_length(v) not between 12 and 300 or v !~ '^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(/[^[:space:]<>"]*)?$') then
    raise exception 'Invalid tracking link.' using errcode = 'PT400', hint = 'invalid_tracking_url';
  end if;
  return v;
end;
$$;

-- ===========================================================================
-- Order triggers: source, the owner alert, tracking, prompts
-- ===========================================================================

create function private.orders_whatsapp_before_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.channel = 'online' then
    if exists (select 1 from public.whatsapp_order_drafts d where d.request_key_hash = new.request_key_hash) then
      new.source := 'whatsapp';
    else
      new.source := coalesce(new.source, 'website');
    end if;
  else
    new.source := null;
  end if;
  return new;
end;
$$;

create trigger orders_whatsapp_before_insert before insert on public.orders
  for each row execute function private.orders_whatsapp_before_insert();

-- In the order's own transaction: one owner alert per committed online order.
create function private.orders_whatsapp_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.channel = 'online' then
    insert into public.whatsapp_outbox (kind, dedupe_key, order_id, recipient_role)
    values ('owner_new_order', 'owner_new_order:' || new.id, new.id, 'owner')
    on conflict (dedupe_key) do nothing;
    update public.whatsapp_order_drafts d
    set status = 'placed', order_id = new.id, updated_at = now(), version = d.version + 1
    where d.request_key_hash = new.request_key_hash;
  end if;
  return null;
end;
$$;

create trigger orders_whatsapp_after_insert after insert on public.orders
  for each row execute function private.orders_whatsapp_after_insert();

create function private.orders_whatsapp_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.source is distinct from old.source then
    raise exception 'An order''s source never changes.' using errcode = 'PT400', hint = 'order_locked';
  end if;
  return new;
end;
$$;

create trigger orders_whatsapp_before_update before update on public.orders
  for each row execute function private.orders_whatsapp_before_update();

create function private.whatsapp_tracking_key(p_order public.orders)
returns text
language sql
immutable
set search_path = ''
as $$
  select 'tracking:' || p_order.id || ':' || md5(coalesce(p_order.courier, '') || '|' || coalesce(p_order.tracking_number, '') || '|' || coalesce(p_order.tracking_url, ''));
$$;

create function private.orders_whatsapp_after_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.whatsapp_settings;
begin
  -- Confirmed or cancelled: a confirmation request still waiting is pointless.
  if old.status = 'awaiting_confirmation' and new.status <> 'awaiting_confirmation' then
    update public.whatsapp_outbox set status = 'cancelled', last_error = 'order no longer awaiting confirmation', updated_at = now()
    where order_id = new.id and kind = 'customer_confirmation' and status = 'queued';
  end if;

  -- Automatic tracking: dispatched AND tracking known, whichever came last.
  -- Shares its key with the staff button, so only one is ever sent.
  if new.status = 'dispatched' and new.tracking_number is not null
     and (old.status is distinct from 'dispatched'
          or (new.courier, new.tracking_number, new.tracking_url) is distinct from (old.courier, old.tracking_number, old.tracking_url)) then
    select * into s from public.whatsapp_settings;
    if s.auto_tracking and private.whatsapp_may_send_proactive(new.id) then
      insert into public.whatsapp_outbox (kind, dedupe_key, order_id, recipient_role, phone, payload)
      values ('customer_tracking', private.whatsapp_tracking_key(new), new.id, 'customer', new.customer_phone,
        jsonb_build_object('trigger', 'automatic'))
      on conflict (dedupe_key) do nothing;
    end if;
  end if;
  return null;
end;
$$;

create trigger orders_whatsapp_after_update after update on public.orders
  for each row execute function private.orders_whatsapp_after_update();

-- ===========================================================================
-- Checkout pages (anon + the checkout gateway secret)
-- ===========================================================================

-- The customer's answer for their own order (by its private key). Checkout
-- records it once the order exists; the order page can change it later.
create function public.whatsapp_set_order_preference(
  p_gateway_key text, p_request_key text, p_opted_in boolean, p_copy_version text, p_source text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  previous public.whatsapp_order_preferences;
  s public.whatsapp_settings;
begin
  perform private.require_gateway(p_gateway_key);
  if p_opted_in is null or p_source is null or p_copy_version is null
     or p_source not in ('checkout', 'order_page') or p_copy_version !~ '^[a-z0-9.-]{1,40}$' then
    raise exception 'Malformed preference.' using errcode = 'PT400', hint = 'invalid_preference';
  end if;
  select * into o from public.orders where request_key_hash = private.checkout_key_hash(p_request_key) and channel = 'online';
  if not found then
    return jsonb_build_object('result', 'not_found');
  end if;

  select * into previous from public.whatsapp_order_preferences where order_id = o.id for update;
  if found and previous.opted_in = p_opted_in then
    return jsonb_build_object('result', 'unchanged', 'opted_in', p_opted_in);
  end if;
  -- Checkout answers once (a retry of the same order changes nothing).
  if found and p_source = 'checkout' then
    return jsonb_build_object('result', 'unchanged', 'opted_in', previous.opted_in);
  end if;

  insert into public.whatsapp_order_preferences (order_id, phone, opted_in, copy_version, source)
  values (o.id, o.customer_phone, p_opted_in, p_copy_version, p_source)
  on conflict (order_id) do update set opted_in = excluded.opted_in, copy_version = excluded.copy_version,
    source = excluded.source, updated_at = now();
  insert into public.whatsapp_consent_events (phone, order_id, kind, source, copy_version)
  values (o.customer_phone, o.id, case when p_opted_in then 'opt_in' else 'decline' end, p_source, p_copy_version);

  if p_opted_in then
    perform private.whatsapp_touch_contact(o.customer_phone);
    -- A new explicit opt-in after an earlier STOP.
    update public.whatsapp_contacts set opted_in_at = now(), updated_at = now()
    where phone = o.customer_phone and opted_out_at is not null;
    select * into s from public.whatsapp_settings;
    if s.proactive_confirmation and o.status = 'awaiting_confirmation' then
      insert into public.whatsapp_outbox (kind, dedupe_key, order_id, recipient_role, phone)
      values ('customer_confirmation', 'customer_confirmation:' || o.id, o.id, 'customer', o.customer_phone)
      on conflict (dedupe_key) do nothing;
    end if;
  else
    update public.whatsapp_outbox set status = 'cancelled', last_error = 'customer turned updates off', updated_at = now()
    where order_id = o.id and status = 'queued' and kind in ('customer_confirmation', 'customer_tracking');
  end if;
  return jsonb_build_object('result', 'saved', 'opted_in', p_opted_in);
end;
$$;

create function public.whatsapp_order_preference(p_gateway_key text, p_request_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  o public.orders;
begin
  perform private.require_gateway(p_gateway_key);
  select * into o from public.orders where request_key_hash = private.checkout_key_hash(p_request_key) and channel = 'online';
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'opted_in', (select p.opted_in from public.whatsapp_order_preferences p where p.order_id = o.id),
    'phone_last_digits', right(o.customer_phone, 3));
end;
$$;

-- ===========================================================================
-- Webhook and worker (anon + the WhatsApp worker secret)
-- ===========================================================================

create function public.whatsapp_ingest(p_secret text, p_payload jsonb)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id bigint;
begin
  perform private.require_whatsapp_gateway(p_secret);
  if jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text) > 524288 then
    raise exception 'Malformed payload.' using errcode = 'PT400';
  end if;
  insert into private.whatsapp_webhook_events (payload) values (p_payload) returning id into new_id;
  return new_id;
end;
$$;

-- Webhook payloads to process. A claimed event is invisible to other workers
-- for two minutes; one that keeps failing stops after 10 attempts.
create function public.whatsapp_claim_events(p_secret text, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
begin
  perform private.require_whatsapp_gateway(p_secret);
  with picked as (
    select e.id from private.whatsapp_webhook_events e
    where e.processed_at is null and e.attempts < 10 and (e.locked_until is null or e.locked_until < now())
    order by e.id
    limit greatest(1, least(coalesce(p_limit, 20), 100))
    for update skip locked
  ), claimed as (
    update private.whatsapp_webhook_events e
    set locked_until = now() + interval '2 minutes', attempts = e.attempts + 1
    from picked where e.id = picked.id
    returning e.id, e.payload
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'payload', payload) order by id), '[]'::jsonb) into result from claimed;
  return result;
end;
$$;

create function public.whatsapp_finish_event(p_secret text, p_id bigint, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_whatsapp_gateway(p_secret);
  if p_error is null then
    update private.whatsapp_webhook_events set processed_at = now(), locked_until = null, last_error = null where id = p_id;
  else
    update private.whatsapp_webhook_events set locked_until = now() + interval '30 seconds', last_error = left(p_error, 300) where id = p_id;
  end if;
end;
$$;

-- A customer's message. Duplicates (Meta retries) are recognised by id.
create function public.whatsapp_record_inbound(
  p_secret text, p_phone text, p_provider_id text, p_kind text, p_body text, p_profile_name text, p_sent_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted_id bigint;
  v_at timestamptz := least(coalesce(p_sent_at, now()), now());
  s public.whatsapp_settings;
begin
  perform private.require_whatsapp_gateway(p_secret);
  perform private.whatsapp_valid_phone(p_phone);
  if p_provider_id is null or char_length(p_provider_id) not between 1 and 200 then
    raise exception 'Malformed message id.' using errcode = 'PT400';
  end if;
  perform private.whatsapp_touch_contact(p_phone);
  insert into public.whatsapp_messages (phone, direction, provider_message_id, kind, body, status, status_at, created_at)
  values (p_phone, 'in', p_provider_id, left(coalesce(p_kind, 'text'), 40), left(p_body, 4096), 'received', v_at, now())
  on conflict (provider_message_id) do nothing
  returning id into inserted_id;
  if inserted_id is null then
    return jsonb_build_object('duplicate', true);
  end if;
  update public.whatsapp_contacts c
  set last_inbound_at = greatest(coalesce(c.last_inbound_at, v_at), v_at), last_message_at = now(),
      profile_name = coalesce(left(nullif(btrim(p_profile_name), ''), 120), c.profile_name),
      needs_reply = true, unread = c.unread + 1, updated_at = now()
  where c.phone = p_phone;
  select * into s from public.whatsapp_settings;
  return jsonb_build_object('duplicate', false, 'message_id', inserted_id,
    'contact', private.whatsapp_contact_context(p_phone), 'auto_replies', s.auto_replies);
end;
$$;

-- STOP (p_out) or START. STOP cancels queued proactive messages at once.
create function public.whatsapp_set_opt_out(p_secret text, p_phone text, p_out boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cancelled integer;
begin
  perform private.require_whatsapp_gateway(p_secret);
  perform private.whatsapp_valid_phone(p_phone);
  perform private.whatsapp_touch_contact(p_phone);
  if p_out then
    update public.whatsapp_contacts set opted_out_at = now(), updated_at = now() where phone = p_phone;
    update public.whatsapp_outbox set status = 'cancelled', last_error = 'customer said STOP', updated_at = now()
    where phone = p_phone and status = 'queued' and kind in ('customer_confirmation', 'customer_tracking');
    get diagnostics cancelled = row_count;
  else
    update public.whatsapp_contacts set opted_in_at = now(), updated_at = now() where phone = p_phone;
    cancelled := 0;
  end if;
  insert into public.whatsapp_consent_events (phone, kind, source)
  values (p_phone, case when p_out then 'opt_out' else 'restart' end, 'whatsapp');
  return jsonb_build_object('cancelled', cancelled);
end;
$$;

-- An order the sender may ask about: the reference AND the sender's number
-- must match the order's contact number. Anything else is "not verified",
-- the same answer for a wrong number, a wrong reference or no such order.
create function public.whatsapp_lookup_order(p_secret text, p_phone text, p_order_number text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  o public.orders;
  number_text text := upper(regexp_replace(coalesce(p_order_number, ''), '[^A-Za-z0-9]', '', 'g'));
begin
  perform private.require_whatsapp_gateway(p_secret);
  perform private.whatsapp_valid_phone(p_phone);
  if not private.rate_limit_hit('wa_lookup:' || p_phone, interval '10 minutes', 10) then
    return jsonb_build_object('result', 'rate_limited');
  end if;
  if number_text !~ '^KO[0-9]{4,12}$' then
    return jsonb_build_object('result', 'not_verified');
  end if;
  select * into o from public.orders
  where order_number = 'KO-' || substr(number_text, 3) and channel = 'online' and customer_phone = p_phone;
  if not found then
    return jsonb_build_object('result', 'not_verified');
  end if;
  return jsonb_build_object('result', 'found', 'order', private.whatsapp_order_context(o.id));
end;
$$;

-- A button token (its SHA-256), bound to the order's current version or the
-- draft's current quote, and to the number it is sent to.
create function public.whatsapp_issue_token(
  p_secret text, p_token_hash bytea, p_action text, p_order_id uuid, p_draft_id uuid, p_phone text, p_ttl_minutes integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_version integer;
begin
  perform private.require_whatsapp_gateway(p_secret);
  perform private.whatsapp_valid_phone(p_phone);
  if p_ttl_minutes is null or p_ttl_minutes not between 5 and 2880 then
    raise exception 'Bad lifetime.' using errcode = 'PT400';
  end if;
  if p_action = 'confirm_order' then
    select o.version into v_version from public.orders o
    where o.id = p_order_id and o.customer_phone = p_phone and o.status = 'awaiting_confirmation';
    if not found then
      return jsonb_build_object('result', 'not_allowed');
    end if;
    insert into private.whatsapp_action_tokens (token_hash, action, order_id, phone, order_version, expires_at)
    values (p_token_hash, 'confirm_order', p_order_id, p_phone, v_version, now() + make_interval(mins => p_ttl_minutes));
  elsif p_action = 'accept_quote' then
    select d.quote_version into v_version from public.whatsapp_order_drafts d
    where d.id = p_draft_id and d.phone = p_phone and d.status = 'quoted';
    if not found then
      return jsonb_build_object('result', 'not_allowed');
    end if;
    insert into private.whatsapp_action_tokens (token_hash, action, draft_id, phone, quote_version, expires_at)
    values (p_token_hash, 'accept_quote', p_draft_id, p_phone, v_version, now() + make_interval(mins => p_ttl_minutes));
  else
    raise exception 'Unknown action.' using errcode = 'PT400';
  end if;
  return jsonb_build_object('result', 'issued', 'version', v_version);
end;
$$;

-- The customer tapped "Confirm order". Everything is checked again here.
create function public.whatsapp_confirm_order(p_secret text, p_token_hash bytea, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  t private.whatsapp_action_tokens;
  o public.orders;
  outcome text;
begin
  perform private.require_whatsapp_gateway(p_secret);
  select * into t from private.whatsapp_action_tokens where token_hash = p_token_hash and action = 'confirm_order';
  if not found or t.phone is distinct from p_phone then
    return jsonb_build_object('result', 'invalid');
  end if;
  -- Locking order: the order first, then the token.
  select * into o from public.orders where id = t.order_id for update;
  select * into t from private.whatsapp_action_tokens where token_hash = p_token_hash for update;

  if o.status = 'confirmed' or o.status in ('dispatched', 'delivered') then
    outcome := 'already';
  elsif t.used_at is not null then
    outcome := coalesce(t.result, 'stale');
  elsif o.status <> 'awaiting_confirmation' then
    outcome := 'not_allowed';
  elsif t.expires_at <= now() or o.version <> t.order_version then
    outcome := 'stale';
  elsif o.hold_expires_at <= now() then
    perform private.release_order(o.id, true, 'system', null, null, 'hold_expired', null);
    outcome := 'expired';
  else
    perform private.confirm_order(o.id, 'customer', null, null, null, jsonb_build_object('via', 'whatsapp'));
    outcome := 'confirmed';
  end if;

  if t.used_at is null then
    update private.whatsapp_action_tokens set used_at = now(), result = outcome where token_hash = p_token_hash;
  end if;
  return jsonb_build_object('result', outcome, 'order', private.whatsapp_order_context(o.id));
end;
$$;

-- Due outbox jobs, claimed so that no other worker sends them. A job left
-- "sending" by a worker that stopped might have been sent: it becomes
-- "uncertain" for staff to resolve, never sent again by itself.
create function public.whatsapp_claim_outbox(p_secret text, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
  s public.whatsapp_settings;
begin
  perform private.require_whatsapp_gateway(p_secret);
  update public.whatsapp_outbox
  set status = 'uncertain', last_error = 'The worker stopped while sending; check WhatsApp before resending.', updated_at = now()
  where status = 'sending' and locked_until < now();

  select * into s from public.whatsapp_settings;
  with picked as (
    select j.id from public.whatsapp_outbox j
    where j.status = 'queued' and j.next_attempt_at <= now()
    order by j.next_attempt_at, j.id
    limit greatest(1, least(coalesce(p_limit, 10), 50))
    for update skip locked
  ), claimed as (
    update public.whatsapp_outbox j
    set status = 'sending', attempts = j.attempts + 1, locked_until = now() + interval '2 minutes', updated_at = now()
    from picked where j.id = picked.id
    returning j.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id, 'kind', c.kind, 'order_id', c.order_id, 'draft_id', c.draft_id, 'recipient_role', c.recipient_role,
    'phone', c.phone, 'payload', c.payload, 'attempts', c.attempts, 'created_at', c.created_at,
    'order', case when c.order_id is null then null else private.whatsapp_order_context(c.order_id) end,
    'contact', case when c.phone is null then null else private.whatsapp_contact_context(c.phone) end,
    'draft', (select jsonb_build_object('id', d.id, 'status', d.status, 'lines', d.lines, 'customer', d.customer,
                'quote', d.quote, 'quote_version', d.quote_version) from public.whatsapp_order_drafts d where d.id = c.draft_id),
    'settings', jsonb_build_object('proactive_confirmation', s.proactive_confirmation, 'auto_tracking', s.auto_tracking)
  ) order by c.id), '[]'::jsonb) into result from claimed c;
  return result;
end;
$$;

-- What happened to a claimed job. Only a job still "sending" is changed.
create function public.whatsapp_finish_outbox(
  p_secret text, p_id bigint, p_outcome text, p_provider_id text, p_error text, p_retry_seconds integer,
  p_body text, p_message_kind text, p_fallback text, p_confirm_prompt boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.whatsapp_outbox;
  msg_id bigint;
  best text;
begin
  perform private.require_whatsapp_gateway(p_secret);
  select * into j from public.whatsapp_outbox where id = p_id for update;
  if not found or j.status <> 'sending' then
    return jsonb_build_object('result', 'not_claimed');
  end if;
  if p_outcome is null or p_outcome not in ('sent', 'retry', 'failed', 'uncertain', 'skipped') then
    raise exception 'Unknown outcome.' using errcode = 'PT400';
  end if;

  if p_outcome = 'sent' then
    update public.whatsapp_outbox
    set status = 'sent', provider_message_id = left(p_provider_id, 200), sent_at = now(), locked_until = null,
        last_error = null, fallback = coalesce(p_fallback, fallback), delivery_status = 'sent', delivery_status_at = now(),
        updated_at = now()
    where id = p_id;
    if j.phone is not null then
      insert into public.whatsapp_messages (phone, direction, provider_message_id, kind, body, order_id, outbox_id, status, status_at, sent_by)
      values (j.phone, 'out', left(p_provider_id, 200), left(coalesce(p_message_kind, j.kind), 40), left(p_body, 4096),
        j.order_id, j.id, 'sent', now(), j.created_by)
      on conflict (provider_message_id) do nothing
      returning id into msg_id;
      update public.whatsapp_contacts set last_message_at = now(), updated_at = now() where phone = j.phone;
    end if;
    if coalesce(p_confirm_prompt, false) and j.order_id is not null then
      insert into private.whatsapp_order_state (order_id, confirm_prompted_at) values (j.order_id, now())
      on conflict (order_id) do update set confirm_prompted_at = now();
    end if;
    -- Statuses that arrived before this answer was saved.
    select e.status into best from private.whatsapp_status_events e
    where e.provider_message_id = p_provider_id
    order by case e.status when 'read' then 3 when 'delivered' then 2 when 'failed' then 1 else 0 end desc limit 1;
    if best is not null and best <> 'sent' then
      update public.whatsapp_outbox set delivery_status = best, delivery_status_at = now() where id = p_id;
      update public.whatsapp_messages set status = best, status_at = now() where provider_message_id = p_provider_id;
    end if;
  elsif p_outcome = 'retry' and j.attempts < 8 then
    update public.whatsapp_outbox
    set status = 'queued', locked_until = null, last_error = left(p_error, 300),
        next_attempt_at = now() + make_interval(secs => greatest(5, least(coalesce(p_retry_seconds, 60), 3600))),
        updated_at = now()
    where id = p_id;
  else
    update public.whatsapp_outbox
    set status = case p_outcome when 'retry' then 'failed' else p_outcome end, locked_until = null,
        last_error = left(coalesce(p_error, case p_outcome when 'retry' then 'gave up after repeated temporary errors' end), 300),
        fallback = coalesce(p_fallback, fallback), updated_at = now()
    where id = p_id;
  end if;
  return jsonb_build_object('result', 'saved');
end;
$$;

-- A delivery status from Meta. Never moves a message backwards
-- (sent < delivered < read; failed only replaces sent).
create function public.whatsapp_record_status(p_secret text, p_provider_id text, p_status text, p_at timestamptz, p_error_code text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted boolean;
  rank_new integer := case p_status when 'sent' then 1 when 'failed' then 2 when 'delivered' then 3 when 'read' then 4 end;
begin
  perform private.require_whatsapp_gateway(p_secret);
  if rank_new is null or p_provider_id is null or char_length(p_provider_id) > 200 then
    return jsonb_build_object('result', 'ignored');
  end if;
  insert into private.whatsapp_status_events (provider_message_id, status, occurred_at, error_code)
  values (p_provider_id, p_status, least(coalesce(p_at, now()), now()), left(p_error_code, 40))
  on conflict do nothing
  returning true into inserted;
  if inserted is null then
    return jsonb_build_object('result', 'duplicate');
  end if;
  update public.whatsapp_messages m set status = p_status, status_at = now(), error_code = coalesce(left(p_error_code, 40), m.error_code)
  where m.provider_message_id = p_provider_id
    and rank_new > case m.status when 'sent' then 1 when 'failed' then 2 when 'delivered' then 3 when 'read' then 4 else 0 end
    and not (p_status = 'failed' and m.status in ('delivered', 'read'));
  update public.whatsapp_outbox j set delivery_status = p_status, delivery_status_at = now(),
    last_error = case when p_status = 'failed' then left('Not delivered (WhatsApp error ' || coalesce(p_error_code, '?') || ')', 300) else j.last_error end,
    updated_at = now()
  where j.provider_message_id = p_provider_id
    and rank_new > case j.delivery_status when 'sent' then 1 when 'failed' then 2 when 'delivered' then 3 when 'read' then 4 else 0 end
    and not (p_status = 'failed' and j.delivery_status in ('delivered', 'read'));
  return jsonb_build_object('result', 'saved');
end;
$$;

-- An automatic reply to a message, sent once even if the webhook repeats.
create function public.whatsapp_enqueue_reply(p_secret text, p_phone text, p_dedupe text, p_payload jsonb, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id bigint;
begin
  perform private.require_whatsapp_gateway(p_secret);
  perform private.whatsapp_valid_phone(p_phone);
  if p_dedupe is null or char_length(p_dedupe) not between 1 and 180 then
    raise exception 'Malformed key.' using errcode = 'PT400';
  end if;
  insert into public.whatsapp_outbox (kind, dedupe_key, order_id, recipient_role, phone, payload)
  values ('reply', 'reply:' || p_dedupe, p_order_id, 'customer', p_phone, coalesce(p_payload, '{}'::jsonb))
  on conflict (dedupe_key) do nothing
  returning id into new_id;
  return jsonb_build_object('result', case when new_id is null then 'duplicate' else 'queued' end, 'id', new_id);
end;
$$;

-- The customer asked for a person (or to change an order).
create function public.whatsapp_request_human(p_secret text, p_phone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_whatsapp_gateway(p_secret);
  perform private.whatsapp_valid_phone(p_phone);
  update public.whatsapp_contacts set handoff_requested_at = now(), needs_reply = true, updated_at = now() where phone = p_phone;
end;
$$;

-- The customer tapped "Accept" on a quote: the draft is accepted (once) and
-- the order can be placed with the key hash given (derived by the worker).
create function public.whatsapp_accept_quote(p_secret text, p_token_hash bytea, p_phone text, p_key_hash bytea)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  t private.whatsapp_action_tokens;
begin
  perform private.require_whatsapp_gateway(p_secret);
  select * into t from private.whatsapp_action_tokens where token_hash = p_token_hash and action = 'accept_quote' for update;
  if not found or t.phone is distinct from p_phone then
    return jsonb_build_object('result', 'invalid');
  end if;
  return private.whatsapp_accept_draft(t.draft_id, t.quote_version, p_key_hash, 'button', p_token_hash, t.expires_at);
end;
$$;

create function private.whatsapp_accept_draft(
  p_draft_id uuid, p_quote_version integer, p_key_hash bytea, p_via text, p_token_hash bytea, p_expires_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.whatsapp_order_drafts;
begin
  if p_key_hash is null or octet_length(p_key_hash) <> 32 then
    raise exception 'Malformed key.' using errcode = 'PT400';
  end if;
  select * into d from public.whatsapp_order_drafts where id = p_draft_id for update;
  if not found then
    return jsonb_build_object('result', 'invalid');
  end if;
  if d.status = 'placed' then
    return jsonb_build_object('result', 'placed', 'order_number', (select o.order_number from public.orders o where o.id = d.order_id));
  end if;
  if d.status = 'accepted' and d.quote_version = p_quote_version and d.request_key_hash = p_key_hash then
    -- A retry: the same acceptance, so the same key (placing again is safe).
    return jsonb_build_object('result', 'accepted', 'draft', private.whatsapp_draft_view(d.id));
  end if;
  if d.status <> 'quoted' or d.quote_version <> p_quote_version or (p_expires_at is not null and p_expires_at <= now()) then
    return jsonb_build_object('result', 'stale');
  end if;
  update public.whatsapp_order_drafts
  set status = 'accepted', accepted_at = now(), accepted_via = p_via, request_key_hash = p_key_hash,
      updated_at = now(), version = version + 1
  where id = d.id;
  if p_token_hash is not null then
    update private.whatsapp_action_tokens set used_at = now(), result = 'accepted' where token_hash = p_token_hash;
  end if;
  return jsonb_build_object('result', 'accepted', 'draft', private.whatsapp_draft_view(d.id));
end;
$$;

create function private.whatsapp_draft_view(p_draft_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', d.id, 'phone', d.phone, 'status', d.status, 'lines', d.lines,
    'customer', d.customer, 'quote', d.quote, 'quote_version', d.quote_version, 'version', d.version)
  from public.whatsapp_order_drafts d where d.id = p_draft_id;
$$;

-- Placing the accepted draft found the quote out of date: staff must quote again.
create function public.whatsapp_draft_needs_requote(p_secret text, p_draft_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_whatsapp_gateway(p_secret);
  update public.whatsapp_order_drafts
  set status = 'draft', request_key_hash = null, updated_at = now(), version = version + 1,
      quote = coalesce(quote, '{}'::jsonb) || jsonb_build_object('stale_reason', left(coalesce(p_reason, 'changed'), 60))
  where id = p_draft_id and status = 'accepted';
end;
$$;

-- The worker's health, for the admin pages.
create function public.whatsapp_heartbeat(p_secret text, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_whatsapp_gateway(p_secret);
  insert into private.job_heartbeats as h (job, last_started_at, last_finished_at, last_succeeded_at, last_failed_at, last_error, consecutive_failures)
  values ('whatsapp_worker', now(), now(), case when p_error is null then now() end, case when p_error is not null then now() end,
    left(p_error, 300), case when p_error is null then 0 else 1 end)
  on conflict (job) do update set
    last_finished_at = now(),
    last_succeeded_at = case when p_error is null then now() else h.last_succeeded_at end,
    last_failed_at = case when p_error is not null then now() else h.last_failed_at end,
    last_error = case when p_error is not null then left(p_error, 300) else h.last_error end,
    consecutive_failures = case when p_error is null then 0 else h.consecutive_failures + 1 end;
end;
$$;

-- The worker's last run and what is waiting (counts only): lets a deployment
-- check confirm that the scheduled worker really runs.
create function public.whatsapp_worker_status(p_secret text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_whatsapp_gateway(p_secret);
  return jsonb_build_object(
    'now', now(),
    'last_finished_at', (select h.last_finished_at from private.job_heartbeats h where h.job = 'whatsapp_worker'),
    'last_succeeded_at', (select h.last_succeeded_at from private.job_heartbeats h where h.job = 'whatsapp_worker'),
    'consecutive_failures', coalesce((select h.consecutive_failures from private.job_heartbeats h where h.job = 'whatsapp_worker'), 0),
    'pending_events', (select count(*) from private.whatsapp_webhook_events e where e.processed_at is null),
    'queued_jobs', (select count(*) from public.whatsapp_outbox o where o.status = 'queued')
  );
end;
$$;

-- Retention: message text older than p_days is cleared (the record stays);
-- processed webhook payloads after 7 days; status events after 30 days.
create function public.whatsapp_purge(p_secret text, p_days integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cleared integer;
begin
  perform private.require_whatsapp_gateway(p_secret);
  if p_days is null or p_days not between 7 and 3650 then
    raise exception 'Bad retention.' using errcode = 'PT400';
  end if;
  update public.whatsapp_messages set body = null, redacted_at = now()
  where body is not null and created_at < now() - make_interval(days => p_days);
  get diagnostics cleared = row_count;
  delete from private.whatsapp_webhook_events where processed_at is not null and processed_at < now() - interval '7 days';
  delete from private.whatsapp_status_events where received_at < now() - interval '30 days';
  delete from private.whatsapp_action_tokens where expires_at < now() - interval '30 days';
  return jsonb_build_object('cleared', cleared);
end;
$$;

-- ===========================================================================
-- Admin
-- ===========================================================================

create function public.admin_whatsapp_update_settings(
  p_expected_version integer, p_proactive_confirmation boolean, p_auto_tracking boolean, p_auto_replies boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  s public.whatsapp_settings;
begin
  perform public.admin_require_catalogue_admin();
  select * into s from public.whatsapp_settings for update;
  if s.version is distinct from p_expected_version then
    raise exception 'Settings changed since you opened them.' using errcode = 'PT409', hint = 'version_conflict';
  end if;
  update public.whatsapp_settings
  set proactive_confirmation = coalesce(p_proactive_confirmation, false), auto_tracking = coalesce(p_auto_tracking, false),
      auto_replies = coalesce(p_auto_replies, true), version = version + 1, updated_at = now()
  where id;
  return jsonb_build_object('result', 'done', 'version', s.version + 1);
end;
$$;

-- Dispatch, now with an optional tracking link. Saving tracking never
-- dispatches: dispatch is this action, recorded as before.
drop function public.admin_dispatch_order(uuid, integer, uuid, text, text, text);
create function public.admin_dispatch_order(
  p_order_id uuid, p_expected_version integer, p_request_id uuid, p_courier text, p_tracking_number text,
  p_note text default null, p_tracking_url text default null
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
  new_url text;
begin
  if current_order is null then
    return private.admin_result(p_order_id, 'replayed');
  end if;
  new_courier := private.clean_text(p_courier, 1, 60, 'courier');
  new_tracking := private.clean_text(p_tracking_number, 0, 60, 'tracking number');
  new_url := private.clean_tracking_url(p_tracking_url);

  if current_order.status = 'confirmed' then
    perform private.lock_inventory(array(select oi.variant_id from public.order_items oi where oi.order_id = p_order_id));
    for item in select * from public.order_items where order_id = p_order_id order by variant_id loop
      perform private.inventory_apply(item.variant_id, 0, -item.quantity, 'order_dispatch',
        'dispatch:' || item.id, p_order_id, item.id);
    end loop;
  elsif current_order.status <> 'delivery_failed' then
    raise exception 'Only a confirmed order (or a failed delivery being retried) can be dispatched.'
      using errcode = 'PT409', hint = 'bad_transition';
  end if;

  -- Tracking saved before dispatch is kept unless new details are given.
  update public.orders set status = 'dispatched', courier = new_courier,
    tracking_number = coalesce(new_tracking, current_order.tracking_number),
    tracking_url = coalesce(new_url, case when new_tracking is null then current_order.tracking_url end),
    dispatched_at = now()
  where id = p_order_id;
  insert into public.order_events (order_id, kind, from_status, to_status, actor, actor_user_id, request_id, note, details)
  values (p_order_id, case when current_order.status = 'confirmed' then 'dispatched' else 'redispatched' end,
    current_order.status, 'dispatched', 'admin', (select auth.uid()), p_request_id,
    private.clean_text(p_note, 0, 1000, 'note'),
    jsonb_build_object('courier', new_courier, 'tracking_number', coalesce(new_tracking, current_order.tracking_number), 'tracking_url', new_url));
  return private.admin_result(p_order_id, 'done');
end;
$$;

-- Tracking details without changing the order's status: before dispatch
-- (ready for it), or a correction afterwards. Never dispatches.
create function public.admin_update_tracking(
  p_order_id uuid, p_expected_version integer, p_request_id uuid, p_courier text, p_tracking_number text, p_tracking_url text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  current_order public.orders := private.admin_order_lock(p_order_id, p_expected_version, p_request_id);
  new_courier text;
  new_tracking text;
  new_url text;
begin
  if current_order is null then
    return private.admin_result(p_order_id, 'replayed');
  end if;
  if current_order.status not in ('confirmed', 'dispatched', 'delivery_failed') then
    raise exception 'Tracking can be saved for a confirmed or dispatched order.' using errcode = 'PT409', hint = 'bad_transition';
  end if;
  new_courier := private.clean_text(p_courier, 1, 60, 'courier');
  new_tracking := private.clean_text(p_tracking_number, 1, 60, 'tracking number');
  new_url := private.clean_tracking_url(p_tracking_url);
  update public.orders set courier = new_courier, tracking_number = new_tracking, tracking_url = new_url where id = p_order_id;
  insert into public.order_events (order_id, kind, actor, actor_user_id, request_id, details)
  values (p_order_id, 'tracking_updated', 'admin', (select auth.uid()), p_request_id,
    jsonb_build_object('courier', new_courier, 'tracking_number', new_tracking, 'tracking_url', new_url,
      'previous', jsonb_build_object('courier', current_order.courier, 'tracking_number', current_order.tracking_number,
        'tracking_url', current_order.tracking_url)));
  return private.admin_result(p_order_id, 'done');
end;
$$;

-- "Send tracking on WhatsApp". The same key as the automatic send, so a
-- second click (or the automatic send) never doubles it; p_resend is a
-- deliberate, audited resend.
create function public.admin_whatsapp_send_tracking(p_order_id uuid, p_request_id uuid, p_resend boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  o public.orders;
  key text;
  new_id bigint;
  existing public.whatsapp_outbox;
begin
  perform public.admin_require_catalogue_admin();
  if p_order_id is null or p_request_id is null then
    raise exception 'Malformed request.' using errcode = 'PT400';
  end if;
  select * into o from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'Order not found.' using errcode = 'PT404';
  end if;
  if exists (select 1 from public.order_events e where e.order_id = p_order_id and e.request_id = p_request_id) then
    return jsonb_build_object('result', 'replayed');
  end if;
  if o.status not in ('dispatched', 'delivery_failed') or o.tracking_number is null then
    raise exception 'Record the dispatch with a tracking number first.' using errcode = 'PT409', hint = 'not_dispatched';
  end if;
  key := case when coalesce(p_resend, false) then private.whatsapp_tracking_key(o) || ':resend:' || p_request_id
              else private.whatsapp_tracking_key(o) end;
  insert into public.whatsapp_outbox (kind, dedupe_key, order_id, recipient_role, phone, payload, created_by)
  values ('customer_tracking', key, o.id, 'customer', o.customer_phone,
    jsonb_build_object('trigger', 'staff', 'resend', coalesce(p_resend, false)), (select auth.uid()))
  on conflict (dedupe_key) do nothing
  returning id into new_id;
  if new_id is null then
    select * into existing from public.whatsapp_outbox where dedupe_key = key;
    return jsonb_build_object('result', 'already', 'status', existing.status);
  end if;
  insert into public.order_events (order_id, kind, actor, actor_user_id, request_id, note, details)
  values (o.id, 'whatsapp', 'admin', (select auth.uid()), p_request_id,
    case when coalesce(p_resend, false) then 'Tracking re-sent on WhatsApp' else 'Tracking sent on WhatsApp' end,
    jsonb_build_object('outbox_id', new_id));
  return jsonb_build_object('result', 'queued', 'id', new_id);
end;
$$;

-- A staff reply in the customer service window. Replying takes the conversation over.
create function public.admin_whatsapp_reply(p_phone text, p_request_id uuid, p_text text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  body text := btrim(coalesce(p_text, ''));
  new_id bigint;
begin
  perform public.admin_require_catalogue_admin();
  perform private.whatsapp_valid_phone(p_phone);
  if p_request_id is null or char_length(body) not between 1 and 4000 then
    raise exception 'Write a message (up to 4000 characters).' using errcode = 'PT400', hint = 'invalid_message';
  end if;
  if not private.whatsapp_window_open(p_phone) then
    raise exception 'More than 24 hours since the customer''s last message.' using errcode = 'PT409', hint = 'window_closed';
  end if;
  insert into public.whatsapp_outbox (kind, dedupe_key, recipient_role, phone, payload, created_by)
  values ('staff_reply', 'staff:' || p_request_id, 'customer', p_phone, jsonb_build_object('text', body), (select auth.uid()))
  on conflict (dedupe_key) do nothing
  returning id into new_id;
  update public.whatsapp_contacts
  set takeover_by = coalesce(takeover_by, (select auth.uid())), takeover_at = coalesce(takeover_at, now()),
      needs_reply = false, unread = 0, updated_at = now()
  where phone = p_phone;
  return jsonb_build_object('result', case when new_id is null then 'replayed' else 'queued' end);
end;
$$;

create function public.admin_whatsapp_takeover(p_phone text, p_take boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.admin_require_catalogue_admin();
  perform private.whatsapp_valid_phone(p_phone);
  perform private.whatsapp_touch_contact(p_phone);
  update public.whatsapp_contacts
  set takeover_by = case when p_take then (select auth.uid()) end,
      takeover_at = case when p_take then now() end,
      handoff_requested_at = case when p_take then handoff_requested_at end,
      updated_at = now()
  where phone = p_phone;
end;
$$;

create function public.admin_whatsapp_mark_read(p_phone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.admin_require_catalogue_admin();
  update public.whatsapp_contacts set unread = 0, needs_reply = false, updated_at = now() where phone = p_phone;
end;
$$;

-- A failed or uncertain job: send again (staff checked it didn't arrive),
-- record it as sent (it did arrive), or drop it.
create function public.admin_whatsapp_resolve_job(p_job_id bigint, p_action text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  j public.whatsapp_outbox;
begin
  perform public.admin_require_catalogue_admin();
  select * into j from public.whatsapp_outbox where id = p_job_id for update;
  if not found then
    raise exception 'Not found.' using errcode = 'PT404';
  end if;
  if j.status not in ('failed', 'uncertain', 'skipped') then
    raise exception 'Only a failed, uncertain or skipped message can be resolved.' using errcode = 'PT409', hint = 'bad_transition';
  end if;
  if p_action = 'resend' then
    update public.whatsapp_outbox set status = 'queued', next_attempt_at = now(), attempts = 0, last_error = null, updated_at = now()
    where id = p_job_id;
  elsif p_action = 'mark_sent' then
    update public.whatsapp_outbox set status = 'sent', sent_at = coalesce(sent_at, now()), last_error = 'marked as sent by staff', updated_at = now()
    where id = p_job_id;
  elsif p_action = 'cancel' then
    update public.whatsapp_outbox set status = 'cancelled', updated_at = now() where id = p_job_id;
  else
    raise exception 'Unknown action.' using errcode = 'PT400';
  end if;
  return jsonb_build_object('result', 'done');
end;
$$;

-- Drafts for WhatsApp-assisted orders. Lines are SKUs and quantities only:
-- prices, availability and delivery always come from a fresh quote.
create function public.admin_whatsapp_save_draft(
  p_draft_id uuid, p_expected_version integer, p_phone text, p_lines jsonb, p_customer jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.whatsapp_order_drafts;
  clean_lines jsonb;
  clean_customer jsonb;
begin
  perform public.admin_require_catalogue_admin();
  if p_phone is null or p_phone !~ '^\+923[0-9]{9}$' then
    raise exception 'A Pakistani mobile number is needed for delivery.' using errcode = 'PT400', hint = 'invalid_phone';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception 'Check the items.' using errcode = 'PT400', hint = 'invalid_order';
  end if;
  if jsonb_array_length(p_lines) > 20 or exists (
    select 1 from jsonb_array_elements(p_lines) l
    where jsonb_typeof(l) is distinct from 'object' or jsonb_typeof(l -> 'sku') is distinct from 'string'
      or char_length(l ->> 'sku') not between 1 and 64 or coalesce(l ->> 'quantity', '') !~ '^[1-9][0-9]?$'
  ) or (select count(distinct l ->> 'sku') from jsonb_array_elements(p_lines) l) <> jsonb_array_length(p_lines) then
    raise exception 'Check the items.' using errcode = 'PT400', hint = 'invalid_order';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('sku', l ->> 'sku', 'quantity', (l ->> 'quantity')::integer) order by l ->> 'sku'), '[]'::jsonb)
  into clean_lines from jsonb_array_elements(p_lines) l;
  clean_customer := jsonb_build_object(
    'name', private.clean_text(p_customer ->> 'name', 0, 80, 'name'),
    'city', private.clean_text(p_customer ->> 'city', 0, 60, 'city'),
    'address', private.clean_text(p_customer ->> 'address', 0, 300, 'address'),
    'landmark', private.clean_text(p_customer ->> 'landmark', 0, 100, 'landmark'),
    'note', private.clean_text(p_customer ->> 'note', 0, 200, 'note'));

  if p_draft_id is null then
    insert into public.whatsapp_order_drafts (phone, lines, customer, created_by)
    values (p_phone, clean_lines, clean_customer, (select auth.uid()))
    returning * into d;
  else
    select * into d from public.whatsapp_order_drafts where id = p_draft_id for update;
    if not found then
      raise exception 'Draft not found.' using errcode = 'PT404';
    end if;
    if d.version is distinct from p_expected_version then
      raise exception 'This draft changed since you opened it.' using errcode = 'PT409', hint = 'version_conflict';
    end if;
    if d.status in ('accepted', 'placed', 'cancelled') then
      raise exception 'This draft can no longer be changed.' using errcode = 'PT409', hint = 'bad_transition';
    end if;
    -- Any change makes the last quote void: the customer must accept a new one.
    update public.whatsapp_order_drafts
    set phone = p_phone, lines = clean_lines, customer = clean_customer, status = 'draft', quote = null,
        updated_at = now(), version = version + 1
    where id = p_draft_id
    returning * into d;
  end if;
  return private.whatsapp_draft_view(d.id);
end;
$$;

-- A live quote for the draft (the checkout's own calculation), saved with it.
create function public.admin_whatsapp_quote_draft(p_draft_id uuid, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.whatsapp_order_drafts;
  s public.shop_settings;
  q jsonb;
  priced jsonb;
begin
  perform public.admin_require_catalogue_admin();
  select * into d from public.whatsapp_order_drafts where id = p_draft_id for update;
  if not found then
    raise exception 'Draft not found.' using errcode = 'PT404';
  end if;
  if d.version is distinct from p_expected_version then
    raise exception 'This draft changed since you opened it.' using errcode = 'PT409', hint = 'version_conflict';
  end if;
  if d.status not in ('draft', 'quoted') or jsonb_array_length(d.lines) = 0 then
    raise exception 'Add items before quoting.' using errcode = 'PT409', hint = 'bad_transition';
  end if;
  select * into s from public.shop_settings;
  -- Quote at price 0 first to read the current prices, then quote those
  -- (so "price changed" means a real change, as in checkout).
  q := private.checkout_quote(
    (select jsonb_agg(l || jsonb_build_object('unit_price_paisa', 0)) from jsonb_array_elements(d.lines) l),
    nullif(d.customer ->> 'city', ''), s, true, null);
  select jsonb_agg(jsonb_build_object('sku', l ->> 'sku', 'quantity', (l ->> 'quantity')::integer,
      'unit_price_paisa', coalesce((select (ql ->> 'unit_price_paisa')::integer from jsonb_array_elements(q -> 'lines') ql where ql ->> 'sku' = l ->> 'sku'), 0)))
  into priced from jsonb_array_elements(d.lines) l;
  q := private.checkout_quote(priced, nullif(d.customer ->> 'city', ''), s, true, null);
  update public.whatsapp_order_drafts
  set quote = q || jsonb_build_object('priced_lines', priced),
      status = case when (q ->> 'exact')::boolean and q ->> 'delivery_status' = 'ok' then 'quoted' else 'draft' end,
      quote_version = quote_version + 1, quoted_at = now(), updated_at = now(), version = version + 1
  where id = d.id;
  return private.whatsapp_draft_view(d.id);
end;
$$;

-- Send the itemised quote (with Accept / Change buttons) in the customer
-- service window.
create function public.admin_whatsapp_send_quote(p_draft_id uuid, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.whatsapp_order_drafts;
  new_id bigint;
begin
  perform public.admin_require_catalogue_admin();
  select * into d from public.whatsapp_order_drafts where id = p_draft_id for update;
  if not found then
    raise exception 'Draft not found.' using errcode = 'PT404';
  end if;
  if d.version is distinct from p_expected_version then
    raise exception 'This draft changed since you opened it.' using errcode = 'PT409', hint = 'version_conflict';
  end if;
  if d.status <> 'quoted' then
    raise exception 'Get a quote first.' using errcode = 'PT409', hint = 'bad_transition';
  end if;
  if not private.whatsapp_window_open(d.phone) then
    raise exception 'More than 24 hours since the customer''s last message.' using errcode = 'PT409', hint = 'window_closed';
  end if;
  insert into public.whatsapp_outbox (kind, dedupe_key, draft_id, recipient_role, phone, payload, created_by)
  values ('quote', 'quote:' || d.id || ':' || d.quote_version, d.id, 'customer', d.phone,
    jsonb_build_object('quote_version', d.quote_version), (select auth.uid()))
  on conflict (dedupe_key) do nothing
  returning id into new_id;
  return jsonb_build_object('result', case when new_id is null then 'already' else 'queued' end);
end;
$$;

-- The customer accepted in a message (not with the button): staff records
-- it. The website then places the order with the returned draft.
create function public.admin_whatsapp_accept_draft(p_draft_id uuid, p_expected_version integer, p_key_hash bytea)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.whatsapp_order_drafts;
begin
  perform public.admin_require_catalogue_admin();
  select * into d from public.whatsapp_order_drafts where id = p_draft_id;
  if not found then
    raise exception 'Draft not found.' using errcode = 'PT404';
  end if;
  if d.version is distinct from p_expected_version and not (d.status = 'accepted' and d.request_key_hash = p_key_hash) then
    raise exception 'This draft changed since you opened it.' using errcode = 'PT409', hint = 'version_conflict';
  end if;
  return private.whatsapp_accept_draft(p_draft_id, d.quote_version, p_key_hash, 'staff', null, null);
end;
$$;

create function public.admin_whatsapp_cancel_draft(p_draft_id uuid, p_expected_version integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.admin_require_catalogue_admin();
  update public.whatsapp_order_drafts set status = 'cancelled', updated_at = now(), version = version + 1
  where id = p_draft_id and version = p_expected_version and status in ('draft', 'quoted');
  if not found then
    raise exception 'This draft changed or can''t be cancelled.' using errcode = 'PT409', hint = 'version_conflict';
  end if;
  return jsonb_build_object('result', 'done');
end;
$$;

create function public.admin_whatsapp_health()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.admin_require_catalogue_admin();
  return jsonb_build_object(
    'worker', (select jsonb_build_object('last_succeeded_at', h.last_succeeded_at, 'last_failed_at', h.last_failed_at,
                 'last_error', h.last_error, 'consecutive_failures', h.consecutive_failures)
               from private.job_heartbeats h where h.job = 'whatsapp_worker'),
    'queued_overdue', (select count(*) from public.whatsapp_outbox j where j.status = 'queued' and j.next_attempt_at < now() - interval '5 minutes'),
    'failed', (select count(*) from public.whatsapp_outbox j where j.status in ('failed', 'uncertain') and j.created_at > now() - interval '7 days'),
    'owner_alerts_failed', (select count(*) from public.whatsapp_outbox j
                            where j.kind = 'owner_new_order' and j.status in ('failed', 'uncertain', 'skipped') and j.created_at > now() - interval '7 days'),
    'webhook_backlog', (select count(*) from private.whatsapp_webhook_events e where e.processed_at is null and e.received_at < now() - interval '5 minutes'),
    'gateway_registered', exists (select 1 from private.whatsapp_gateway_keys k where k.retired_at is null),
    'now', now());
end;
$$;

-- ===========================================================================
-- Access control
-- ===========================================================================

alter table public.whatsapp_settings enable row level security;
alter table public.whatsapp_contacts enable row level security;
alter table public.whatsapp_order_preferences enable row level security;
alter table public.whatsapp_consent_events enable row level security;
alter table public.whatsapp_messages enable row level security;
alter table public.whatsapp_outbox enable row level security;
alter table public.whatsapp_order_drafts enable row level security;

revoke all on table public.whatsapp_settings, public.whatsapp_contacts, public.whatsapp_order_preferences,
  public.whatsapp_consent_events, public.whatsapp_messages, public.whatsapp_outbox, public.whatsapp_order_drafts
  from public, anon, authenticated;
grant select on table public.whatsapp_settings, public.whatsapp_contacts, public.whatsapp_order_preferences,
  public.whatsapp_consent_events, public.whatsapp_messages, public.whatsapp_outbox, public.whatsapp_order_drafts
  to authenticated;
revoke all on table private.whatsapp_gateway_keys, private.whatsapp_status_events, private.whatsapp_webhook_events,
  private.whatsapp_action_tokens, private.whatsapp_order_state from public, anon, authenticated;

create policy "Verified admins can read WhatsApp settings" on public.whatsapp_settings
  for select to authenticated using ((select public.is_catalogue_admin()));
create policy "Verified admins can read WhatsApp contacts" on public.whatsapp_contacts
  for select to authenticated using ((select public.is_catalogue_admin()));
create policy "Verified admins can read WhatsApp preferences" on public.whatsapp_order_preferences
  for select to authenticated using ((select public.is_catalogue_admin()));
create policy "Verified admins can read WhatsApp consent" on public.whatsapp_consent_events
  for select to authenticated using ((select public.is_catalogue_admin()));
create policy "Verified admins can read WhatsApp messages" on public.whatsapp_messages
  for select to authenticated using ((select public.is_catalogue_admin()));
create policy "Verified admins can read the WhatsApp outbox" on public.whatsapp_outbox
  for select to authenticated using ((select public.is_catalogue_admin()));
create policy "Verified admins can read WhatsApp drafts" on public.whatsapp_order_drafts
  for select to authenticated using ((select public.is_catalogue_admin()));

revoke execute on function
  private.require_whatsapp_gateway(text),
  private.whatsapp_valid_phone(text),
  private.whatsapp_window_open(text),
  private.whatsapp_may_send_proactive(uuid),
  private.whatsapp_touch_contact(text),
  private.whatsapp_order_context(uuid),
  private.whatsapp_contact_context(text),
  private.confirm_order(uuid, text, uuid, uuid, text, jsonb),
  private.clean_tracking_url(text),
  private.orders_whatsapp_before_insert(),
  private.orders_whatsapp_after_insert(),
  private.orders_whatsapp_before_update(),
  private.whatsapp_tracking_key(public.orders),
  private.orders_whatsapp_after_update(),
  private.whatsapp_accept_draft(uuid, integer, bytea, text, bytea, timestamptz),
  private.whatsapp_draft_view(uuid)
  from public, anon, authenticated;

-- The checkout pages (anon + the checkout gateway secret).
revoke execute on function
  public.whatsapp_set_order_preference(text, text, boolean, text, text),
  public.whatsapp_order_preference(text, text)
  from public, anon, authenticated;
grant execute on function
  public.whatsapp_set_order_preference(text, text, boolean, text, text),
  public.whatsapp_order_preference(text, text)
  to anon;

-- The webhook and worker (anon + the WhatsApp worker secret).
revoke execute on function
  public.whatsapp_ingest(text, jsonb),
  public.whatsapp_claim_events(text, integer),
  public.whatsapp_finish_event(text, bigint, text),
  public.whatsapp_record_inbound(text, text, text, text, text, text, timestamptz),
  public.whatsapp_set_opt_out(text, text, boolean),
  public.whatsapp_lookup_order(text, text, text),
  public.whatsapp_issue_token(text, bytea, text, uuid, uuid, text, integer),
  public.whatsapp_confirm_order(text, bytea, text),
  public.whatsapp_claim_outbox(text, integer),
  public.whatsapp_finish_outbox(text, bigint, text, text, text, integer, text, text, text, boolean),
  public.whatsapp_record_status(text, text, text, timestamptz, text),
  public.whatsapp_enqueue_reply(text, text, text, jsonb, uuid),
  public.whatsapp_request_human(text, text),
  public.whatsapp_accept_quote(text, bytea, text, bytea),
  public.whatsapp_draft_needs_requote(text, uuid, text),
  public.whatsapp_heartbeat(text, text),
  public.whatsapp_worker_status(text),
  public.whatsapp_purge(text, integer)
  from public, anon, authenticated;
grant execute on function
  public.whatsapp_ingest(text, jsonb),
  public.whatsapp_claim_events(text, integer),
  public.whatsapp_finish_event(text, bigint, text),
  public.whatsapp_record_inbound(text, text, text, text, text, text, timestamptz),
  public.whatsapp_set_opt_out(text, text, boolean),
  public.whatsapp_lookup_order(text, text, text),
  public.whatsapp_issue_token(text, bytea, text, uuid, uuid, text, integer),
  public.whatsapp_confirm_order(text, bytea, text),
  public.whatsapp_claim_outbox(text, integer),
  public.whatsapp_finish_outbox(text, bigint, text, text, text, integer, text, text, text, boolean),
  public.whatsapp_record_status(text, text, text, timestamptz, text),
  public.whatsapp_enqueue_reply(text, text, text, jsonb, uuid),
  public.whatsapp_request_human(text, text),
  public.whatsapp_accept_quote(text, bytea, text, bytea),
  public.whatsapp_draft_needs_requote(text, uuid, text),
  public.whatsapp_heartbeat(text, text),
  public.whatsapp_worker_status(text),
  public.whatsapp_purge(text, integer)
  to anon;

-- Admin functions: signed-in users may call them; each refuses anyone who
-- isn't a verified admin.
revoke execute on function
  public.admin_confirm_order(uuid, integer, uuid, text),
  public.admin_dispatch_order(uuid, integer, uuid, text, text, text, text),
  public.admin_update_tracking(uuid, integer, uuid, text, text, text),
  public.admin_whatsapp_update_settings(integer, boolean, boolean, boolean),
  public.admin_whatsapp_send_tracking(uuid, uuid, boolean),
  public.admin_whatsapp_reply(text, uuid, text),
  public.admin_whatsapp_takeover(text, boolean),
  public.admin_whatsapp_mark_read(text),
  public.admin_whatsapp_resolve_job(bigint, text),
  public.admin_whatsapp_save_draft(uuid, integer, text, jsonb, jsonb),
  public.admin_whatsapp_quote_draft(uuid, integer),
  public.admin_whatsapp_send_quote(uuid, integer),
  public.admin_whatsapp_accept_draft(uuid, integer, bytea),
  public.admin_whatsapp_cancel_draft(uuid, integer),
  public.admin_whatsapp_health()
  from public, anon;
grant execute on function
  public.admin_confirm_order(uuid, integer, uuid, text),
  public.admin_dispatch_order(uuid, integer, uuid, text, text, text, text),
  public.admin_update_tracking(uuid, integer, uuid, text, text, text),
  public.admin_whatsapp_update_settings(integer, boolean, boolean, boolean),
  public.admin_whatsapp_send_tracking(uuid, uuid, boolean),
  public.admin_whatsapp_reply(text, uuid, text),
  public.admin_whatsapp_takeover(text, boolean),
  public.admin_whatsapp_mark_read(text),
  public.admin_whatsapp_resolve_job(bigint, text),
  public.admin_whatsapp_save_draft(uuid, integer, text, jsonb, jsonb),
  public.admin_whatsapp_quote_draft(uuid, integer),
  public.admin_whatsapp_send_quote(uuid, integer),
  public.admin_whatsapp_accept_draft(uuid, integer, bytea),
  public.admin_whatsapp_cancel_draft(uuid, integer),
  public.admin_whatsapp_health()
  to authenticated;
