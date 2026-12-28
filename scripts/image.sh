#!/bin/bash
# Builds JHarness's image from a release archive (spec 247): the very programs that were tested, on a pinned Debian (containers/Dockerfile).
# Usage: scripts/image.sh ARCHIVE TAG      ARCHIVE is jharness-linux-amd64.tar.gz or jharness-linux-aarch64.tar.gz, of this machine's processor
#        scripts/image.sh --packages       makes only Debian's part, as jharness-packages:KEY, unless Docker has it already, and prints that name
#        scripts/image.sh --name           prints the name alone; it changes with the base, SNAPSHOT and containers/packages.sh
#        scripts/image.sh --age [DAYS]     warns when SNAPSHOT is older than this, 30 days if none are given
# It needs Docker, pushes nothing, and prints the image's id. It ends with 75 when something couldn't be fetched, three times over: then nothing was found wrong, and
# nothing was checked either.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
file=$root/containers/Dockerfile
packages=jharness-packages:$({ sed '/^FROM \$PACKAGES$/,$d' "$file"; cat "$root/containers/packages.sh"; uname -m; } | sha256sum | cut -c1-16)
# One manifest and nothing beside it: what vouches for the image is made by the release workflow.
export BUILDX_NO_DEFAULT_ATTESTATIONS=1
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT

# The packages have a build of their own, so that a server that doesn't answer is told apart from an image that isn't right.
debian() {
  if docker image inspect "$packages" > /dev/null 2>&1; then echo "image.sh: $packages is there already" >&2; return; fi
  mkdir "$context/debian"
  cp "$root/containers/packages.sh" "$context/debian/"
  for n in 1 2 3; do
    if docker build --target packages -t "$packages" -f "$file" "$context/debian" > "$context/log" 2>&1; then cat "$context/log" >&2; return; fi
    cat "$context/log" >&2
    # Without a code nothing ran yet: the base couldn't be fetched.
    code=$(sed -nE 's/.*(exit code:|non-zero code:) ([0-9]+).*/\2/p' "$context/log" | tail -n 1)
    [ "${code:-75}" = 75 ] || { echo "image.sh: Debian's part of the image isn't right (see above)" >&2; exit 1; }
    [ "$n" = 3 ] || sleep "${JHARNESS_RETRY_SECONDS:-20}"
  done
  echo "image.sh: Debian's packages or the base image couldn't be fetched, three times. Nothing was checked; run it again later" >&2
  exit 75
}
case ${1:-} in
  --name) echo "$packages"; exit ;;
  --packages) debian; echo "$packages"; exit ;;
  --age)
    snapshot=$(sed -n 's/^ARG SNAPSHOT=\([0-9]*\)T.*/\1/p' "$file")
    days=$((($(date -u +%s) - $(date -u -d "$snapshot" +%s)) / 86400))
    echo "The image's Debian packages are of $snapshot, $days days ago."
    [ "$days" -le "${2:-30}" ] || echo "::warning::The image's Debian packages are $days days old: move SNAPSHOT in containers/Dockerfile"
    exit ;;
esac
[ $# -eq 2 ] || { echo "usage: scripts/image.sh ARCHIVE TAG | --packages | --name | --age [DAYS]" >&2; exit 2; }
archive=$1 tag=$2
target=$(basename "$archive" .tar.gz)
case "$target:$(uname -m)" in
  jharness-linux-amd64:x86_64|jharness-linux-aarch64:aarch64) ;;
  *) echo "image.sh: $archive isn't an archive for this machine's $(uname -m); an image is built where its programs run" >&2; exit 2 ;;
esac
tar -xzf "$archive" -C "$context" --no-same-owner "$target"
python3 -I "$root/scripts/sbom.py" check "$context/$target/sbom.cdx.json" >&2
version=$(sed -n 's|^  "version": "\([^"]*\)",$|\1|p' "$root/package.json")
revision=$(git -C "$root" rev-parse HEAD 2>/dev/null || echo unknown)
debian
mkdir "$context/$target/node"
cp "$root"/containers/{install-node.sh,jharness.seccomp.json,jharness.apparmor} "$context/$target/node/"
# Docker's older builder makes the part above too, from what it kept; the one of today passes over it.
cp "$root/containers/packages.sh" "$context/$target/"
# The context has nothing but the archive's files, the profiles and that script, and the modes don't depend on who unpacked them.
chmod -R u=rwX,go=rX "$context/$target"
docker build -q -t "$tag" --build-arg "PACKAGES=$packages" --build-arg "VERSION=$version" --build-arg "REVISION=$revision" -f "$file" "$context/$target"
docker image inspect --format "$tag: {{.Architecture}}, {{.Size}} bytes" "$tag" >&2
