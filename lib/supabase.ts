import { createClient } from "@supabase/supabase-js";

// Supabase project backing the spurious-source flag queue. The anon key is PUBLIC by
// design — Row-Level Security on `public.flags` restricts anonymous users to INSERT only
// (they can file a flag but can't read or change the queue). Reading/triaging the queue
// requires an authenticated login (the /data/review page). See the flags table schema.
const SUPABASE_URL = "https://nutjfdfklbetjzbtulbv.supabase.co";
const SUPABASE_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im51dGpmZGZrbGJldGp6YnR1bGJ2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg5MDI0MDgsImV4cCI6MjEwNDQ3ODQwOH0.8y7qGdGnwdFhG559LoUCApykeLaf82FC2kQeWUUT-YQ";

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true },
});

export type FlagStatus = "pending" | "confirmed" | "dismissed" | "applied";
export type Flag = {
  id: string;
  field: string;
  obj_id: number;
  ra: number | null;
  dec: number | null;
  reason: string | null;
  status: FlagStatus;
  created_at: string;
  reviewed_at: string | null;
};

// Visual-inspection queue (public.inspections): the /data/inspect tool persists a
// keep/undecided/remove decision (+ optional notes) per (field, obj_id) here. RLS is
// authenticated-only for select/insert/update, so only signed-in inspectors touch it.
export type InspectDecision = "not_inspected" | "keep" | "undecided" | "remove";
export type Inspection = {
  id?: string;
  field: string;
  obj_id: number;
  ra: number | null;
  dec: number | null;
  version: string | null;
  z: number | null;
  decision: InspectDecision;
  notes: string | null;
  inspector: string | null;
  updated_at?: string;
};

// Saved queries + their inspection workspace (public.saved_queries / public.query_inspections).
// Separate from the global `inspections` table — decisions here NEVER touch the catalog `selected` flag.
// Since 2026-12-04 a query can be SHARED (public.query_members): the owner and every member read
// and edit ONE set of decisions/notes per query (latest edit wins; a trigger stamps who + when).
// Only the owner renames/deletes the query or manages members; admin can read everything.
export type SavedQuery = {
  id?: string;
  user_id?: string;
  name: string;
  fields: string[] | null;
  where_expr: string | null;
  obj_ids: Record<string, number[]> | null;   // snapshot {field:[ids]} matched at save time
  catalog_version: string;
  n_results: number | null;
  created_at?: string;
};
export type QueryInspection = {
  id?: string;
  user_id?: string;            // who first created the row (defaults to auth.uid())
  query_id: string;
  field: string;
  obj_id: number;
  decision: InspectDecision;   // keep/undecided/remove, shared by everyone on the query
  notes: string | null;
  updated_at?: string;         // last change (decision or notes) — set by trigger
  last_edited_by?: string | null;
  last_edited_email?: string | null;
  notes_edited_email?: string | null;   // last notes change (set by trigger)
  notes_updated_at?: string | null;
};
export type QueryMember = {
  query_id: string;
  user_id: string;
  email: string | null;          // the collaborator
  added_by?: string | null;
  added_by_email?: string | null; // the owner who shared it
  created_at?: string;
};
