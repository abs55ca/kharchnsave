-- Website checkout only. Assisted orders still use place_cod_order.
-- The order, confirmation, consent and queued messages commit together.
create function public.place_website_order(
  p_gateway_key text, p_request_key text, p_order jsonb,
  p_whatsapp_updates boolean, p_copy_version text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $$
declare
  placed jsonb;
  o public.orders;
  s public.shop_settings;
begin
  -- Includes gateway authentication, checkout-key and phone locks, inventory
  -- reservation, pricing, owner alert and all existing order limits.
  placed := public.place_cod_order(p_gateway_key, p_request_key, p_order);
  if placed->>'result' is distinct from 'placed' then
    return placed;
  end if;

  select * into strict o from public.orders
    where request_key_hash = private.checkout_key_hash(p_request_key)
      and source = 'website' and status = 'awaiting_confirmation';
  -- Auto-confirming must not let one phone evade the open-order limit.
  -- Count this order too. Roll back the whole placement if over the limit.
  select * into strict s from public.shop_settings;
  if (select count(*) from public.orders
      where customer_phone = o.customer_phone and channel = 'online'
      and ((status = 'awaiting_confirmation' and hold_expires_at > now())
        or (status = 'confirmed' and source = 'website'
          and created_at > now() - make_interval(mins => s.hold_minutes))))
      > s.max_open_orders_per_phone then
    raise exception 'Website order limit' using errcode = 'KN001';
  end if;

  perform private.confirm_order(o.id, 'system', null, null,
    'Confirmed at website checkout', '{"source":"website"}'::jsonb);
  if p_whatsapp_updates is not null then
    perform public.whatsapp_set_order_preference(p_gateway_key, p_request_key,
      p_whatsapp_updates, p_copy_version, 'checkout');
    if p_whatsapp_updates and private.whatsapp_may_send_proactive(o.id) then
      insert into public.whatsapp_outbox(kind,dedupe_key,order_id,recipient_role,phone,payload)
      values ('customer_confirmation','customer_confirmation:' || o.id,o.id,
        'customer',o.customer_phone,'{"type":"website_receipt"}'::jsonb)
      on conflict (dedupe_key) do nothing;
    end if;
  end if;
  return jsonb_build_object('result','placed','order',private.customer_order_view(o.id));
exception when sqlstate 'KN001' then
  return jsonb_build_object('result','phone_limit');
end;
$$;
revoke all on function public.place_website_order(text,text,jsonb,boolean,text) from public, anon, authenticated;
grant execute on function public.place_website_order(text,text,jsonb,boolean,text) to anon;
