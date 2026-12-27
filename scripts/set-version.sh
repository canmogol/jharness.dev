#!/bin/sh
# Sets JHarness's version (spec 062) in package.json, where the programs and the SBOM take it from.
# Usage: scripts/set-version.sh 0.1.0      (a release)
#        scripts/set-version.sh 0.1.0-preview.1  (one to try, which is marked as a prerelease)
#        scripts/set-version.sh 0.2.0-SNAPSHOT  (after it)
set -eu
[ $# -eq 1 ] || { echo "usage: scripts/set-version.sh VERSION" >&2; exit 2; }
new=$1
# The first pattern refuses any other character, a line break too, which grep would take as the end of a good line.
case $new in *[!0-9A-Za-z.-]*) ok=no ;; *) ok=yes ;; esac
[ "$ok" = yes ] && echo "$new" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-SNAPSHOT|-preview\.[1-9][0-9]*)?$' || { echo "set-version.sh: $new isn't X.Y.Z, X.Y.Z-preview.N or X.Y.Z-SNAPSHOT" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
old=$("$root/scripts/release-version.sh" --current)
[ "$old" != "$new" ] || { echo "already $new"; exit 0; }
sed "s|^  \"version\": \"[^\"]*\",\$|  \"version\": \"$new\",|" "$root/package.json" > "$root/package.json.tmp"
mv "$root/package.json.tmp" "$root/package.json"
echo "$old -> $new"
