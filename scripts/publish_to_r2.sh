#!/usr/bin/env bash
# publish_to_r2.sh — mirror the UNICORN per-object CARD files (and optionally the fitsgl cutout
# tiles) to Cloudflare R2, so the website serves them from R2's CDN instead of slow Corral/TACC.
# The destination keys mirror the Corral URL layout EXACTLY, so the site only needs R2_BASE set
# (app/data/_card/objectCard.tsx) — no path logic changes. Re-run any time to re-sync after a
# catalog/webprep update (rclone uploads only changed files).
#
# ── One-time setup ─────────────────────────────────────────────────────────
#   1. Install rclone (brew install rclone).
#   2. Create an R2 bucket + an S3 API token in the Cloudflare dashboard (R2 → Manage API Tokens),
#      and give the bucket a public custom domain (or enable the r2.dev URL).
#   3. Configure the rclone remote (secrets live in ~/.config/rclone/rclone.conf, NEVER in chat/repo):
#        rclone config create r2 s3 provider=Cloudflare \
#          access_key_id=<ACCESS_KEY_ID> secret_access_key=<SECRET_ACCESS_KEY> \
#          endpoint=https://<ACCOUNT_ID>.r2.cloudflarestorage.com acl=private
#   4. Set R2_BASE in objectCard.tsx to  https://<your-public-domain>/Catalogs  and deploy.
#
# ── Usage ──────────────────────────────────────────────────────────────────
#   ./publish_to_r2.sh cards                  # Scope A: every field's web/cards  (~30 GB)
#   ./publish_to_r2.sh cards CEERS GOODS-S    # just these fields
#   ./publish_to_r2.sh fitsgl                 # Scope B add-on: fitsgl tiles      (~133 GB)
#   ./publish_to_r2.sh all                    # cards + fitsgl, all fields
#   DRYRUN=1 ./publish_to_r2.sh cards         # show what WOULD transfer; upload nothing
#   SOURCE=corral ./publish_to_r2.sh cards    # copy from Corral's public HTTPS tree instead of
#                                             # local disk (= exactly what the site serves now;
#                                             # works for every field, slower: pulls from TACC)
#   SOURCE=corral ./publish_to_r2.sh all NEP  # a Roman field (Roman fields: SOURCE=corral only)
#
# ── Roman (2026-12-09) ─────────────────────────────────────────────────────
#   Roman fields mirror Corral's unicorn/Roman/ tree under the R2 key prefix Roman/ (same layout):
#     cards   Roman/Catalogs/<DIR>/Merged/v<ver>/web/cards/   fitsgl  Roman/fitsgl/<prefix>/
#   The unicorn-r2 Worker serves Roman/ keys. Field names (NEP, …) are accepted in the FIELD filter.
#
# ── Per-machine config (override via env) ──────────────────────────────────
#   R2_REMOTE   rclone remote name                (default: r2)
#   R2_BUCKET   R2 bucket name                    (default: unicorn-web)
#   SOURCE      local | corral                    (default: local)
#   CORRAL_HOST Corral web host for SOURCE=corral (default: https://web.corral.tacc.utexas.edu)
#   PRUNE       1 = also delete R2 keys absent from the source (default 0: add/update only)
#   MAX_DELETE  refuse to delete more than this many R2 files per rclone call (default: unlimited;
#               the scheduled GitHub Action sets it, so a bad Corral listing can't wipe the mirror)
#   SRC_ROOTS   space-sep roots holding each field's <…>/Results/web/cards
#               (default: Adonalsium's catalog roots — EDIT to match this machine)
#   FITSGL_ROOT fitsgl tile tree: <FITSGL_ROOT>/<prefix>/…
#   ROMAN_RELEASES  Roman releases to mirror (default: every v* dir under Corral Roman/Catalogs/<DIR>/Merged/)
#   RELEASES    catalog releases to mirror for SOURCE=corral cards (default: "v0.99 v0.999 v1.0").
#               v0.99 cards live at the original flat Legacy/<DIR>/web/cards; every later release
#               at Legacy/<DIR>/v<ver>/web/cards (2026-12-02). A release a field doesn't have yet
#               (no cards manifest on Corral) is skipped, not an error.
set -euo pipefail

