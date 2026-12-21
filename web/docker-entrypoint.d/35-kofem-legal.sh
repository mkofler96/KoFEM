#!/bin/sh
# Fills the operator's part of /impressum/, /privacy/ and /terms/ from KOFEM_LEGAL (see
# README.md). Every file is checked before any page is written: a lost mount
# must not publish a placeholder, and Docker turns a bind mount whose source is
# missing into an empty directory.
set -eu

ROOT="${1:-/usr/share/nginx/html}"
LEGAL="${KOFEM_LEGAL:-}"
PAGES="impressum privacy terms"
BEGIN='<!-- kofem-legal -->'
END='<!-- /kofem-legal -->'

fail() {
  echo "[kofem] $1" >&2
  exit 1
}

if [ -z "$LEGAL" ]; then
  echo "[kofem] KOFEM_LEGAL not set — the Impressum, privacy and terms pages say no operator notice is published."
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

echo "[kofem] Impressum, privacy notice and terms filled from $LEGAL."
