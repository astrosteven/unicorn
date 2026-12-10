// Access keys (supabase/access_keys.sql): what an approved account may see, on top of its role.
// Stored in public.profiles.access (text[]); set by an admin on /data/admin via set_access().
//
// NOTE: the site is a static export and its data files are public URLs, so these keys decide
// what the site SHOWS, not what can be downloaded. (Fine for now, per Steven 2026-12-09.)
import type { Role } from "@/lib/roles";

export type AccessKey = "jwst:all" | "jwst:legacy" | "jwst:lapis" | "roman";

export const ACCESS_KEYS: { key: AccessKey; label: string; side: "jwst" | "roman"; desc: string }[] = [
  { key: "jwst:all",    label: "JWST all", side: "jwst",  desc: "Every JWST collection, including future ones" },
  { key: "jwst:legacy", label: "Legacy",   side: "jwst",  desc: "The JWST fields live today" },
  { key: "jwst:lapis",  label: "LAPIS",    side: "jwst",  desc: "LAPIS fields (none on the site yet)" },
  { key: "roman",       label: "Roman",    side: "roman", desc: "The whole Roman side (every field in the Roman field manifest)" },
];

// What an approved account gets if its row has no keys column yet (SQL not run) — the same as
// the column default: today's fields.
export const DEFAULT_ACCESS: AccessKey[] = ["jwst:legacy"];

// JWST collections. Every field on the site today is "legacy". When the first LAPIS field is
// added: list it in FIELD_COLLECTION, add "lapis" to LIVE_COLLECTIONS, and filter field lists
// (Search / Explore / Catalogs / Fields / Inspect dropdowns) with fieldAllowed().
export type Collection = "legacy" | "lapis";
const FIELD_COLLECTION: Record<string, Collection> = {};      // field name → collection; default legacy
const LIVE_COLLECTIONS: Collection[] = ["legacy"];            // collections that have fields on the site

export function fieldCollection(field: string): Collection {
  return FIELD_COLLECTION[field] ?? "legacy";
}

function approved(role: Role | null): boolean {
  return role === "general" || role === "key" || role === "admin";
}

export function hasCollection(c: Collection, access: string[] | null, role: Role | null): boolean {
  if (role === "admin") return true;
  if (!approved(role) || !access) return false;
  return access.includes("jwst:all") || access.includes(`jwst:${c}`);
}

export function fieldAllowed(field: string, access: string[] | null, role: Role | null): boolean {
  return hasCollection(fieldCollection(field), access, role);
}

// Any JWST content to show? (A LAPIS-only account sees no JWST pages until LAPIS has fields.)
export function canJwst(access: string[] | null, role: Role | null): boolean {
  return LIVE_COLLECTIONS.some(c => hasCollection(c, access, role));
}

export function canRoman(access: string[] | null, role: Role | null): boolean {
  if (role === "admin") return true;
  return approved(role) && !!access?.includes("roman");
}
