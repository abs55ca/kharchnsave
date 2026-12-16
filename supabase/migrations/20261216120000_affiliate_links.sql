-- Affiliate catalogue links (README, "Affiliate links").
--
-- An admin makes one secret link per affiliate: a name (for the admin's own
-- list) and a discount off the shop price. The link opens /affiliate/<token>:
-- every published, in-stock shoe with its photos, the shop price and the
-- affiliate's price, and a button to send each shoe on WhatsApp. Affiliates
-- sell on their own and message the shop; nothing here places orders or
-- changes a price anywhere else.
--
-- The token is 64 hex characters from two random UUIDs (244 random bits), so
-- a link can't be guessed. Turning a link off, or giving it a new address,
-- stops the old address working at once (the page checks on every visit).
--
-- Access: RLS on, no table privileges for any API role. Admins (member +
-- aal2) use the admin_* functions; anyone may call public.affiliate_link with
-- a token, which answers only for an active link and only its name and
-- discount.
--
-- Retries: a creation carries the form's request id. The same id with the
-- same name and discount returns the link it made; with anything else it is
-- refused (PT409, hint request_mismatch). Edits carry the version the admin
-- saw (PT409, hint stale when it changed).

create table public.affiliate_links (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  token text not null,
  discount_bp integer not null,
  active boolean not null default true,
  version integer not null default 1,
  created_request_id uuid not null,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint affiliate_links_token_key unique (token),
  constraint affiliate_links_request_key unique (created_request_id),
  constraint affiliate_links_token_format check (token ~ '^[0-9a-f]{64}$'),
  constraint affiliate_links_name_valid check (
    char_length(name) between 1 and 80 and name = btrim(name) and name !~ '[[:cntrl:]]'),
  constraint affiliate_links_discount_range check (discount_bp between 0 and 9000),
  constraint affiliate_links_version_positive check (version > 0)
);

comment on table public.affiliate_links is
  'Secret affiliate catalogue links: name, discount off the shop price, on/off. Read through public.affiliate_link(token).';

alter table public.affiliate_links enable row level security;
revoke all on table public.affiliate_links from public, anon, authenticated;

create function private.affiliate_new_token()
returns text
language sql
volatile
set search_path = ''
as $$
  select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
$$;

create function private.affiliate_link_view(l public.affiliate_links)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', l.id, 'name', l.name, 'token', l.token, 'discount_bp', l.discount_bp,
    'active', l.active, 'version', l.version, 'created_at', l.created_at, 'updated_at', l.updated_at);
$$;

create function private.affiliate_clean_name(p_name text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
begin
  if char_length(v) not between 1 and 80 or v ~ '[[:cntrl:]]' then
    raise exception 'Give the link a name of 1 to 80 characters.' using errcode = 'PT400', hint = 'bad_name';
  end if;
  return v;
end;
$$;

create function private.affiliate_check_discount(p_discount_bp integer)
returns integer
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_discount_bp is null or p_discount_bp not between 0 and 9000 then
    raise exception 'The discount must be between 0%% and 90%%.' using errcode = 'PT400', hint = 'bad_discount';
  end if;
  return p_discount_bp;
end;
$$;

-- ---------------------------------------------------------------------------
-- Admin
-- ---------------------------------------------------------------------------

create function public.admin_list_affiliate_links()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform public.admin_require_catalogue_admin();
  return coalesce((
    select jsonb_agg(private.affiliate_link_view(l) order by l.active desc, l.created_at desc)
    from public.affiliate_links l), '[]'::jsonb);
end;
$$;

create function public.admin_create_affiliate_link(p_request_id uuid, p_name text, p_discount_bp integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text;
  v_discount integer;
  l public.affiliate_links;
begin
  perform public.admin_require_catalogue_admin();
  if p_request_id is null then
    raise exception 'Malformed request.' using errcode = 'PT400';
  end if;
  v_name := private.affiliate_clean_name(p_name);
  v_discount := private.affiliate_check_discount(p_discount_bp);

  perform pg_advisory_xact_lock(hashtextextended('affiliate_link:' || p_request_id::text, 0));
  select * into l from public.affiliate_links where created_request_id = p_request_id;
  if found then
    if l.name is distinct from v_name or l.discount_bp is distinct from v_discount then
      raise exception 'This form was already used for a different link. Reload the page.'
        using errcode = 'PT409', hint = 'request_mismatch';
    end if;
    return private.affiliate_link_view(l) || jsonb_build_object('replayed', true);
  end if;

  insert into public.affiliate_links (name, token, discount_bp, created_request_id, created_by)
  values (v_name, private.affiliate_new_token(), v_discount, p_request_id, auth.uid())
  returning * into l;
  return private.affiliate_link_view(l);
end;
$$;

-- Name, discount and on/off together; p_new_token gives the link a new
-- address (the old one stops working). Returns the link as it now is.
create function public.admin_update_affiliate_link(
  p_id uuid, p_expected_version integer, p_name text, p_discount_bp integer, p_active boolean, p_new_token boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  l public.affiliate_links;
begin
  perform public.admin_require_catalogue_admin();
  if p_id is null or p_expected_version is null or p_active is null then
    raise exception 'Malformed request.' using errcode = 'PT400';
  end if;
  select * into l from public.affiliate_links where id = p_id for no key update;
  if not found then
    raise exception 'This link no longer exists.' using errcode = 'PT404', hint = 'not_found';
  end if;
  if l.version <> p_expected_version then
    raise exception 'This link was changed since the page loaded. Reload the page.' using errcode = 'PT409', hint = 'stale';
  end if;

  update public.affiliate_links set
    name = private.affiliate_clean_name(p_name),
    discount_bp = private.affiliate_check_discount(p_discount_bp),
    active = p_active,
    token = case when coalesce(p_new_token, false) then private.affiliate_new_token() else token end,
    version = version + 1,
    updated_at = now()
  where id = p_id
  returning * into l;
  return private.affiliate_link_view(l);
end;
$$;

-- ---------------------------------------------------------------------------
-- The affiliate's page
-- ---------------------------------------------------------------------------

-- An active link's name and discount; null for anything else (unknown,
-- malformed or turned off), so a guess learns nothing.
create function public.affiliate_link(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('name', l.name, 'discount_bp', l.discount_bp)
  from public.affiliate_links l
  where p_token ~ '^[0-9a-f]{64}$' and l.token = p_token and l.active;
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

revoke execute on function
  private.affiliate_new_token(),
  private.affiliate_link_view(public.affiliate_links),
  private.affiliate_clean_name(text),
  private.affiliate_check_discount(integer)
  from public, anon, authenticated;
revoke execute on function
  public.admin_list_affiliate_links(),
  public.admin_create_affiliate_link(uuid, text, integer),
  public.admin_update_affiliate_link(uuid, integer, text, integer, boolean, boolean),
  public.affiliate_link(text)
  from public, anon;
grant execute on function
  public.admin_list_affiliate_links(),
  public.admin_create_affiliate_link(uuid, text, integer),
  public.admin_update_affiliate_link(uuid, integer, text, integer, boolean, boolean)
  to authenticated;
grant execute on function public.affiliate_link(text) to anon, authenticated;
