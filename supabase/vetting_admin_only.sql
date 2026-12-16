-- 2026-12-16: catalog sample vetting is admin-only.
--
-- public.inspections (Inspect page) feeds the catalog `selected` flag via pull_inspections.py, and
-- approving a row in public.flags (Review page) zeroes `selected` via apply_flags.py. Until now any
-- "key" account could write both. After this script:
--   inspections: everyone signed in may still READ (the card / Search overlays show inspection
--                status); only admins may insert / update / delete.
--   flags:       anyone may still FILE a flag (insert, unchanged); only admins may approve /
--                reject (update) or delete.
-- Other users vet objects through saved queries (query_inspections), which never touch the catalog.
--
-- Re-runnable. Run in the Supabase SQL Editor. Uses public.is_admin() from profiles.sql.

-- 1. Drop every existing write policy on the two tables (their names aren't in the repo, so do it
--    by catalogue lookup). SELECT policies, and the INSERT policy on flags, are left alone.
do $$
declare p record;
begin
  for p in
    select policyname, tablename from pg_policies
    where schemaname = 'public'
      and (   (tablename = 'inspections' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL'))
           or (tablename = 'flags'       and cmd in ('UPDATE', 'DELETE')))
  loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
    raise notice 'dropped policy % on %', p.policyname, p.tablename;
  end loop;
  -- An ALL policy on flags would also cover filing (insert), so it isn't dropped automatically.
  for p in select policyname from pg_policies where schemaname = 'public' and tablename = 'flags' and cmd = 'ALL' loop
    raise warning 'flags has an ALL policy (%): it still lets its roles update flags; review by hand', p.policyname;
  end loop;
end $$;

alter table public.inspections enable row level security;
alter table public.flags       enable row level security;

-- 2. Reads. (An 'ALL' policy dropped above may have been what granted SELECT, so make sure a read
--    policy exists.)
drop policy if exists inspections_read_auth on public.inspections;
create policy inspections_read_auth on public.inspections for select to authenticated using (true);

drop policy if exists flags_read_admin on public.flags;
create policy flags_read_admin on public.flags for select to authenticated using (public.is_admin());

-- 3. Admin-only writes.
drop policy if exists inspections_write_admin on public.inspections;
create policy inspections_write_admin on public.inspections for insert to authenticated
  with check (public.is_admin());
drop policy if exists inspections_update_admin on public.inspections;
create policy inspections_update_admin on public.inspections for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists inspections_delete_admin on public.inspections;
create policy inspections_delete_admin on public.inspections for delete to authenticated
  using (public.is_admin());

drop policy if exists flags_update_admin on public.flags;
create policy flags_update_admin on public.flags for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists flags_delete_admin on public.flags;
create policy flags_delete_admin on public.flags for delete to authenticated
  using (public.is_admin());

-- 4. Check: should list only the policies created above (+ the untouched flags INSERT policy and
--    any other pre-existing SELECT policies).
select tablename, policyname, cmd, roles from pg_policies
where schemaname = 'public' and tablename in ('inspections', 'flags') order by 1, 3, 2;
