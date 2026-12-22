#!/bin/sh
# Sets JHarness's version (spec 062): jharness.version in the root pom.xml. The binary reads it from there, and so does
# its SBOM. The modules' own Maven version isn't JHarness's version and never changes (the root pom says why).
# Usage: scripts/set-version.sh 0.1.0      (a release)
#        scripts/set-version.sh 0.2.0-SNAPSHOT  (after it)
set -eu
[ $# -eq 1 ] || { echo "usage: scripts/set-version.sh VERSION" >&2; exit 2; }
new=$1
# The first pattern refuses any other character, a line break too, which grep would take as the end of a good line.
case $new in *[!0-9A-Z.-]*) ok=no ;; *) ok=yes ;; esac
[ "$ok" = yes ] && echo "$new" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-SNAPSHOT)?$' || { echo "set-version.sh: $new isn't X.Y.Z or X.Y.Z-SNAPSHOT" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
old=$("$root/scripts/release-version.sh" --current)
[ "$old" != "$new" ] || { echo "already $new"; exit 0; }
sed "s|<jharness\.version>[^<]*</jharness\.version>|<jharness.version>$new</jharness.version>|" "$root/pom.xml" > "$root/pom.xml.tmp"
mv "$root/pom.xml.tmp" "$root/pom.xml"
echo "$old -> $new"
