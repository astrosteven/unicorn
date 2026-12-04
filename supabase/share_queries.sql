-- Shared saved queries + shared per-query decisions/notes + release-aware object labels (2026-12-04).
-- Run in Supabase -> SQL Editor BEFORE the matching site code is pushed. SAFE TO RE-RUN (idempotent).
-- Adds only: it never drops an existing policy, table or column, and never deletes rows.
--
-- 1. public.query_members        — who a saved query is shared with (owner manages; RPC share_query adds)
-- 2. public.saved_queries        — + members may READ a query shared with them
-- 3. public.query_inspections    — ONE shared set of decisions/notes per query: owner + members read/write;
--                                   trigger stamps last editor + time (row) and last notes editor + time
-- 4. public.object_labels        — + `version` (release the obj_id belongs to); key/admin insert
--
-- MIGRATION
--  * query_inspections: rows were per-user under RLS user_id = auth.uid(), but the site always upserted on
--    (query_id, field, obj_id) and only the owner could reach a query, so every existing row is already the
--    owner's single set for that query. They become the shared set unchanged; last_edited_* / notes_edited_*
--    are back-filled from the row's user_id (+ that user's email) and updated_at. No rows are merged or removed.
--  * object_labels: rows made before the v1.0 rollout (2026-12-02) carry v0.99 ids -> version = '0.99'
--    (the 2 existing rows; the site maps them through labels.json user_remap). Later rows without a version
--    are left NULL: the site treats NULL as the pre-2026-12-04 rule (an id of the release served now).

-- ---------------------------------------------------------------------------------------------------
-- helpers (SECURITY DEFINER: read the tables without RLS, so the policies below cannot recurse into
-- each other: saved_queries <-> query_members)
create or replace function public.is_query_owner(qid uuid) returns boolean
  language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.saved_queries where id = qid and user_id = auth.uid());
$$;

-- query_members is created before is_query_member so the function body validates.
create table if not exists public.query_members (
  query_id       uuid not null references public.saved_queries(id) on delete cascade,
  user_id        uuid not null references auth.users(id) on delete cascade,
  email          text,                         -- the collaborator (display; profiles is not readable by others)
  added_by       uuid default auth.uid(),
  added_by_email text,                         -- the owner who shared it (display)
  created_at     timestamptz not null default now(),
  primary key (query_id, user_id)
);
create index if not exists query_members_user_idx on public.query_members(user_id);
alter table public.query_members enable row level security;

create or replace function public.is_query_member(qid uuid) returns boolean
  language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.query_members where query_id = qid and user_id = auth.uid());
$$;
create or replace function public.can_access_query(qid uuid) returns boolean
  language sql security definer stable set search_path = public as $$
  select public.is_query_owner(qid) or public.is_query_member(qid);
$$;
-- is_admin() already exists (profiles.sql); re-declared identically so this file stands alone.
create or replace function public.is_admin() returns boolean
  language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.profiles where user_id = auth.uid() and role in ('admin'));
$$;
grant execute on function public.is_query_owner(uuid)   to authenticated;
grant execute on function public.is_query_member(uuid)  to authenticated;
grant execute on function public.can_access_query(uuid) to authenticated;
grant execute on function public.is_admin()             to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- 1. query_members policies. Rows are ADDED only through share_query() (needs the email -> account
--    lookup in auth.users, which clients cannot read), so there is no INSERT policy.
drop policy if exists query_members_read on public.query_members;
create policy query_members_read on public.query_members for select to authenticated
  using (user_id = auth.uid() or public.can_access_query(query_id) or public.is_admin());
-- The owner removes a collaborator; a collaborator may also leave (delete their own row).
drop policy if exists query_members_delete on public.query_members;
create policy query_members_delete on public.query_members for delete to authenticated
  using (public.is_query_owner(query_id) or user_id = auth.uid());
grant select, delete on public.query_members to authenticated;

-- share_query(qid, member_email): owner-only; the target must be an approved account (general/key/admin).
create or replace function public.share_query(qid uuid, member_email text) returns jsonb
  language plpgsql security definer set search_path = public as $$
