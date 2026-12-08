-- 2026-12-08: user-defined per-object weight on a saved query (e.g. MSA mask-prep priority).
-- Shared like decisions/notes (owner + members read/write via the existing query_inspections policies;
-- the stamp trigger records who/when). Re-runnable, additive. Run in the Supabase SQL editor.
alter table public.query_inspections add column if not exists weight double precision;
