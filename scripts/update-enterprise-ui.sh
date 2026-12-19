#!/usr/bin/env bash
# Rebuild the vendored @enterprise-ui/react tarball from a local ENTERPRISE-UI checkout.
#
# A read-only up-to-date check runs FIRST: if vendor/ already holds a tarball built from
# the checkout's current clean commit (and the tarball itself is unmodified), the script
# exits without running npm ci, building, packing, copying or reinstalling. It also warns
# when the checkout is behind its upstream, so "up to date" really means the latest code.
# Provenance (commit + tarball hash) is recorded in vendor/.enterprise-ui-build.
#
# Usage: scripts/update-enterprise-ui.sh [path-to-ENTERPRISE-UI]   (default: ../ENTERPRISE-UI)
set -euo pipefail
src="${1:-../ENTERPRISE-UI}"
here="$(cd "$(dirname "$0")/.." && pwd)"
marker="$here/vendor/.enterprise-ui-build"

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

[ -d "$src" ] || { echo "error: ENTERPRISE-UI checkout not found at '$src'" >&2; exit 1; }

# --- Up-to-date check (read-only; runs before any modification) --------------------
src_head=""
if git -C "$src" rev-parse --verify HEAD >/dev/null 2>&1; then
  src_head="$(git -C "$src" rev-parse HEAD)"
fi

# Best effort: how far is the checkout behind its upstream? (fetch may fail offline)
behind=0
if [ -n "$src_head" ] && git -C "$src" rev-parse --verify '@{u}' >/dev/null 2>&1; then
  git -C "$src" fetch --quiet 2>/dev/null || true
  behind="$(git -C "$src" rev-list --count 'HEAD..@{u}' 2>/dev/null || echo 0)"
fi

# Working-tree changes, ignoring the pack artifact the script itself leaves in $src.
dirty="$(git -C "$src" status --porcelain 2>/dev/null \
  | grep -Ev '^\?\? enterprise-ui-react-[0-9][^ ]*\.tgz$' || true)"

if [ -n "$src_head" ] && [ -f "$marker" ] && [ -z "$dirty" ]; then
  built_head="$(sed -n 's/^head=//p' "$marker")"
  built_sha="$(sed -n 's/^tarball_sha256=//p' "$marker")"
  set -- "$here"/vendor/enterprise-ui-react-*.tgz
  if [ "$#" -eq 1 ] && [ -f "$1" ] && [ -n "$built_sha" ] \
     && [ "$built_head" = "$src_head" ] && [ "$(sha256 "$1")" = "$built_sha" ]; then
    if [ "$behind" -gt 0 ]; then
      echo "warning: checkout is $behind commit(s) behind its upstream — pull first to build the newest code." >&2
    fi
    echo "already up to date: vendored tarball matches checkout HEAD ${src_head:0:10} (clean tree) — nothing to do."
    exit 0
  fi
fi
# ---------------------------------------------------------------------------------

(cd "$src" && npm ci && npm run build:lib && rm -f enterprise-ui-react-*.tgz && npm pack --silent)
cp "$src"/enterprise-ui-react-*.tgz "$here/vendor/"

# package-lock.json pins the integrity of the vendored tarball, so the stale entry must
# be cleared before reinstalling or npm rejects the freshly packed file (EINTEGRITY).
(cd "$here" && node -e '
  const fs = require("fs");
  const p = "package-lock.json";
  const lock = JSON.parse(fs.readFileSync(p, "utf8"));
  let n = 0;
  for (const k of Object.keys(lock.packages || {})) {
    if (k.endsWith("node_modules/@enterprise-ui/react")) { delete lock.packages[k]; n++; }
  }
  if (n) fs.writeFileSync(p, JSON.stringify(lock, null, 2) + "\n");
  console.log(`lock: cleared ${n} @enterprise-ui/react entr${n === 1 ? "y" : "ies"} for re-hash`);
')

(cd "$here" && npm install)

# Record provenance so the next run can skip the rebuild.
set -- "$here"/vendor/enterprise-ui-react-*.tgz
if [ "$#" -eq 1 ] && [ -f "$1" ]; then
  printf 'head=%s\ntarball_sha256=%s\n' "$src_head" "$(sha256 "$1")" >"$marker"
  echo "vendored $(basename "$1") built from ${src_head:-unknown}; recorded in $marker"
else
  echo "warning: expected exactly one vendored tarball, found $# — not writing $marker" >&2
fi
