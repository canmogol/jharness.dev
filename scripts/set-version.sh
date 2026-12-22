#!/bin/sh
# Sets JHarness's version (spec 062): jharness.version in the root pom.xml, which the binary reads, and the modules'
# Maven version in every pom.xml, which stays X.Y.Z-SNAPSHOT for a release too (scripts/release-version.sh says why).
# Usage: scripts/set-version.sh 0.1.0      (a release)
#        scripts/set-version.sh 0.2.0-SNAPSHOT  (after it)
set -eu
[ $# -eq 1 ] || { echo "usage: scripts/set-version.sh VERSION" >&2; exit 2; }
new=$1
echo "$new" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-SNAPSHOT)?$' || { echo "set-version.sh: $new isn't X.Y.Z or X.Y.Z-SNAPSHOT" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
old=$("$root/scripts/release-version.sh" --current)
[ "$old" != "$new" ] || { echo "already $new"; exit 0; }
old_modules=${old%-SNAPSHOT}-SNAPSHOT
new_modules=${new%-SNAPSHOT}-SNAPSHOT
for p in "$root"/pom.xml "$root"/jharness-*/pom.xml; do
  sed -e "s|<version>$old_modules</version>|<version>$new_modules</version>|" \
    -e "s|<jharness\.version>$old</jharness\.version>|<jharness.version>$new</jharness.version>|" "$p" > "$p.tmp" && mv "$p.tmp" "$p"
done
set_to=$("$root/scripts/release-version.sh" --current)
[ "$set_to" = "$new" ] || { echo "set-version.sh: the poms say $set_to, not $new" >&2; exit 1; }
echo "$old -> $new"