R2_REMOTE="${R2_REMOTE:-r2}"
R2_BUCKET="${R2_BUCKET:-unicorn-web}"
SRC_ROOTS="${SRC_ROOTS:-$HOME/Research/UNICORN /Volumes/Braize/UNICORN /Volumes/Nalthis/UNICORN /Volumes/Threnody/UNICORN}"
FITSGL_ROOT="${FITSGL_ROOT:-$HOME/Research/UNICORN/WebFiles/fitsgl_rebuild}"
SOURCE="${SOURCE:-local}"
RELEASES="${RELEASES:-v0.99 v0.999 v1.0}"
rel_sub() { [ "$1" = "v0.99" ] && echo "" || echo "/$1"; }   # release → path segment after Legacy/<DIR>
CORRAL_HOST="${CORRAL_HOST:-https://web.corral.tacc.utexas.edu}"
case "$SOURCE" in local|corral) ;; *) echo "SOURCE must be 'local' or 'corral' (got '$SOURCE')"; exit 2;; esac

# prefix → Corral catalog dir (fieldCatDir) and canonical field name (from SEARCH_FIELDS).
# (case lookups, not associative arrays, so this also runs on macOS's stock bash 3.2.)
ALL_PREFIXES="ceers goodss goodsn a2744 ngdeep egs primercosmos primeruds cosmos"
pfx_to_dir() { case "$1" in
  ceers) echo CEERS;; goodss) echo GOODSS;; goodsn) echo GOODSN;; a2744) echo A2744;;
  ngdeep) echo NGDEEP;; egs) echo EGS;; primercosmos) echo PRIMER-COSMOS;;
  primeruds) echo PRIMER-UDS;; cosmos) echo COSMOS;; *) echo "";; esac; }
# Roman fields (Corral unicorn/Roman/…): read from the Roman field manifest the Roman publish commits
# (public/searchindex/roman_fields.json; override with ROMAN_MANIFEST=<path>). Lines "prefix dir field".
ROMAN_MANIFEST="${ROMAN_MANIFEST:-$(cd "$(dirname "$0")/.." && pwd)/public/searchindex/roman_fields.json}"
ROMAN_TABLE=""
if [ -f "$ROMAN_MANIFEST" ]; then
  ROMAN_TABLE=$(python3 -c '
import json, re, sys
for f in json.load(open(sys.argv[1])).get("fields", []):
    if f.get("status", "live") != "live": continue
    m = re.search(r"/Roman/Catalogs/([^/]+)/", f.get("corral", {}).get("catalog", ""))
    print(f["prefix"], m.group(1) if m else f["field"], f["field"])
' "$ROMAN_MANIFEST")
  # fitsgl dirs per field, one per release (schema 2 "releases"; e.g. a3128 + a3128_v0.2). Lines "field dir".
  ROMAN_FITSGL_TABLE=$(python3 -c '
import json, re, sys
for f in json.load(open(sys.argv[1])).get("fields", []):
    if f.get("status", "live") != "live": continue
    seen = set()
    for r in [f] + list(f.get("releases") or []):
        m = re.search(r"/Roman/fitsgl/([^/]+)/fitsgl\.json", (r.get("corral") or {}).get("fitsgl", ""))
        d = m.group(1) if m else f["prefix"]
        if d not in seen: seen.add(d); print(f["field"], d)
' "$ROMAN_MANIFEST")
fi
roman_fitsgl_dirs() { echo "${ROMAN_FITSGL_TABLE:-}" | awk -v f="$1" '$1==f{print $2}'; }
ROMAN_PREFIXES=$(echo "$ROMAN_TABLE" | awk 'NF{print $1}' | tr '\n' ' ')
roman_pfx_to_dir()   { echo "$ROMAN_TABLE" | awk -v p="$1" '$1==p{print $2}'; }
roman_pfx_to_field() { echo "$ROMAN_TABLE" | awk -v p="$1" '$1==p{print $3}'; }

pfx_to_field() { case "$1" in
  ceers) echo CEERS;; goodss) echo GOODS-S;; goodsn) echo GOODS-N;; a2744) echo A2744;;
  ngdeep) echo NGDEEP;; egs) echo EGS;; primercosmos) echo PRIMER-COSMOS;;
  primeruds) echo PRIMER-UDS;; cosmos) echo COSMOS;; *) echo "";; esac; }

RCLONE=(rclone --transfers 16 --checkers 32 --fast-list --s3-chunk-size 64M
        --s3-upload-concurrency 8 --stats 10s --stats-one-line
        --s3-no-check-bucket)   # bucket-scoped token can't CreateBucket → 403 without this
