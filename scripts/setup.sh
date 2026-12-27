#!/bin/bash
# Fetches the pinned Bun into tools/ and the original JHarness 0.0.6 source into third_party/. No root, nothing installed.
# --no-original leaves out the original, which only the comparisons in compare/ and test/ need.
set -euo pipefail
cd "$(dirname "$0")/.."
. ./env.sh
B=1.5.0; n=bun-$(uname -s | tr A-Z a-z)-$(uname -m | sed 's/x86_64/x64/; s/arm64/aarch64/')
mkdir -p tools/dl
if [ ! -x "tools/$n/bun" ]; then
  curl -fsSL -o "tools/dl/$n.zip" "https://github.com/oven-sh/bun/releases/download/bun-v$B/$n.zip"
  want=$(awk -v n="$n.zip" '$2 == n { print $1 }' scripts/bun.sha256)
  got=$( (sha256sum "tools/dl/$n.zip" 2>/dev/null || shasum -a 256 "tools/dl/$n.zip") | cut -d' ' -f1)
  [ -n "$want" ] && [ "$want" = "$got" ] || { echo "$n.zip has the wrong checksum"; exit 1; }
  unzip -qo "tools/dl/$n.zip" -d tools
fi
[ "$(bun --version)" = "$B" ]
bun install --frozen-lockfile
[ "${1:-}" = --no-original ] && exit
v=v0.0.6; at=7a6c71aec470fe778db65b334f0c27fa7ff1876e; o=third_party/jharness
if [ ! -d $o ]; then git clone -q -c advice.detachedHead=false --depth 1 --branch $v https://github.com/canmogol/jharness.dev $o; fi
# A clone of an earlier version goes on to this one.
if [ "$(git -C $o rev-parse HEAD)" != $at ]; then git -C $o fetch -q --depth 1 origin tag $v && git -C $o -c advice.detachedHead=false checkout -q $v; fi
[ "$(git -C $o rev-parse HEAD)" = $at ] || { echo "the original is not at $v"; exit 1; }
