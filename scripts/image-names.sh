#!/bin/bash
# The names that move with a release: X.Y and latest (spec 247). Each goes to the highest version that has been tagged, and never back to a lower one.
# Usage: scripts/image-names.sh VERSION                 prints those that this version gets, such as "0.1 latest"; none is an empty line
#        scripts/image-names.sh VERSION NAME DIGEST     moves them, in the registry, to this image
# It asks the repository `origin` for its tags, and fails when that fails or when this version's own isn't among them: a list that broke off would make any version
# the highest. Only release.yml moves them, once the image is attested and that was checked.
set -euo pipefail
version=${1:-} name=${2:-} digest=${3:-}
[ $# = 1 ] || [ $# = 3 ] || { echo "usage: scripts/image-names.sh VERSION [NAME DIGEST]" >&2; exit 2; }
grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' <<< "$version" || { echo "image-names.sh: $version isn't X.Y.Z" >&2; exit 2; }
if [ $# = 3 ]; then grep -Eq '^sha256:[0-9a-f]{64}$' <<< "$digest" || { echo "image-names.sh: $digest is no digest" >&2; exit 2; }; fi
# Two steps, so that git's own exit code counts.
listed=$(git ls-remote --tags --refs origin 'v*') || { echo "image-names.sh: the tags can't be read, so nobody knows whether $version is the newest" >&2; exit 1; }
tags=$(sed -n 's|.*refs/tags/v\([0-9]*\.[0-9]*\.[0-9]*\)$|\1|p' <<< "$listed")
grep -qxF "$version" <<< "$tags" || { echo "image-names.sh: v$version isn't among the tags of origin" >&2; exit 1; }
minor=${version%.*} names=()
of_minor=$(grep "^${minor//./\\.}\\." <<< "$tags")
[ "$(sort -V <<< "$of_minor" | tail -n 1)" != "$version" ] || names+=("$minor")
[ "$(sort -V <<< "$tags" | tail -n 1)" != "$version" ] || names+=(latest)
if [ $# = 3 ]; then
  for n in "${names[@]}"; do docker buildx imagetools create -t "$name:$n" "$name@$digest" >&2; done
fi
echo "${names[*]}"
