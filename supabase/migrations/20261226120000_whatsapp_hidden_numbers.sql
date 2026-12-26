-- WhatsApp customers whose phone number is hidden (README, "WhatsApp →
-- Customers with hidden numbers").
--
-- People with a WhatsApp username may write without Meta sharing their phone
-- number. Meta then identifies them only by a business-scoped user ID (BSUID,
-- e.g. "US.13491208655302741918") and we reply to that ID. Until now these
-- messages were dropped. From this migration:
--   * A conversation's key (the "phone" column everywhere) is the phone
--     number in E.164 when Meta shares it, otherwise the BSUID. Phone
--     conversations are unchanged.
--   * whatsapp_contacts.user_id keeps the BSUID with the conversation, and
--     username the person's WhatsApp username.
--   * When a hidden-number person later writes with their number, the two
--     conversations become one (messages, STOP / START, staff takeover,
--     queued replies, drafts and buttons all move to the phone conversation).
--   * Orders are only ever matched by phone number. A hidden-number sender is
--     never told anything about an order (the website asks staff instead).
--   * Assisted orders from a hidden-number chat keep the delivery number that
--     staff enter in the draft's customer details.
--   * Messages already dropped are recovered from the stored webhook payloads
--     (kept 7 days after processing) as needing a reply. Nothing is sent.
--
-- Older website code keeps working against this migration (the changed
-- functions keep their names and accept the old arguments).
-- Rollback: supabase/setup/whatsapp_rollback.sql removes this with the rest.

-- ===========================================================================
-- Tables
-- ===========================================================================

alter table public.whatsapp_contacts
  drop constraint whatsapp_contacts_phone_format,
  add column user_id text,
  add column username text,
  add constraint whatsapp_contacts_phone_format check (
    phone ~ '^\+[1-9][0-9]{7,14}$' or phone ~ '^[A-Z]{2}(\.[A-Z]{2,8})?\.[A-Za-z0-9]{1,128}$'),
  add constraint whatsapp_contacts_user_id_format check (
    user_id is null or user_id ~ '^[A-Z]{2}(\.[A-Z]{2,8})?\.[A-Za-z0-9]{1,128}$'),
  -- A hidden-number conversation is keyed by its own BSUID.
  add constraint whatsapp_contacts_hidden_number check (left(phone, 1) = '+' or user_id = phone),
  add constraint whatsapp_contacts_username_length check (username is null or char_length(username) <= 120),
  add constraint whatsapp_contacts_user_id_key unique (user_id);

comment on column public.whatsapp_contacts.phone is
  'The conversation: the phone number (E.164) when WhatsApp shares it, otherwise the business-scoped user ID (BSUID).';
comment on column public.whatsapp_contacts.user_id is
  'WhatsApp''s business-scoped user ID for this person, when known. Equal to phone for a hidden-number conversation.';
comment on column public.whatsapp_contacts.username is 'The person''s WhatsApp username, when they have one.';

alter table public.whatsapp_outbox
  drop constraint whatsapp_outbox_phone,
  add constraint whatsapp_outbox_phone check (
    phone is null or phone ~ '^\+[1-9][0-9]{7,14}$' or phone ~ '^[A-Z]{2}(\.[A-Z]{2,8})?\.[A-Za-z0-9]{1,128}$');

-- A draft's phone is its conversation. Delivery always has a Pakistani
-- mobile: the conversation's own number, or (hidden number) customer.phone.
alter table public.whatsapp_order_drafts
  drop constraint whatsapp_order_drafts_phone,
  add constraint whatsapp_order_drafts_phone check (
    (phone ~ '^\+[1-9][0-9]{7,14}$' or phone ~ '^[A-Z]{2}(\.[A-Z]{2,8})?\.[A-Za-z0-9]{1,128}$')
    and (phone ~ '^\+923[0-9]{9}$' or coalesce(customer ->> 'phone', '') ~ '^\+923[0-9]{9}$'));

-- ===========================================================================
-- Internal helpers
-- ===========================================================================

create function private.whatsapp_is_user_id(p_value text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_value ~ '^[A-Z]{2}(\.[A-Z]{2,8})?\.[A-Za-z0-9]{1,128}$', false);
$$;

-- A conversation: a phone number or a hidden-number user ID.
create function private.whatsapp_valid_address(p_address text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_address is null or not (p_address ~ '^\+[1-9][0-9]{7,14}$' or private.whatsapp_is_user_id(p_address)) then
    raise exception 'Invalid WhatsApp number.' using errcode = 'PT400', hint = 'invalid_phone';
  end if;
  return p_address;
end;
$$;

-- Moves everything of one conversation into another and removes the first:
-- messages, consent records, queued and past messages, drafts and their
-- buttons. Flags combine so nothing is lost: the latest STOP or START wins,
-- a takeover or a request for a person stays, unread counts add up.
create function private.whatsapp_merge_contact(p_from text, p_into text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  f public.whatsapp_contacts;
  merged public.whatsapp_contacts;
begin
  if p_from is null or p_into is null or p_from = p_into then
    return;
  end if;
  select * into f from public.whatsapp_contacts where phone = p_from for update;
  if not found then
    return;
  end if;
  insert into public.whatsapp_contacts (phone, user_id)
  values (p_into, case when left(p_into, 1) <> '+' then p_into end)
  on conflict (phone) do nothing;
  perform 1 from public.whatsapp_contacts where phone = p_into for update;

  update public.whatsapp_messages set phone = p_into where phone = p_from;
  update public.whatsapp_consent_events set phone = p_into where phone = p_from;
  update public.whatsapp_outbox set phone = p_into, updated_at = now() where phone = p_from;
  update public.whatsapp_order_drafts set phone = p_into, updated_at = now(), version = version + 1 where phone = p_from;
  update private.whatsapp_action_tokens set phone = p_into where phone = p_from;
  delete from public.whatsapp_contacts where phone = p_from;

  update public.whatsapp_contacts c
  set profile_name = coalesce(c.profile_name, f.profile_name),
      username = coalesce(f.username, c.username),
      last_inbound_at = greatest(c.last_inbound_at, f.last_inbound_at),
      last_message_at = greatest(c.last_message_at, f.last_message_at),
      opted_out_at = greatest(c.opted_out_at, f.opted_out_at),
      opted_in_at = greatest(c.opted_in_at, f.opted_in_at),
      takeover_by = coalesce(c.takeover_by, f.takeover_by),
      takeover_at = case when c.takeover_by is not null then c.takeover_at else f.takeover_at end,
      handoff_requested_at = greatest(c.handoff_requested_at, f.handoff_requested_at),
      needs_reply = c.needs_reply or f.needs_reply,
      unread = c.unread + f.unread,
      created_at = least(c.created_at, f.created_at),
      updated_at = now()
  where c.phone = p_into
  returning * into merged;

  -- A STOP said in the hidden-number chat still stops order updates.
  if merged.opted_out_at is not null and (merged.opted_in_at is null or merged.opted_in_at < merged.opted_out_at) then
    update public.whatsapp_outbox set status = 'cancelled', last_error = 'customer said STOP', updated_at = now()
    where phone = p_into and status = 'queued' and kind in ('customer_confirmation', 'customer_tracking');
  end if;
end;
$$;

-- The phone conversation takes this BSUID (and any hidden-number
-- conversation under it). A BSUID belongs to one number at a time.
create function private.whatsapp_link_user_id(p_phone text, p_user_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.whatsapp_merge_contact(p_user_id, p_phone);
  update public.whatsapp_contacts set user_id = null, updated_at = now() where user_id = p_user_id and phone <> p_phone;
  update public.whatsapp_contacts set user_id = p_user_id, updated_at = now()
  where phone = p_phone and user_id is distinct from p_user_id;
end;
$$;

-- The conversation for a sender: their phone when WhatsApp shares it (the
-- BSUID is saved with it), a phone conversation already linked to the
-- BSUID, or else a conversation keyed by the BSUID. Creates it if needed.
create function private.whatsapp_contact_for(p_phone text, p_user_id text, p_username text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user text := nullif(btrim(coalesce(p_user_id, '')), '');
  v_name text := left(nullif(btrim(coalesce(p_username, '')), ''), 120);
  chat text;
begin
  if p_phone is null and v_user is null then
    raise exception 'Invalid WhatsApp number.' using errcode = 'PT400', hint = 'invalid_phone';
  end if;
  if p_phone is not null then
    perform private.whatsapp_valid_phone(p_phone);
  end if;
  if v_user is not null and not private.whatsapp_is_user_id(v_user) then
    raise exception 'Invalid WhatsApp user ID.' using errcode = 'PT400', hint = 'invalid_user_id';
  end if;
  -- One person at a time (two messages from them may be processed together).
  perform pg_advisory_xact_lock(hashtextextended('whatsapp_contact:' || coalesce(v_user, p_phone), 0));

  if p_phone is not null then
    perform private.whatsapp_touch_contact(p_phone);
    if v_user is not null then
      perform private.whatsapp_link_user_id(p_phone, v_user);
    end if;
    chat := p_phone;
  else
    select c.phone into chat from public.whatsapp_contacts c where c.user_id = v_user;
    if not found then
      insert into public.whatsapp_contacts (phone, user_id) values (v_user, v_user) on conflict (phone) do nothing;
      chat := v_user;
    end if;
  end if;
  if v_name is not null then
    update public.whatsapp_contacts set username = v_name, updated_at = now()
    where phone = chat and username is distinct from v_name;
  end if;
  return chat;
end;
$$;

-- Records one received message in a conversation. Null if already recorded.
create function private.whatsapp_record_message(
  p_chat text, p_provider_id text, p_kind text, p_body text, p_profile_name text, p_sent_at timestamptz
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  inserted_id bigint;
  v_at timestamptz := least(coalesce(p_sent_at, now()), now());
begin
  insert into public.whatsapp_messages (phone, direction, provider_message_id, kind, body, status, status_at, created_at)
  values (p_chat, 'in', p_provider_id, left(coalesce(p_kind, 'text'), 40), left(p_body, 4096), 'received', v_at, now())
  on conflict (provider_message_id) do nothing
  returning id into inserted_id;
  if inserted_id is null then
    return null;
  end if;
  update public.whatsapp_contacts c
  set last_inbound_at = greatest(coalesce(c.last_inbound_at, v_at), v_at), last_message_at = now(),
      profile_name = coalesce(left(nullif(btrim(p_profile_name), ''), 120), c.profile_name),
      needs_reply = true, unread = c.unread + 1, updated_at = now()
  where c.phone = p_chat;
  return inserted_id;
end;
$$;

create or replace function private.whatsapp_contact_context(p_phone text)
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
    'takeover', c.takeover_by is not null,
    'number_hidden', left(x.phone, 1) <> '+'
  )
  from (select p_phone as phone) x
  left join public.whatsapp_contacts c on c.phone = x.phone;
$$;

-- ===========================================================================
-- The webhook and worker
-- ===========================================================================

-- A customer's message, from their phone number, their BSUID or both.
-- Duplicates (Meta retries) are recognised by id. "chat" is the
-- conversation every reply and action must use.
drop function public.whatsapp_record_inbound(text, text, text, text, text, text, timestamptz);
create function public.whatsapp_record_inbound(
  p_secret text, p_phone text, p_provider_id text, p_kind text, p_body text, p_profile_name text, p_sent_at timestamptz,
  p_user_id text default null, p_username text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  chat text;
  inserted_id bigint;
  s public.whatsapp_settings;
begin
  perform private.require_whatsapp_gateway(p_secret);
  if p_phone is not null or p_user_id is null then
    perform private.whatsapp_valid_phone(p_phone);
  end if;
  if p_provider_id is null or char_length(p_provider_id) not between 1 and 200 then
    raise exception 'Malformed message id.' using errcode = 'PT400';
  end if;
  chat := private.whatsapp_contact_for(p_phone, p_user_id, p_username);
  inserted_id := private.whatsapp_record_message(chat, p_provider_id, p_kind, p_body, p_profile_name, p_sent_at);
  if inserted_id is null then
    return jsonb_build_object('duplicate', true);
  end if;
  select * into s from public.whatsapp_settings;
  return jsonb_build_object('duplicate', false, 'message_id', inserted_id, 'chat', chat,
    'contact', private.whatsapp_contact_context(chat), 'auto_replies', s.auto_replies);
end;
$$;

-- WhatsApp says a person's BSUID changed (they changed number, or their
-- number can no longer be shared). Their conversation carries on.
create function public.whatsapp_identity_changed(p_secret text, p_previous_user_id text, p_user_id text, p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  chat text;
begin
  perform private.require_whatsapp_gateway(p_secret);
  if not private.whatsapp_is_user_id(p_previous_user_id) or not private.whatsapp_is_user_id(p_user_id) then
    raise exception 'Invalid WhatsApp user ID.' using errcode = 'PT400', hint = 'invalid_user_id';
  end if;
  if p_previous_user_id = p_user_id then
    return jsonb_build_object('chat', private.whatsapp_contact_for(p_phone, p_user_id, null));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('whatsapp_contact:' || p_previous_user_id, 0));
  if p_phone is not null then
    chat := private.whatsapp_contact_for(p_phone, p_user_id, null);
  else
    select c.phone into chat from public.whatsapp_contacts c where c.user_id = p_previous_user_id and left(c.phone, 1) = '+';
    if found then
      perform pg_advisory_xact_lock(hashtextextended('whatsapp_contact:' || p_user_id, 0));
      perform private.whatsapp_link_user_id(chat, p_user_id);
    else
      chat := private.whatsapp_contact_for(null, p_user_id, null);
    end if;
  end if;
  perform private.whatsapp_merge_contact(p_previous_user_id, chat);
  update public.whatsapp_contacts set user_id = null, updated_at = now() where user_id = p_previous_user_id;
  return jsonb_build_object('chat', chat);
end;
$$;

-- STOP (p_out) or START, from any conversation. STOP cancels queued
-- proactive messages at once.
create or replace function public.whatsapp_set_opt_out(p_secret text, p_phone text, p_out boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cancelled integer;
begin
  perform private.require_whatsapp_gateway(p_secret);
  perform private.whatsapp_valid_address(p_phone);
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

-- touch_contact also runs for a hidden-number conversation (from STOP or a
-- staff takeover): such a row is keyed by its own BSUID.
create or replace function private.whatsapp_touch_contact(p_phone text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.whatsapp_contacts (phone, user_id)
  values (p_phone, case when left(p_phone, 1) <> '+' then p_phone end)
  on conflict (phone) do nothing;
$$;

-- A button token, bound to the conversation it is sent to. Order buttons
-- still need the order's own number, so a hidden-number chat never gets one.
create or replace function public.whatsapp_issue_token(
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
  perform private.whatsapp_valid_address(p_phone);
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

create or replace function public.whatsapp_enqueue_reply(p_secret text, p_phone text, p_dedupe text, p_payload jsonb, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id bigint;
begin
  perform private.require_whatsapp_gateway(p_secret);
  perform private.whatsapp_valid_address(p_phone);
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

create or replace function public.whatsapp_request_human(p_secret text, p_phone text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_whatsapp_gateway(p_secret);
  perform private.whatsapp_valid_address(p_phone);
  update public.whatsapp_contacts set handoff_requested_at = now(), needs_reply = true, updated_at = now() where phone = p_phone;
end;
$$;

-- ===========================================================================
-- Admin
-- ===========================================================================

create or replace function public.admin_whatsapp_reply(p_phone text, p_request_id uuid, p_text text)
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
  perform private.whatsapp_valid_address(p_phone);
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

create or replace function public.admin_whatsapp_takeover(p_phone text, p_take boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.admin_require_catalogue_admin();
  perform private.whatsapp_valid_address(p_phone);
  perform private.whatsapp_touch_contact(p_phone);
  update public.whatsapp_contacts
  set takeover_by = case when p_take then (select auth.uid()) end,
      takeover_at = case when p_take then now() end,
      handoff_requested_at = case when p_take then handoff_requested_at end,
      updated_at = now()
  where phone = p_phone;
end;
$$;

-- Drafts as before. From a hidden-number chat (p_chat, its BSUID) the
-- draft belongs to that chat and p_phone, the delivery number staff
-- entered, is kept as customer.phone.
drop function public.admin_whatsapp_save_draft(uuid, integer, text, jsonb, jsonb);
create function public.admin_whatsapp_save_draft(
  p_draft_id uuid, p_expected_version integer, p_phone text, p_lines jsonb, p_customer jsonb, p_chat text default null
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
  chat text;
begin
  perform public.admin_require_catalogue_admin();
  if p_phone is null or p_phone !~ '^\+923[0-9]{9}$' then
    raise exception 'A Pakistani mobile number is needed for delivery.' using errcode = 'PT400', hint = 'invalid_phone';
  end if;
  if p_chat is not null and not private.whatsapp_is_user_id(p_chat) then
    raise exception 'Invalid WhatsApp chat.' using errcode = 'PT400', hint = 'invalid_phone';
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
    'note', private.clean_text(p_customer ->> 'note', 0, 200, 'note'))
    || case when p_chat is not null then jsonb_build_object('phone', p_phone) else '{}'::jsonb end;
  chat := coalesce(p_chat, p_phone);

  if p_draft_id is null then
    insert into public.whatsapp_order_drafts (phone, lines, customer, created_by)
    values (chat, clean_lines, clean_customer, (select auth.uid()))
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
    set phone = chat, lines = clean_lines, customer = clean_customer, status = 'draft', quote = null,
        updated_at = now(), version = version + 1
    where id = p_draft_id
    returning * into d;
  end if;
  return private.whatsapp_draft_view(d.id);
end;
$$;

-- ===========================================================================
-- Recovering messages dropped before this migration
-- ===========================================================================

-- Hidden-number messages in the stored webhook payloads that were never
-- recorded: recorded now, as needing a reply, with no automatic answer.
-- Phone + BSUID pairs seen in the payloads are linked too. Safe to run
-- again (messages are recognised by id). p_phone_number_id limits it to one
-- business number (WHATSAPP_PHONE_NUMBER_ID); null means every stored event.
create function private.whatsapp_recover_hidden_number_messages(p_phone_number_id text default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  e record;
  v jsonb;
  m jsonb;
  who jsonb;
  uid text;
  from_phone text;
  msg_kind text;
  msg_body text;
  sent timestamptz;
  chat text;
  recovered integer := 0;
begin
  for e in select w.id, w.payload from private.whatsapp_webhook_events w
           where w.payload ->> 'object' = 'whatsapp_business_account' order by w.id loop
    for v in
      select ch -> 'value'
      from jsonb_array_elements(case when jsonb_typeof(e.payload -> 'entry') = 'array' then e.payload -> 'entry' else '[]'::jsonb end) en,
           jsonb_array_elements(case when jsonb_typeof(en -> 'changes') = 'array' then en -> 'changes' else '[]'::jsonb end) ch
      where ch ->> 'field' = 'messages' and jsonb_typeof(ch -> 'value') = 'object'
        and (p_phone_number_id is null or ch -> 'value' -> 'metadata' ->> 'phone_number_id' = p_phone_number_id)
    loop
      for m in select x from jsonb_array_elements(case when jsonb_typeof(v -> 'messages') = 'array' then v -> 'messages' else '[]'::jsonb end) x
      loop
        uid := m ->> 'from_user_id';
        continue when not private.whatsapp_is_user_id(uid) or coalesce(m ->> 'type', '') = 'system'
          or char_length(coalesce(m ->> 'id', '')) not between 1 and 200;
        from_phone := case when coalesce(m ->> 'from', '') ~ '^[1-9][0-9]{7,14}$' then '+' || (m ->> 'from') end;
        select c into who from jsonb_array_elements(case when jsonb_typeof(v -> 'contacts') = 'array' then v -> 'contacts' else '[]'::jsonb end) c
        where c ->> 'user_id' = uid limit 1;
        if from_phone is not null then
          -- Recorded at the time: only remember who this number's BSUID is.
          perform private.whatsapp_contact_for(from_phone, uid, who -> 'profile' ->> 'username');
          continue;
        end if;
        if m ->> 'type' = 'text' then
          msg_kind := 'text';
          msg_body := nullif(m -> 'text' ->> 'body', '');
        elsif m ->> 'type' = 'interactive' and jsonb_typeof(m -> 'interactive' -> 'button_reply') = 'object' then
          msg_kind := 'button';
          msg_body := '[' || coalesce(nullif(left(m -> 'interactive' -> 'button_reply' ->> 'title', 40), ''), 'button') || ']';
        elsif m ->> 'type' = 'button' then
          msg_kind := 'button';
          msg_body := '[' || coalesce(nullif(left(m -> 'button' ->> 'text', 40), ''), 'button') || ']';
        else
          msg_kind := 'other';
          msg_body := null;
        end if;
        sent := case when coalesce(m ->> 'timestamp', '') ~ '^[0-9]{1,12}$' then to_timestamp((m ->> 'timestamp')::bigint) end;
        chat := private.whatsapp_contact_for(null, uid, who -> 'profile' ->> 'username');
        if private.whatsapp_record_message(chat, m ->> 'id', msg_kind, msg_body, who -> 'profile' ->> 'name', sent) is not null then
          recovered := recovered + 1;
        end if;
      end loop;
    end loop;
  end loop;
  return recovered;
end;
$$;

-- ===========================================================================
-- Access control
-- ===========================================================================

revoke execute on function
  private.whatsapp_is_user_id(text),
  private.whatsapp_valid_address(text),
  private.whatsapp_merge_contact(text, text),
  private.whatsapp_link_user_id(text, text),
  private.whatsapp_contact_for(text, text, text),
  private.whatsapp_record_message(text, text, text, text, text, timestamptz),
  private.whatsapp_contact_context(text),
  private.whatsapp_touch_contact(text),
  private.whatsapp_recover_hidden_number_messages(text)
  from public, anon, authenticated;

revoke execute on function
  public.whatsapp_record_inbound(text, text, text, text, text, text, timestamptz, text, text),
  public.whatsapp_identity_changed(text, text, text, text),
  public.whatsapp_set_opt_out(text, text, boolean),
  public.whatsapp_issue_token(text, bytea, text, uuid, uuid, text, integer),
  public.whatsapp_enqueue_reply(text, text, text, jsonb, uuid),
  public.whatsapp_request_human(text, text)
  from public, anon, authenticated;
grant execute on function
  public.whatsapp_record_inbound(text, text, text, text, text, text, timestamptz, text, text),
  public.whatsapp_identity_changed(text, text, text, text),
  public.whatsapp_set_opt_out(text, text, boolean),
  public.whatsapp_issue_token(text, bytea, text, uuid, uuid, text, integer),
  public.whatsapp_enqueue_reply(text, text, text, jsonb, uuid),
  public.whatsapp_request_human(text, text)
  to anon;

revoke execute on function
  public.admin_whatsapp_reply(text, uuid, text),
  public.admin_whatsapp_takeover(text, boolean),
  public.admin_whatsapp_save_draft(uuid, integer, text, jsonb, jsonb, text)
  from public, anon;
grant execute on function
  public.admin_whatsapp_reply(text, uuid, text),
  public.admin_whatsapp_takeover(text, boolean),
  public.admin_whatsapp_save_draft(uuid, integer, text, jsonb, jsonb, text)
  to authenticated;

-- The messages dropped so far (none are answered automatically).
do $$
declare
  recovered integer := private.whatsapp_recover_hidden_number_messages(null);
begin
  raise notice 'WhatsApp: % hidden-number message(s) recovered into the inbox.', recovered;
end;
$$;
