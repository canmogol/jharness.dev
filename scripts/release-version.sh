#!/bin/sh
# JHarness's version, jharness.version in the root pom.xml (spec 062).
# Usage: scripts/release-version.sh --current   prints it
#        scripts/release-version.sh TAG         checks that TAG (such as v0.1.0) matches it, that it isn't a SNAPSHOT,
#                                               and that docs/releases/TAG.md has the release notes; prints the version
# Both refuse poms whose own Maven version isn't X.Y.Z-SNAPSHOT of it: the modules keep a snapshot version in a release
# too, since Maven's trusted checksums (.mvn/maven.config) want a pin for every other artifact.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
current=$(sed -n 's|^ *<jharness\.version>\([^<]*\)</jharness\.version> *$|\1|p' "$root/pom.xml")
echo "$current" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-SNAPSHOT)?$' && [ "$(echo "$current" | wc -l)" -eq 1 ] || {
  echo "release-version.sh: pom.xml doesn't have one <jharness.version> of X.Y.Z or X.Y.Z-SNAPSHOT" >&2; exit 1; }
modules=${current%-SNAPSHOT}-SNAPSHOT
for p in "$root"/pom.xml "$root"/jharness-*/pom.xml; do
  # The version after the parent's artifactId: the root pom's own, and each module's parent version.
  own=$(awk '/<artifactId>jharness-parent<\/artifactId>/ { found = 1; next }
    found && /<version>/ { gsub(/.*<version>|<\/version>.*/, ""); print; exit }' "$p")
  [ "$own" = "$modules" ] || {
    echo "release-version.sh: ${p#"$root"/} has the Maven version '$own', not $modules (scripts/set-version.sh sets it)" >&2; exit 1; }
done
[ $# -eq 1 ] || { echo "usage: scripts/release-version.sh --current | TAG" >&2; exit 2; }
if [ "$1" = --current ]; then
  echo "$current"
  exit 0
fi
tag=$1
echo "$tag" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$' || { echo "release-version.sh: tag $tag isn't vX.Y.Z" >&2; exit 1; }
[ "${tag#v}" = "$current" ] || { echo "release-version.sh: tag $tag doesn't match the pom's version $current (scripts/set-version.sh ${tag#v})" >&2; exit 1; }
[ -s "$root/docs/releases/$tag.md" ] || { echo "release-version.sh: docs/releases/$tag.md, the release notes, is missing" >&2; exit 1; }
echo "$current"
