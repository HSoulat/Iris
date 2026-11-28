#!/bin/sh
# Injects studio-level Open Graph tags into the built index.html at container start
# (FR-006, research §7, §29). Values come from non-secret configuration and are HTML-escaped
# before they are written, so a tagline can never add an element or break out of an attribute.
#
# Usage: inject-og.sh [SOURCE_HTML] [DESTINATION_HTML]
# Env:   IRIS_PUBLIC_STUDIO_NAME (default "Iris"), IRIS_PUBLIC_TAGLINE, IRIS_PUBLIC_SHARE_IMAGE
#        (the last two are skipped when empty)
set -eu

SRC="${1:-/usr/share/nginx/html/index.html}"
DEST="${2:-/tmp/iris-og/index.html}"

escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' \
    -e 's/"/\&quot;/g' -e "s/'/\&#39;/g" | tr '\n\r' '  '
}

tags=""
add() {
  tags="${tags}<meta property=\"$1\" content=\"$(escape "$2")\" />"
}

add og:title "${IRIS_PUBLIC_STUDIO_NAME:-Iris}"
add og:type website
[ -n "${IRIS_PUBLIC_TAGLINE:-}" ] && add og:description "$IRIS_PUBLIC_TAGLINE"
[ -n "${IRIS_PUBLIC_SHARE_IMAGE:-}" ] && add og:image "$IRIS_PUBLIC_SHARE_IMAGE"

mkdir -p "$(dirname "$DEST")"
# awk reads the tags from the environment, so no character in them is special to the substitution.
OG_TAGS="$tags" awk '
  !done && (i = index($0, "</head>")) > 0 {
    print substr($0, 1, i - 1) ENVIRON["OG_TAGS"] substr($0, i); done = 1; next
  }
  { print }
' "$SRC" > "$DEST"
