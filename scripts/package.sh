#!/bin/sh
# Packs a native jharness binary for a release (spec 062), with the model helper next to it (spec 075).
# Usage: scripts/package.sh BIN TARGET OUTDIR [HELPER]
#   writes OUTDIR/jharness-TARGET.tar.gz with jharness-TARGET/{jharness, jharness-model-helper, LICENSE, THIRD-PARTY-NOTICES.md, third-party-licenses/,
#   README.md}
#   (jharness-model-helper only when HELPER is given; releases always give it)
set -eu
if [ $# -lt 3 ] || [ $# -gt 4 ]; then
  echo "usage: scripts/package.sh BIN TARGET OUTDIR [HELPER]" >&2
  exit 2
fi
bin=$1 target=$2 out=$3 helper=${4:-}
case "$target" in
  linux-amd64|linux-aarch64|macos-aarch64) ;;
  *) echo "package.sh: unknown target $target (linux-amd64, linux-aarch64, macos-aarch64)" >&2; exit 2 ;;
esac
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
dir="$work/jharness-$target"
mkdir -p "$dir" "$out"
cp "$bin" "$dir/jharness"
chmod 755 "$dir/jharness"
if [ -n "$helper" ]; then
  cp "$helper" "$dir/jharness-model-helper"
  chmod 755 "$dir/jharness-model-helper"
fi
cp "$root/LICENSE" "$root/THIRD-PARTY-NOTICES.md" "$root/README.md" "$dir/"
# Spec 199: the license texts and the libraries' own license files that THIRD-PARTY-NOTICES.md links to.
cp -R "$root/third-party-licenses" "$dir/"
tar -C "$work" -czf "$out/jharness-$target.tar.gz" "jharness-$target"
echo "$out/jharness-$target.tar.gz"