declare
  v_uid   uuid;
  v_email text;
  v_role  text;
  v_me    text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if not public.is_query_owner(qid) then raise exception 'only the owner of this query can share it'; end if;
  select u.id, u.email into v_uid, v_email
    from auth.users u where lower(u.email) = lower(trim(member_email)) limit 1;
  if v_uid is null then raise exception 'no UNICORN account with email %', trim(member_email); end if;
  if v_uid = auth.uid() then raise exception 'that is your own account'; end if;
  select p.role into v_role from public.profiles p where p.user_id = v_uid;
  if coalesce(v_role, 'pending') not in ('general', 'key', 'admin') then
    raise exception 'account % is not approved yet (role %)', v_email, coalesce(v_role, 'none');
  end if;
  v_me := coalesce(auth.jwt() ->> 'email', (select email from auth.users where id = auth.uid()));
  insert into public.query_members (query_id, user_id, email, added_by, added_by_email)
    values (qid, v_uid, v_email, auth.uid(), v_me)
    on conflict (query_id, user_id) do update set email = excluded.email;
  return jsonb_build_object('user_id', v_uid, 'email', v_email);
end;
$$;
revoke all on function public.share_query(uuid, text) from public, anon;
grant execute on function public.share_query(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- 2. saved_queries: members may read a query shared with them. (Owner select/insert/update/delete and
--    the admin read policy already exist and are untouched: members cannot rename or delete.)
drop policy if exists saved_queries_member_read on public.saved_queries;
create policy saved_queries_member_read on public.saved_queries for select to authenticated
  using (public.is_query_member(id));
grant select, insert, update, delete on public.saved_queries to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- 3. query_inspections: one shared set per query.
alter table public.query_inspections add column if not exists last_edited_by     uuid;
alter table public.query_inspections add column if not exists last_edited_email  text;
alter table public.query_inspections add column if not exists notes_edited_by    uuid;
alter table public.query_inspections add column if not exists notes_edited_email text;
alter table public.query_inspections add column if not exists notes_updated_at   timestamptz;
alter table public.query_inspections add column if not exists updated_at         timestamptz default now();
-- The site no longer sends user_id (= who created the row) or, for a notes-only save, a decision.
alter table public.query_inspections alter column user_id  set default auth.uid();
alter table public.query_inspections alter column decision set default 'not_inspected';

-- The site upserts on (query_id, field, obj_id); make sure that key is unique (it must already be, or
-- those upserts would have failed). Creates an index only if no unique index on exactly those columns exists.
do $$
declare has_uq boolean;
begin
  select exists (
    select 1 from pg_index i
    where i.indrelid = 'public.query_inspections'::regclass and i.indisunique
      and (select array_agg(a.attname::text order by a.attname)
             from unnest(i.indkey) k join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k)
          = array['field', 'obj_id', 'query_id']
  ) into has_uq;
  if not has_uq then
    if exists (select 1 from public.query_inspections group by query_id, field, obj_id having count(*) > 1) then
      raise notice 'query_inspections has duplicate (query_id, field, obj_id) rows: unique index NOT created; resolve them first';
    else
      create unique index query_inspections_query_field_obj_key on public.query_inspections(query_id, field, obj_id);
    end if;
  end if;
end $$;

-- Who + when, stamped server-side (clients cannot fake another editor). A notes stamp only moves when the
-- notes text actually changes, so a decision click never claims someone else's notes.
create or replace function public.query_inspections_stamp() returns trigger
  language plpgsql set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_email text := auth.jwt() ->> 'email';
begin
  if tg_op = 'UPDATE' then
    new.user_id := old.user_id;                      -- creator never changes
    new.notes_edited_by    := old.notes_edited_by;   -- unless notes change (below)
    new.notes_edited_email := old.notes_edited_email;
    new.notes_updated_at   := old.notes_updated_at;
  end if;
  new.updated_at := now();
  if v_uid is not null then
    new.last_edited_by := v_uid;
    new.last_edited_email := v_email;
  end if;
  if (tg_op = 'INSERT' and new.notes is not null)
     or (tg_op = 'UPDATE' and new.notes is distinct from old.notes) then
    new.notes_updated_at := now();
    if v_uid is not null then
      new.notes_edited_by := v_uid;
      new.notes_edited_email := v_email;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists query_inspections_stamp on public.query_inspections;
create trigger query_inspections_stamp before insert or update on public.query_inspections
  for each row execute function public.query_inspections_stamp();

-- Owner OR member may read / add / change the query's rows (latest write wins). Delete stays owner-only
-- (existing policy; deleting the query cascades). These are PERMISSIVE policies, OR-ed with the existing
-- per-user and admin ones.
drop policy if exists query_inspections_shared_read on public.query_inspections;
create policy query_inspections_shared_read on public.query_inspections for select to authenticated
  using (public.can_access_query(query_id));
drop policy if exists query_inspections_shared_insert on public.query_inspections;
create policy query_inspections_shared_insert on public.query_inspections for insert to authenticated
  with check (public.can_access_query(query_id));
drop policy if exists query_inspections_shared_update on public.query_inspections;
create policy query_inspections_shared_update on public.query_inspections for update to authenticated
  using (public.can_access_query(query_id)) with check (public.can_access_query(query_id));
grant select, insert, update, delete on public.query_inspections to authenticated;

-- Migration back-fill (only rows never stamped): editor = the row's user (the query owner), time = updated_at.
-- The trigger is bypassed for this one statement so it neither re-stamps now() nor needs a session.
alter table public.query_inspections disable trigger query_inspections_stamp;
update public.query_inspections qi
   set last_edited_by     = qi.user_id,
       last_edited_email  = coalesce(p.email, u.email),
       notes_edited_by    = case when qi.notes is not null and qi.notes <> '' then qi.user_id end,
       notes_edited_email = case when qi.notes is not null and qi.notes <> '' then coalesce(p.email, u.email) end,
       notes_updated_at   = case when qi.notes is not null and qi.notes <> '' then qi.updated_at end
  from auth.users u
  left join public.profiles p on p.user_id = u.id
 where u.id = qi.user_id and qi.last_edited_by is null;
alter table public.query_inspections enable trigger query_inspections_stamp;

-- ---------------------------------------------------------------------------------------------------
-- 4. object_labels: record the release each obj_id belongs to (+ RA/Dec, already stored) so the site can
--    put the name on the same object in any other release (nearest within 0.5"), or drop it.
alter table public.object_labels add column if not exists version text;
update public.object_labels set version = '0.99'
 where version is null and created_at < '2026-12-02 00:00:00+00';

alter table public.object_labels enable row level security;
drop policy if exists object_labels_read on public.object_labels;
create policy object_labels_read on public.object_labels for select using (true);
create or replace function public.is_key_or_admin() returns boolean
  language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.profiles where user_id = auth.uid() and role in ('key','admin'));
$$;
grant execute on function public.is_key_or_admin() to authenticated;
drop policy if exists object_labels_insert on public.object_labels;
create policy object_labels_insert on public.object_labels
  for insert to authenticated with check (public.is_key_or_admin());
grant select on public.object_labels to anon, authenticated;
grant insert on public.object_labels to authenticated;
do $$
begin
  if exists (select 1 from pg_class where relkind = 'S' and relname = 'object_labels_id_seq') then
    grant usage, select on sequence public.object_labels_id_seq to authenticated;
  end if;
end $$;

-- PostgREST picks up new columns/functions on its own; if a call says "schema cache", run:
notify pgrst, 'reload schema';

-- Quick checks (read-only):
--   select * from public.query_members;
--   select query_id, field, obj_id, decision, last_edited_email, updated_at, notes_edited_email
--     from public.query_inspections order by updated_at desc limit 20;
--   select field, obj_id, name, version, created_at from public.object_labels;
