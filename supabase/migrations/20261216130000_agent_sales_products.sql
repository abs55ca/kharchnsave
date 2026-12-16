-- Sales agents: a 7-day commission hold, and the products on the agent's
-- dashboard (README, "Sales agents").
--
-- 1. Commission is held for 7 days (168 hours) after delivery instead of 30.
--    The hold is saved on each order when it's placed (order_referrals is
--    append-only), so this applies to orders placed from now on; orders
--    already placed keep the hold they were placed with.
--
-- 2. public.agent_referrals also returns each order's products: brand,
--    name, item code, size, quantity, the line's price, its share of the
--    customer discount and of the commission, whether it qualified, and
--    whether it was returned. Still nothing about the customer.

create or replace function private.commission_hold_hours()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 168;
$$;

create or replace function public.agent_referrals(p_page integer, p_page_size integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  agent public.sales_agents := private.require_active_agent();
  bounds integer[] := private.page_bounds(p_page, p_page_size);
begin
  return jsonb_build_object(
    'total', (select count(*) from public.order_referrals r where r.agent_id = agent.id),
    'page', p_page, 'page_size', p_page_size,
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object('order_number', c.order_number, 'placed_at', c.placed_at,
        'delivered_at', c.delivered_at, 'release_at', c.release_at, 'eligible_subtotal_paisa', c.eligible_subtotal_paisa,
        'discount_paisa', c.discount_paisa, 'commission_bp', c.commission_bp, 'commission_paisa', c.commission_paisa,
        'earned_paisa', c.earned_paisa, 'reversed_paisa', c.reversed_paisa, 'state', c.state,
        'products', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'brand', oi.brand, 'name', oi.product_name, 'item_code', oi.item_code, 'size_eu', oi.size_eu,
              'quantity', oi.quantity, 'line_total_paisa', l.line_total_paisa, 'discount_paisa', l.discount_paisa,
              'commission_paisa', l.commission_paisa, 'eligible', l.eligible,
              'returned', exists (select 1 from public.order_return_lines rl where rl.order_item_id = oi.id))
            order by l.line_no), '[]'::jsonb)
          from public.order_line_referrals l
          join public.order_items oi on oi.id = l.order_item_id
          where l.order_id = c.order_id))
        order by c.placed_at desc, c.order_number desc)
      from (select * from private.commission_rows(agent.id) c2
            order by c2.placed_at desc, c2.order_number desc offset bounds[1] limit bounds[2]) c), '[]'::jsonb));
end;
$$;

-- create or replace keeps the existing grants (authenticated only); restated
-- so this file is complete on its own.
revoke execute on function private.commission_hold_hours() from public, anon, authenticated;
revoke execute on function public.agent_referrals(integer, integer) from public, anon;
grant execute on function public.agent_referrals(integer, integer) to authenticated;
