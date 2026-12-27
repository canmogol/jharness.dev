#!/bin/sh
# Fetches jharness-model-helper, which the local reviewer needs, for a release: scripts/model-helper.sh TARGET FOLDER prints its path.
# It is JHarness 0.0.6's own program, unchanged, taken from that release's archive, whose checksum is in scripts/model-helper.sha256.
set -eu
[ $# -eq 2 ] || { echo "usage: scripts/model-helper.sh linux-amd64|linux-aarch64|macos-aarch64 FOLDER" >&2; exit 2; }
target=$1 name=jharness-$1.tar.gz
root=$(cd "$(dirname "$0")/.." && pwd)
want=$(awk -v n="$name" '$2 == n { print $1 }' "$root/scripts/model-helper.sha256")
[ -n "$want" ] || { echo "model-helper.sh: unknown target $target" >&2; exit 2; }
mkdir -p "$2"
out=$(cd "$2" && pwd)
base=${JHARNESS_HELPER_BASE:-https://github.com/canmogol/jharness.dev/releases/download/v0.0.6}
curl -fsSL -o "$out/$name" "$base/$name"
got=$( (sha256sum "$out/$name" 2>/dev/null || shasum -a 256 "$out/$name") | cut -d' ' -f1)
[ "$got" = "$want" ] || { rm -f "$out/$name"; echo "model-helper.sh: $name has the wrong checksum" >&2; exit 1; }
tar -C "$out" --strip-components 1 -xzf "$out/$name" "jharness-$target/jharness-model-helper"
rm "$out/$name"
echo "$out/jharness-model-helper"
