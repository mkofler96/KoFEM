#!/bin/sh
# Runs at container start (nginx image executes /docker-entrypoint.d/*.sh before
# starting nginx). Fills in the operator's part of the legal pages (KOF-659):
# the whole of /impressum/ and the contact section of /privacy/. Who runs a
# site and how to reach them is deployment data, not part of the public
# source, so the image ships placeholders and the deployment mounts its own:
#
#   KOFEM_LEGAL unset/empty — both pages keep their placeholders, which say
#                             the copy is run by someone other than the KoFEM
#                             project (a self-hosted copy).
#   KOFEM_LEGAL=<folder>    — <folder>/impressum.html and <folder>/privacy.html,
#                             HTML fragments, replace the placeholders, e.g. with
#                             -v ./legal:/etc/kofem/legal:ro
#                             -e KOFEM_LEGAL=/etc/kofem/legal
#
# A folder without both as readable, non-empty files stops the container
# before any page is changed: a lost mount must not publish a placeholder on
# a site that has a notice. Docker turns a bind mount whose source is missing
# into an empty directory, which is refused the same way.
#
# The fragments are the operator's own content and are inserted as is.
#
# The first argument overrides the served root, for the unit test
# (web/tests/unit/legal-entrypoint.test.mjs); nginx passes none.
set -eu

ROOT="${1:-/usr/share/nginx/html}"
LEGAL="${KOFEM_LEGAL:-}"
PAGES="impressum privacy"
BEGIN='<!-- kofem-legal -->'
END='<!-- /kofem-legal -->'

fail() {
  echo "[kofem] $1" >&2
  exit 1
}

if [ -z "$LEGAL" ]; then
  echo "[kofem] KOFEM_LEGAL not set — the Impressum and privacy contact say no operator notice is published."
  exit 0
fi

[ -d "$LEGAL" ] || fail "KOFEM_LEGAL='$LEGAL' is not a folder (is it mounted?)."
for name in $PAGES; do
  notice="$LEGAL/$name.html"
  page="$ROOT/$name/index.html"
  [ -f "$notice" ] || fail "KOFEM_LEGAL: $notice is not a file."
  [ -r "$notice" ] || fail "KOFEM_LEGAL: $notice is not readable."
  grep -q '[^[:space:]]' "$notice" || fail "KOFEM_LEGAL: $notice is empty."
  [ -f "$page" ] || fail "$page is missing from the image."
  for marker in "$BEGIN" "$END"; do
    grep -q "^[[:space:]]*${marker}[[:space:]]*\$" "$page" ||
      fail "$page has no '$marker' line to fill."
  done
done

# The markers stay around the notice: a restarted container runs this again
# on the pages it already filled, and must find the block to refill.
# awk reads the notice with getline, so its text is never parsed as a sed or
# awk expression: &, \, / and $ arrive as written.
for name in $PAGES; do
  page="$ROOT/$name/index.html"
  awk -v notice="$LEGAL/$name.html" -v begin="$BEGIN" -v end="$END" '
    function trim(s) { gsub(/^[ \t]+|[ \t\r]+$/, "", s); return s }
    trim($0) == begin { print; while ((getline line < notice) > 0) print line; close(notice); skip = 1; next }
    trim($0) == end { skip = 0; print; next }
    !skip { print }
  ' "$page" > "$page.tmp"
  mv "$page.tmp" "$page"
done

echo "[kofem] Impressum and privacy contact filled from $LEGAL."
