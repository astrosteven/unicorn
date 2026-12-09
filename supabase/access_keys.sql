-- Access keys: what each approved account may see, on top of its role (pending/general/key/admin).
-- Run in Supabase → SQL Editor AFTER profiles.sql. SAFE TO RE-RUN (idempotent).
--
--   jwst:all     every JWST collection, including ones added later
--   jwst:legacy  the JWST fields live today (CEERS, EGS, GOODS-S/N, PRIMER-COSMOS/UDS, A2744, NGDEEP, COSMOS)
--   jwst:lapis   LAPIS (no fields on the site yet)
--   roman        the whole Roman side of the site (NEP, …)
-- admin implicitly has every key. Keys are managed with the checkboxes on /data/admin.

alter table public.profiles add column if not exists access text[];
alter table public.profiles alter column access set default array['jwst:legacy'];
-- Everyone who exists today keeps exactly what they see now (all current fields = legacy).
update public.profiles set access = array['jwst:legacy'] where access is null;

-- Self-registration may only create a pending profile with the default key — never a higher
-- role or extra keys. (Before this, the insert policy checked only user_id.)
drop policy if exists profiles_insert_self on public.profiles;
create policy profiles_insert_self on public.profiles for insert to authenticated
  with check (user_id = auth.uid() and role = 'pending'
              and (access is null or access <@ array['jwst:legacy']));

-- set_access(): admin-only, validates every key, replaces the user's key list.
create or replace function public.set_access(target uuid, keys text[]) returns void
  language plpgsql security definer set search_path = public as $$
declare k text;
begin
  if not public.is_admin() then raise exception 'not authorized'; end if;
  foreach k in array coalesce(keys, array[]::text[]) loop
    if k not in ('jwst:all', 'jwst:legacy', 'jwst:lapis', 'roman') then
      raise exception 'invalid access key %', k;
    end if;
  end loop;
  update public.profiles set access = coalesce(keys, array[]::text[]) where user_id = target;
end;
$$;
grant execute on function public.set_access(uuid, text[]) to authenticated;
