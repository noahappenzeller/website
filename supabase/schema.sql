-- Städtetrip-Umfrage: Tabellen und Funktionen für Supabase (Postgres).
-- Zugangscode und Namen stehen absichtlich NICHT hier, weil dieses Repo öffentlich ist.
-- Sie kommen aus supabase/seed.local.sql (nicht im Git).

create schema if not exists trip;
revoke all on schema trip from public;

create table if not exists trip.config (
  id        int primary key default 1 check (id = 1),
  code      text not null,
  start_day date not null,
  end_day   date not null,
  deadline  timestamptz not null,
  min_run   int not null default 2,
  photo     text,                      -- Gruppenfoto als data-URL
  check (end_day > start_day)
);

create table if not exists trip.people (
  name       text primary key,
  sort       int not null,
  days       date[] not null default '{}',
  cannot     boolean not null default false,
  spot       jsonb,                    -- Position im Foto: poly, face, label, z
  updated_at timestamptz
);

create table if not exists trip.failures (
  ip text not null,
  at timestamptz not null default now()
);
create index if not exists failures_ip_at on trip.failures (ip, at);

alter table trip.config   enable row level security;
alter table trip.people   enable row level security;
alter table trip.failures enable row level security;

-- Prüft den Code und bremst Durchprobieren: 20 Fehlversuche pro IP in 10 Minuten.
-- Gibt null zurück, wenn alles stimmt, sonst den Fehlernamen.
create or replace function trip.check_code(p_code text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  h    json := nullif(current_setting('request.headers', true), '')::json;
  v_ip text := coalesce(h->>'cf-connecting-ip', split_part(h->>'x-forwarded-for', ',', 1), 'unbekannt');
begin
  delete from trip.failures where at < now() - interval '10 minutes';
  if (select count(*) from trip.failures where ip = v_ip) >= 20 then
    return 'too_many';
  end if;
  if p_code is null or not exists (select 1 from trip.config where code = p_code) then
    insert into trip.failures (ip) values (v_ip);
    return 'bad_code';
  end if;
  return null;
end $$;

create or replace function trip.state() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'ok', true,
    'start', c.start_day,
    'end', c.end_day,
    'deadline', c.deadline,
    'now', now(),
    'closed', now() > c.deadline,
    'minRun', c.min_run,
    'hasPhoto', c.photo is not null,
    'people', (
      select json_agg(json_build_object(
        'name', p.name, 'days', p.days, 'cannot', p.cannot,
        'done', p.updated_at is not null, 'spot', p.spot) order by p.sort)
      from trip.people p)
  ) from trip.config c
$$;

create or replace function public.trip_state(p_code text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_err text := trip.check_code(p_code);
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  return trip.state();
end $$;

-- Gruppenfoto, nur mit gültigem Code.
create or replace function public.trip_photo(p_code text) returns json
language plpgsql security definer set search_path = '' as $$
declare v_err text := trip.check_code(p_code);
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  return (select json_build_object('ok', true, 'photo', photo) from trip.config);
end $$;

create or replace function public.trip_save(p_code text, p_name text, p_days date[], p_cannot boolean)
returns json language plpgsql security definer set search_path = '' as $$
declare
  v_err  text := trip.check_code(p_code);
  c      trip.config;
  v_days date[];
begin
  if v_err is not null then return json_build_object('ok', false, 'error', v_err); end if;
  select * into c from trip.config;
  if now() > c.deadline then return json_build_object('ok', false, 'error', 'closed'); end if;

  select coalesce(array_agg(distinct d order by d), '{}') into v_days
    from unnest(coalesce(p_days, '{}')) d where d is not null;

  if coalesce(p_cannot, false) then
    v_days := '{}';
  elsif cardinality(v_days) = 0 then
    return json_build_object('ok', false, 'error', 'empty');
  end if;

  if exists (select 1 from unnest(v_days) d where d < c.start_day or d > c.end_day) then
    return json_build_object('ok', false, 'error', 'range');
  end if;

  -- Zusammenhängende Tage haben denselben Wert (Datum minus Rang).
  if exists (
    select 1 from (select d - (row_number() over (order by d))::int as grp from unnest(v_days) d) g
    group by grp having count(*) < c.min_run
  ) then
    return json_build_object('ok', false, 'error', 'min_run');
  end if;

  update trip.people set days = v_days, cannot = coalesce(p_cannot, false), updated_at = now()
    where name = p_name;
  if not found then return json_build_object('ok', false, 'error', 'name'); end if;

  return trip.state();
end $$;

revoke all on all functions in schema trip from public;
revoke all on function public.trip_state(text) from public;
revoke all on function public.trip_photo(text) from public;
revoke all on function public.trip_save(text, text, date[], boolean) from public;
grant execute on function public.trip_state(text) to anon;
grant execute on function public.trip_photo(text) to anon;
grant execute on function public.trip_save(text, text, date[], boolean) to anon;
