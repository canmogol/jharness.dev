#!/bin/bash
# Builds JHarness's image from a release archive (spec 247): the very programs that were tested, on a pinned Debian (containers/Dockerfile).
# Usage: scripts/image.sh ARCHIVE TAG      ARCHIVE is jharness-linux-amd64.tar.gz or jharness-linux-aarch64.tar.gz, of this machine's processor
# It needs Docker, pushes nothing, and prints the image's id.
set -euo pipefail
[ $# -eq 2 ] || { echo "usage: scripts/image.sh ARCHIVE TAG" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
archive=$1 tag=$2
target=$(basename "$archive" .tar.gz)
case "$target:$(uname -m)" in
  jharness-linux-amd64:x86_64|jharness-linux-aarch64:aarch64) ;;
  *) echo "image.sh: $archive isn't an archive for this machine's $(uname -m); an image is built where its programs run" >&2; exit 2 ;;
esac
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
tar -xzf "$archive" -C "$context" --no-same-owner "$target"
python3 -I "$root/scripts/sbom.py" check "$context/$target/sbom.cdx.json" >&2
version=$(sed -n 's|^  "version": "\([^"]*\)",$|\1|p' "$root/package.json")
revision=$(git -C "$root" rev-parse HEAD 2>/dev/null || echo unknown)
mkdir "$context/$target/node"
cp "$root"/containers/{install-node.sh,jharness.seccomp.json,jharness.apparmor} "$context/$target/node/"
# The context has nothing but the archive's files and the profiles, and the modes don't depend on who unpacked them.
chmod -R u=rwX,go=rX "$context"
# One manifest and nothing beside it: what vouches for the image is made by the release workflow.
export BUILDX_NO_DEFAULT_ATTESTATIONS=1
docker build -q -t "$tag" --build-arg "VERSION=$version" --build-arg "REVISION=$revision" -f "$root/containers/Dockerfile" "$context/$target"
docker image inspect --format "$tag: {{.Architecture}}, {{.Size}} bytes" "$tag" >&2
