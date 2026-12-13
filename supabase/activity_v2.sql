-- Activity tracking v2 + user names for the admin page. Run once in the Supabase SQL editor
-- (Dashboard → SQL Editor → paste → Run). SAFE TO RE-RUN. Needs supabase/usage.sql to have run.
--
-- 1) FIX: usage_events had no table GRANT, so every client insert was denied ("permission denied
--    for table usage_events") before RLS ran, and lib/usage.ts swallows errors by design → since
--    Sept 2026 nothing was recorded. RLS (usage_insert_self) still limits users to their own rows.
grant insert on public.usage_events to authenticated;

-- 2) First + last name per account. New sign-ups fill it in on the register form; the admin
--    page can set/edit it for anyone (existing accounts start empty).
alter table public.profiles add column if not exists first_name text;
alter table public.profiles add column if not exists last_name text;
-- No self-update: names are written by the sign-up insert (existing grant) or by an admin via
-- set_profile_name() below, so no UPDATE privilege on profiles is handed to clients.

create or replace function public.set_profile_name(target uuid, first text, last text) returns void
  language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  update public.profiles
     set first_name = nullif(btrim(first), ''), last_name = nullif(btrim(last), '')
   where user_id = target;
end;
$$;
revoke all on function public.set_profile_name(uuid, text, text) from public, anon;
grant execute on function public.set_profile_name(uuid, text, text) to authenticated;

-- 3) Per-user rollup with recency windows + a per-type breakdown (last 30 d).
create or replace function public.admin_user_activity2()
returns table (
  user_id uuid, email text, first_name text, last_name text, role text, justification text,
  created_at timestamptz, last_sign_in_at timestamptz,
  n_events bigint, n_7d bigint, n_30d bigint, active_days_30d bigint,
  last_event_at timestamptz, n_inspections bigint, by_type jsonb
)
language sql security definer set search_path = public, auth
as $$
  select p.user_id, p.email,
         coalesce(p.first_name, u.raw_user_meta_data->>'first_name'),
         coalesce(p.last_name,  u.raw_user_meta_data->>'last_name'),
         p.role, p.justification,
         p.created_at, u.last_sign_in_at,
         coalesce(e.n, 0), coalesce(e.n7, 0), coalesce(e.n30, 0), coalesce(e.days30, 0),
         e.last_at, coalesce(i.n, 0), coalesce(t.by_type, '{}'::jsonb)
  from public.profiles p
  left join auth.users u on u.id = p.user_id
  left join (
    select user_id, count(*) n,
           count(*) filter (where created_at >= now() - interval '7 days')  n7,
           count(*) filter (where created_at >= now() - interval '30 days') n30,
           count(distinct date_trunc('day', created_at)) filter (where created_at >= now() - interval '30 days') days30,
           max(created_at) last_at
    from public.usage_events group by user_id
  ) e on e.user_id = p.user_id
  left join (
    select user_id, jsonb_object_agg(event, n) by_type
    from (select user_id, event, count(*) n from public.usage_events
          where created_at >= now() - interval '30 days' group by 1, 2) x
    group by user_id
  ) t on t.user_id = p.user_id
  left join (
    select inspector, count(*) n from public.inspections group by inspector
  ) i on i.inspector = p.email
  where public.is_admin();
$$;
revoke all on function public.admin_user_activity2() from public, anon;
grant execute on function public.admin_user_activity2() to authenticated;

-- 4) One user's recent events (the admin page's expandable per-person detail).
create or replace function public.admin_user_events(target uuid, lim int default 100)
returns table (event text, meta jsonb, created_at timestamptz)
language sql security definer set search_path = public
as $$
  select event, meta, created_at from public.usage_events
  where user_id = target and public.is_admin()
  order by created_at desc limit greatest(1, least(lim, 1000));
$$;
revoke all on function public.admin_user_events(uuid, int) from public, anon;
grant execute on function public.admin_user_events(uuid, int) to authenticated;

-- 5) Site-wide per-day counts by event type + distinct active users (the admin bar chart).
create or replace function public.admin_daily_activity2(days int default 30)
returns table (day date, by_type jsonb, n_events bigint, n_active_users bigint)
language sql security definer set search_path = public
as $$
  select d.day, coalesce(jsonb_object_agg(d.event, d.n), '{}'::jsonb), sum(d.n)::bigint, max(u.n_users)
  from (select date_trunc('day', created_at)::date as day, event, count(*) as n
        from public.usage_events
        where created_at >= now() - make_interval(days => days)
        group by 1, 2) d
  join (select date_trunc('day', created_at)::date as day, count(distinct user_id) as n_users
        from public.usage_events
        where created_at >= now() - make_interval(days => days)
        group by 1) u on u.day = d.day
  where public.is_admin()
  group by d.day
  order by d.day desc;
$$;
revoke all on function public.admin_daily_activity2(int) from public, anon;
grant execute on function public.admin_daily_activity2(int) to authenticated;
