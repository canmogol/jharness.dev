#!/bin/bash
# Pushes the images of both processors, as the jobs of a release have built, tested and saved them, and one name for both (spec 247). Only release.yml calls it, for a tag.
# Usage: scripts/image-push.sh NAME VERSION COMMIT FOLDER      FOLDER has jharness-image-linux-amd64.tar.gz and jharness-image-linux-aarch64.tar.gz
# It prints the digests as amd64=…, arm64=… and both=…. A version that is there already is never replaced: from the same commit, as when a job runs again, its digests are
# printed; from another it is an error. X.Y and latest move only when no higher version has been tagged.
set -euo pipefail
[ $# -eq 4 ] || { echo "usage: scripts/image-push.sh NAME VERSION COMMIT FOLDER" >&2; exit 2; }
name=$1 version=$2 commit=$3 folder=$4
grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' <<< "$version" || { echo "image-push.sh: $version isn't X.Y.Z" >&2; exit 2; }
# digest REFERENCE: of what the registry has there, or nothing where it has none. GitHub's gives nobody a token to read a package that it doesn't have yet, which
# looks like a missing right: if it is one, the push fails. Any other trouble ends the script.
digest() {
  local out
  if out=$(docker buildx imagetools inspect "$1" --format '{{json .Manifest}}' 2>&1); then python3 -I -c 'import json, sys; print(json.load(sys.stdin)["digest"])' <<< "$out"
  elif grep -Eqi 'not found|manifest unknown|name unknown|/token\?.*403 Forbidden' <<< "$out"; then :
  else echo "image-push.sh: $1: $out" >&2; exit 1; fi
}
highest() { [ "$(printf '%s\n' "$version" "$@" | sort -V | tail -n 1)" = "$version" ]; }

declare -A at
for pair in amd64:linux-amd64 arm64:linux-aarch64; do
  arch=${pair%%:*} target=${pair#*:}
  image=$name:$version-$arch
  docker load -q -i "$folder/jharness-image-$target.tar.gz" >&2
  # What is pushed says itself what it is.
  is=$(docker image inspect --format '{{.Architecture}} {{index .Config.Labels "org.opencontainers.image.version"}} {{index .Config.Labels "org.opencontainers.image.revision"}}' jharness:check)
  [ "$is" = "$arch $version $commit" ] || { echo "image-push.sh: the image for $target is \"$is\", not \"$arch $version $commit\"" >&2; exit 1; }
  there=$(digest "$image")
  if [ -n "$there" ]; then
    docker pull -q --platform "linux/$arch" "$image" >&2
    [ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")" = "$commit" ] ||
      { echo "image-push.sh: $image is there already, from another commit" >&2; exit 1; }
  else
    docker tag jharness:check "$image"
    docker push -q "$image" >&2
    there=$(digest "$image")
  fi
  [ -n "$there" ] || { echo "image-push.sh: $image isn't there after the push" >&2; exit 1; }
  at[$arch]=$there
  docker image rm jharness:check > /dev/null
done

both=$(digest "$name:$version")
if [ -z "$both" ]; then
  docker buildx imagetools create -t "$name:$version" "$name@${at[amd64]}" "$name@${at[arm64]}" >&2
  both=$(digest "$name:$version")
fi
# The name for both holds these two and nothing else.
held=$(docker buildx imagetools inspect --raw "$name:$version" | python3 -I -c 'import json, sys; print(*sorted(m["digest"] for m in json.load(sys.stdin)["manifests"]))')
[ "$held" = "$(printf '%s\n' "${at[@]}" | sort | xargs)" ] || { echo "image-push.sh: $name:$version holds $held" >&2; exit 1; }

mapfile -t tags < <(git ls-remote --tags --refs origin 'v*' | sed -n 's|.*refs/tags/v\([0-9]*\.[0-9]*\.[0-9]*\)$|\1|p')
minor=${version%.*}
mapfile -t of_minor < <(printf '%s\n' "${tags[@]}" | grep "^${minor//./\\.}\\." || true)
if highest "${of_minor[@]}"; then docker buildx imagetools create -t "$name:$minor" "$name@$both" >&2; fi
if highest "${tags[@]}"; then docker buildx imagetools create -t "$name:latest" "$name@$both" >&2; fi
printf 'amd64=%s\narm64=%s\nboth=%s\n' "${at[amd64]}" "${at[arm64]}" "$both"
