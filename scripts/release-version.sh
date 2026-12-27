#!/bin/sh
# JHarness's version, the one in package.json (spec 062).
# Usage: scripts/release-version.sh --current   prints it
#        scripts/release-version.sh TAG         checks that TAG (such as v0.1.0) matches it, that it isn't a SNAPSHOT,
#                                               and that docs/releases/TAG.md has the release notes; prints the version
set -eu
[ $# -eq 1 ] || { echo "usage: scripts/release-version.sh --current | TAG" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
current=$(sed -n 's|^  "version": "\([^"]*\)",$|\1|p' "$root/package.json")
[ -n "$current" ] && [ "$(echo "$current" | wc -l)" -eq 1 ] || {
  echo "release-version.sh: package.json doesn't have one \"version\" line" >&2; exit 1; }
if [ "$1" = --current ]; then
  echo "$current"
  exit 0
fi
tag=$1
echo "$tag" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-preview\.[1-9][0-9]*)?$' || { echo "release-version.sh: tag $tag isn't vX.Y.Z or vX.Y.Z-preview.N" >&2; exit 1; }
[ "${tag#v}" = "$current" ] || { echo "release-version.sh: tag $tag doesn't match package.json's version $current (scripts/set-version.sh ${tag#v})" >&2; exit 1; }
[ -s "$root/docs/releases/$tag.md" ] || { echo "release-version.sh: docs/releases/$tag.md, the release notes, is missing" >&2; exit 1; }
echo "$current"
