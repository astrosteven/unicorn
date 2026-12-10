#!/usr/bin/env bash
# build_spam.sh — build the public SPAM site (astrosteven.github.io/spam) as a SPAM-mode build of
# this repo (Steven, 2026-12-03). Output: ./out-spam/ (static export, basePath /spam).
#
# SPAM = CEERS only; pages Home, Catalogs ("Download"), Explore, Search ("Query"); public (no login,
# no login-only tools); no NIRSpec/JWST footprints, no click-photometry; v0.99/v1.0 release menu
# reading unicorn/spam/v<ver>/ on Corral (cards from R2's CEERS keys first). The code switches live
# in lib/site.ts (NEXT_PUBLIC_SITE=spam); this script only strips what SPAM must not ship.
#
#   scripts/build_spam.sh             # safe: builds in a temporary copy, leaves this tree untouched
#   scripts/build_spam.sh --in-place  # CI only: strips + builds THIS checkout (destructive)
#
# Used by astrosteven/spam's .github/workflows/deploy.yml, which checks out this repo and runs it.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if [ "${1:-}" != "--in-place" ]; then
  TMP="$(mktemp -d)"
  echo "── copying repo to $TMP (node_modules, .git, out* excluded) ──"
  rsync -a --exclude node_modules --exclude .git --exclude '/out' --exclude '/out-spam' --exclude .next "$ROOT/" "$TMP/"
  (cd "$TMP" && npm ci --no-audit --no-fund >/dev/null && bash scripts/build_spam.sh --in-place)
  rm -rf "$ROOT/out-spam" && mv "$TMP/out-spam" "$ROOT/out-spam" && rm -rf "$TMP"
  echo "done: $ROOT/out-spam"
  exit 0
fi

cd "$ROOT"
echo "── SPAM mode: stripping UNICORN-only routes, data and assets ──"
# Routes SPAM does not have (login + every login-only tool, the UNICORN overview/fields/guide).
# (app/data/inspect/LiveStampMontage.tsx stays: the object card uses it; only the route goes.)
rm -rf app/roman app/login app/data/queries app/data/review app/data/admin app/data/fields app/data/readme
rm -f  app/data/inspect/page.tsx app/data/page.tsx
# Search indexes: CEERS only (plus the shared name labels, filtered to CEERS in code).
find public/searchindex -type f ! -name 'ceers_*' ! -name 'labels.json' -delete
# lib/romanFields imports the Roman field manifest at build time; SPAM has no Roman side → empty manifest.
echo '{"schema":1,"fields":[]}' > public/searchindex/roman_fields.json
# NIRSpec/JWST planning data (footprints are off) and the UNICORN notebook.
rm -rf public/nirspec public/unicorn_example.ipynb
# SPAM theme + assets.
cp app/globals-spam.css app/globals.css
cp public/spam-assets/logo.png public/logo.png
cp public/spam-assets/spam_example.ipynb public/spam_example.ipynb
rm -rf public/spam-assets

echo "── next build (NEXT_PUBLIC_SITE=spam, basePath /spam) ──"
NEXT_PUBLIC_SITE=spam npx next build

# Old SPAM URLs (/spam/catalogs, /spam/map, /spam/search) → the shared pages under /data/,
# keeping any ?query and #hash (e.g. shared Explore/Search links).
for r in catalogs map search; do
  cat > "out/$r.html" <<EOF
<!doctype html><meta charset="utf-8"><title>SPAM</title>
<meta name="robots" content="noindex">
<script>location.replace("/spam/data/$r" + location.search + location.hash)</script>
<a href="/spam/data/$r">Continue to /spam/data/$r</a>
EOF
done
rm -rf out-spam && mv out out-spam
echo "SPAM build: $(find out-spam -type f | wc -l | tr -d ' ') files in out-spam/"
