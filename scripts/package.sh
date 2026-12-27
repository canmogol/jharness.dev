#!/bin/sh
# Packs the two programs that ./build.sh made for a release (spec 062), with JHarness 0.0.6's model helper next to them (scripts/model-helper.sh fetches it) (spec 075, D-301).
# Usage: scripts/package.sh FOLDER TARGET OUTDIR [HELPER]      FOLDER such as bin/linux-x64
#   writes OUTDIR/jharness-TARGET.tar.gz with jharness-TARGET/{jharness, jharness-engine, jharness-model-helper, sbom.cdx.json, LICENSE,
#   THIRD-PARTY-NOTICES.md, third-party-licenses/, README.md}
#   (jharness-model-helper only when HELPER is given)
set -eu
if [ $# -lt 3 ] || [ $# -gt 4 ]; then
  echo "usage: scripts/package.sh FOLDER TARGET OUTDIR [HELPER]" >&2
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
for p in jharness jharness-engine; do
  cp "$bin/$p" "$dir/$p"
  chmod 755 "$dir/$p"
done
python3 -I "$root/scripts/sbom.py" write "$target" > "$dir/sbom.cdx.json"
if [ -n "$helper" ]; then
  cp "$helper" "$dir/jharness-model-helper"
  chmod 755 "$dir/jharness-model-helper"
fi
cp "$root/LICENSE" "$root/THIRD-PARTY-NOTICES.md" "$dir/"
# The README's files aren't in the archive: its links go to this version's on GitHub. LICENSE, the notices and their folder are here.
version=$(sed -n 's/^  "version": "\(.*\)",*$/\1/p' "$root/package.json")
sed -E "s#\]\((([a-z]+/|[A-Z]+\.md))#](https://github.com/canmogol/jharness.dev/blob/v$version/\1#g" "$root/README.md" > "$dir/README.md"
# Spec 199: the license texts and the libraries' own license files that THIRD-PARTY-NOTICES.md links to.
cp -R "$root/third-party-licenses" "$dir/"
tar -C "$work" -czf "$out/jharness-$target.tar.gz" "jharness-$target"
echo "$out/jharness-$target.tar.gz"