[ "${DRYRUN:-0}" = "1" ] && RCLONE+=(--dry-run)
[ -t 1 ] && RCLONE+=(--progress)                  # live bar in a terminal only (not CI logs)
[ -n "${MAX_DELETE:-}" ] && RCLONE+=(--max-delete "$MAX_DELETE")
# SOURCE=corral reads Corral's Apache autoindex via rclone's on-the-fly http backend
# (":http:/<path>" with --http-url); Corral paths mirror the R2 keys under /unicorn/.
[ "$SOURCE" = "corral" ] && RCLONE+=(--http-url "$CORRAL_HOST")

# r2sync SRC DST — data files first (copy), then the JSON indexes (cards manifest/idx,
# fitsgl.json, per-band manifest.json), so a reader never sees a NEW index that points into
# OLD .bin/.fits.fz bytes mid-upload. NEVER deletes from R2 unless PRUNE=1: a slow/flaky Corral
# listing makes rclone's http backend silently omit files, and a sync then deleted the R2 copy
# (Dec 2026: 119 card files lost across A2744/GOODS-N/PRIMER-UDS). Prune by hand, deliberately.
r2sync() {
  "${RCLONE[@]}" copy "$1" "$2" --exclude '*.json' --exclude '*.json.gz' || return 1
  if [ "${PRUNE:-0}" = "1" ]; then "${RCLONE[@]}" sync "$1" "$2"
  else "${RCLONE[@]}" copy "$1" "$2"; fi
}

# retry3 CMD… — Corral's network blips (TLS handshake timeout, connection reset) outlast rclone's
# own quick retries; re-run the whole step up to 3× a minute apart before calling it a failure.
retry3() {
  local i
  for i in 1 2 3; do
    "$@" && return 0
    [ "$i" -lt 3 ] && { echo "  .. attempt $i failed; retrying in ${RETRY_SLEEP:-60}s: ${*: -1}"; sleep "${RETRY_SLEEP:-60}"; }
  done
  return 1
}

