#!/bin/sh
# Runs at container start (nginx image executes /docker-entrypoint.d/*.sh before
# starting nginx). Fills the operator's legal notice into /impressum/ (KOF-659).
# Who runs a site and where they live is deployment data, not part of the
# public source, so the image ships a placeholder and the deployment mounts
# its own notice:
#
#   KOFEM_IMPRESSUM unset/empty — the page keeps its placeholder, which says
#                                 the operator has published no legal notice
#                                 (a self-hosted copy).
#   KOFEM_IMPRESSUM=<path>      — the HTML fragment at <path> replaces the
#                                 placeholder, e.g. with
#                                 -v ./impressum.html:/etc/kofem/impressum.html:ro
#                                 -e KOFEM_IMPRESSUM=/etc/kofem/impressum.html
#
# A path that is not a readable, non-empty file stops the container: a lost
# mount must not publish the placeholder on a site that has a notice. Docker
# turns a bind mount whose source is missing into an empty directory, which
# is refused the same way.
#
# The fragment is the operator's own content and is inserted as is.
#
# The first argument overrides the served root, for the unit test
# (web/tests/unit/impressum-entrypoint.test.mjs); nginx passes none.
set -eu

ROOT="${1:-/usr/share/nginx/html}"
PAGE="$ROOT/impressum/index.html"
NOTICE="${KOFEM_IMPRESSUM:-}"
BEGIN='<!-- kofem-impressum -->'
END='<!-- /kofem-impressum -->'

fail() {
  echo "[kofem] $1" >&2
  exit 1
}

if [ -z "$NOTICE" ]; then
  echo "[kofem] KOFEM_IMPRESSUM not set — the Impressum says no legal notice is published."
  exit 0
fi

[ -f "$NOTICE" ] || fail "KOFEM_IMPRESSUM='$NOTICE' is not a file (is it mounted?)."
[ -r "$NOTICE" ] || fail "KOFEM_IMPRESSUM='$NOTICE' is not readable."
grep -q '[^[:space:]]' "$NOTICE" || fail "KOFEM_IMPRESSUM='$NOTICE' is empty."
[ -f "$PAGE" ] || fail "$PAGE is missing from the image."
for marker in "$BEGIN" "$END"; do
  grep -q "^[[:space:]]*${marker}[[:space:]]*\$" "$PAGE" ||
    fail "$PAGE has no '$marker' line to fill."
done

# awk reads the notice with getline, so its text is never parsed as a sed or
# awk expression: &, \, / and $ arrive as written.
TMP="$PAGE.tmp"
awk -v notice="$NOTICE" -v begin="$BEGIN" -v end="$END" '
  function trim(s) { gsub(/^[ \t]+|[ \t\r]+$/, "", s); return s }
  trim($0) == begin { while ((getline line < notice) > 0) print line; skip = 1; next }
  trim($0) == end { skip = 0; next }
  !skip { print }
' "$PAGE" > "$TMP"
mv "$TMP" "$PAGE"

echo "[kofem] Impressum filled from $NOTICE."