want_field() {   # $1=field ; no filter args ⇒ all
  [ ${#WANT[@]} -eq 0 ] && return 0
  for f in "${WANT[@]}"; do [ "$f" = "$1" ] && return 0; [ "$f" = "all" ] && return 0; done
  return 1
}

sync_cards_corral() {
  echo "── Scope A (from Corral): $CORRAL_HOST/unicorn/Catalogs/Legacy/<FIELD>[/v<ver>]/web/cards → r2://${R2_BUCKET}/…  (releases: $RELEASES) ──"
  local pfx d fld rel sub fail=0
  for pfx in $ALL_PREFIXES; do
    d=$(pfx_to_dir "$pfx"); fld=$(pfx_to_field "$pfx")
    want_field "$fld" || continue
    for rel in $RELEASES; do
      sub=$(rel_sub "$rel")
      # skip a release this field doesn't have on Corral yet (no manifest) instead of failing the run
      if ! curl -fsSI --retry 3 --retry-all-errors --retry-delay 20 --max-time 120 -o /dev/null \
           "$CORRAL_HOST/unicorn/Catalogs/Legacy/${d}${sub}/web/cards/${pfx}_cards.manifest.json"; then
        echo "  [$fld $rel]  no cards manifest on Corral — skipped"; continue
      fi
      echo "  [$fld $rel]  corral:Legacy/${d}${sub}/web/cards"
      retry3 r2sync ":http:/unicorn/Catalogs/Legacy/${d}${sub}/web/cards" \
        "${R2_REMOTE}:${R2_BUCKET}/Catalogs/Legacy/${d}${sub}/web/cards" || fail=1
    done
  done
  # Roman: unicorn/Roman/Catalogs/<DIR>/Merged/v<ver>/web/cards → R2 Roman/Catalogs/… (same keys).
  # Releases = every v* dir under Merged/ on Corral (autoindexed), unless ROMAN_RELEASES is set.
  local rels kp
  for pfx in $ROMAN_PREFIXES; do
    d=$(roman_pfx_to_dir "$pfx"); fld=$(roman_pfx_to_field "$pfx")
    want_field "$fld" || continue
    rels="${ROMAN_RELEASES:-$("${RCLONE[@]}" lsf --dirs-only ":http:/unicorn/Roman/Catalogs/${d}/Merged/" 2>/dev/null | tr -d / | grep '^v' || true)}"
    [ -n "$rels" ] || { echo "  [$fld]  no releases under Corral Roman/Catalogs/${d}/Merged/ — skipped"; continue; }
    for rel in $rels; do
      kp="Roman/Catalogs/${d}/Merged/${rel}/web/cards"
      if ! curl -fsSI --retry 3 --retry-all-errors --retry-delay 20 --max-time 120 -o /dev/null \
           "$CORRAL_HOST/unicorn/${kp}/${pfx}_cards.manifest.json"; then
        echo "  [$fld $rel]  no cards manifest on Corral — skipped"; continue
      fi
      echo "  [$fld $rel]  corral:$kp"
      retry3 r2sync ":http:/unicorn/${kp}" "${R2_REMOTE}:${R2_BUCKET}/${kp}" || fail=1
    done
  done
  [ "$fail" = 0 ] || { echo "  !! some card syncs failed (see above)"; exit 1; }
}

# Pass 1: discover local web/cards dirs → lines "DIR<TAB>FIELD<TAB>path" (nothing uploaded yet).
discover_local_cards() {
  local root cdir bin cand pfx d fld ver
  for root in $SRC_ROOTS; do
    [ -d "$root" ] || continue
    # prune backup / comparison trees (e.g. v0991_prenoise_backup/, code_backups/, v099_compare/)
    # so a stale copy is never synced onto the live field's R2 keys
    while IFS= read -r cdir; do
      # derive the field prefix from a packed-card filename in this dir (glob, not find|head —
      # a pipe here races SIGPIPE against `pipefail` and silently kills the loop)
      bin=""
      for cand in "$cdir"/*_cards.manifest.json "$cdir"/*_cards_*.bin; do
        [ -e "$cand" ] && { bin="$cand"; break; }
      done
      [ -n "$bin" ] || continue
      pfx=$(basename "$bin"); pfx=${pfx%%_cards*}
      d=$(pfx_to_dir "$pfx"); fld=$(pfx_to_field "$pfx")
      [ -n "$d" ] || { echo "  ?? unknown prefix '$pfx' in $cdir — skipping" >&2; continue; }
      want_field "$fld" || continue
      # release of these cards = version in the sibling <prefix>_search_v<ver>.json[.gz] that
      # webprep wrote next to them; v0.99 → flat Legacy/<DIR>, later → Legacy/<DIR>/v<ver>
      ver=""
      for cand in "$cdir"/../"${pfx}"_search_v*.json.gz "$cdir"/../"${pfx}"_search_v*.json; do
        [ -e "$cand" ] && { ver=$(basename "$cand"); ver=${ver#"${pfx}"_search_v}; ver=${ver%%.json*}; break; }
      done
      [ -n "$ver" ] || { echo "  ?? no ${pfx}_search_v*.json next to $cdir — release unknown, skipping" >&2; continue; }
      printf '%s\t%s\t%s\n' "${d}$(rel_sub "v$ver")" "$fld v$ver" "$cdir"
    done < <(find "$root" -type d \( -iname '*backup*' -o -iname '*_compare' \) -prune \
               -o -type d -path "*/Results/web/cards" -print 2>/dev/null)
  done
}

sync_cards() {
  [ "$SOURCE" = "corral" ] && { sync_cards_corral; return; }
  echo "── Scope A: web/cards → r2://${R2_BUCKET}/Catalogs/Legacy/<FIELD>[/v<ver>]/web/cards ──"
  echo "   (Roman fields are mirrored with SOURCE=corral only)"
  local plan dups d fld cdir
  plan=$(discover_local_cards)
  [ -n "$plan" ] || { echo "  !! no web/cards dirs found under: $SRC_ROOTS"; echo "     set SRC_ROOTS for this machine (or SOURCE=corral)."; exit 1; }
  # two local dirs → same R2 key would overwrite each other (last one wins): refuse BEFORE uploading
  dups=$(printf '%s\n' "$plan" | cut -f1 | sort | uniq -d)
  if [ -n "$dups" ]; then
    echo "  !! more than one local web/cards dir maps to the same R2 key — nothing uploaded:"
    for d in $dups; do printf '%s\n' "$plan" | awk -F'\t' -v d="$d" '$1==d {print "       " $2 ": " $3}'; done
    echo "     narrow SRC_ROOTS (or move/rename the stale copy)."
    exit 1
  fi
  while IFS=$'\t' read -r d fld cdir; do
    echo "  [$fld]  $cdir  →  Legacy/${d}/web/cards"
    r2sync "$cdir" "${R2_REMOTE}:${R2_BUCKET}/Catalogs/Legacy/${d}/web/cards"
  done <<< "$plan"
}

# fitsgl_corral_one FIELD KEYPATH — KEYPATH is the same under Corral /unicorn/ and in R2
# (fitsgl/<pfx> or Roman/fitsgl/<pfx>). Band dirs come from fitsgl.json; fitsgl.json goes LAST.
fitsgl_corral_one() {
  local fld="$1" kp="$2" cfg dirs b fail=0
  echo "  [$fld]  corral:$kp"
  if ! cfg=$(curl -fsS --retry 5 --retry-all-errors --retry-delay 20 --max-time 300 "$CORRAL_HOST/unicorn/$kp/fitsgl.json"); then
    echo "  !! [$fld] could not fetch fitsgl.json — skipping field"; return 1
  fi
  if ! dirs=$(printf '%s' "$cfg" | python3 -c 'import json,sys
for d in sorted({t.split("/")[0] for b in json.load(sys.stdin)["dataset"]["bands"] for t in b["tiles"] if t.count("/")==1 and "://" not in t}): print(d)') \
     || [ -z "$dirs" ]; then
    echo "  !! [$fld] no band dirs parsed from fitsgl.json — skipping field"; return 1
  fi
  for b in $dirs; do
    retry3 r2sync ":http:/unicorn/${kp}/${b}" "${R2_REMOTE}:${R2_BUCKET}/${kp}/${b}" || fail=1
  done
  # only publish the config if every band made it (an R2 fitsgl.json means "this field is complete")
  [ "$fail" = 0 ] || return 1
  retry3 "${RCLONE[@]}" copyto ":http:/unicorn/${kp}/fitsgl.json" "${R2_REMOTE}:${R2_BUCKET}/${kp}/fitsgl.json"
}

sync_fitsgl() {
  echo "── Scope B: fitsgl tiles → r2://${R2_BUCKET}/fitsgl/<prefix>  (source: $SOURCE) ──"
  if [ "$SOURCE" = "corral" ]; then
    # Each Corral fitsgl/<prefix>/ dir holds an index.html (standalone viewer), so Apache serves
    # that instead of an autoindex and rclone would see an EMPTY dir. So: read the band dirs
    # from fitsgl.json, sync each <band>/ (those DO autoindex), then upload fitsgl.json last.
    local pfx fld fail=0
    for pfx in $ALL_PREFIXES; do
      fld=$(pfx_to_field "$pfx"); want_field "$fld" || continue
      fitsgl_corral_one "$fld" "fitsgl/$pfx" || fail=1
    done
    for pfx in $ROMAN_PREFIXES; do     # Roman: Corral unicorn/Roman/fitsgl/<pfx> → R2 Roman/fitsgl/<pfx>
      fld=$(roman_pfx_to_field "$pfx"); want_field "$fld" || continue
      for fd in $(roman_fitsgl_dirs "$fld"); do   # one fitsgl dir per release
        fitsgl_corral_one "$fld" "Roman/fitsgl/$fd" || fail=1
      done
    done
    [ "$fail" = 0 ] || { echo "  !! some fitsgl fields/bands failed (see above)"; exit 1; }
    return
  fi
  [ -d "$FITSGL_ROOT" ] || { echo "  !! FITSGL_ROOT not found: $FITSGL_ROOT"; exit 1; }
  for pfx in $ALL_PREFIXES; do
    local src="$FITSGL_ROOT/$pfx"
    [ -d "$src" ] || continue
    local fld; fld=$(pfx_to_field "$pfx")
    want_field "$fld" || continue
    echo "  [$fld]  $src"
    r2sync "$src" "${R2_REMOTE}:${R2_BUCKET}/fitsgl/${pfx}"
  done
}

MODE="${1:-}"; shift || true
WANT=("$@")
case "$MODE" in
  cards)  sync_cards ;;
  fitsgl) sync_fitsgl ;;
  all)    sync_cards; sync_fitsgl ;;
  *) echo "usage: $0 {cards|fitsgl|all} [FIELD ...]   (e.g. $0 cards CEERS GOODS-S)"; exit 2 ;;
esac
echo "done.${DRYRUN:+  (dry-run — nothing uploaded)}"
