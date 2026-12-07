#!/bin/sh
# Makes a release candidate folder from a CI run (spec 104): the three archives that run built and checked,
# SHA256SUMS and install.sh, laid out like a GitHub release, so install.sh can install from it with
# JHARNESS_DOWNLOAD_BASE=file://OUTDIR on a clean machine.
# Usage: scripts/release-candidate.sh RUN_ID OUTDIR
#   RUN_ID: a successful `ci` run, e.g. from `gh run list --workflow ci --branch release-vX.Y.Z`
set -eu
if [ $# -ne 2 ]; then
  echo "usage: scripts/release-candidate.sh RUN_ID OUTDIR" >&2
  exit 2
fi
run=$1 out=$2
root=$(cd "$(dirname "$0")/.." && pwd)
conclusion=$(gh run view "$run" --json conclusion --jq .conclusion)
if [ "$conclusion" != "success" ]; then
  echo "release-candidate: run $run concluded '$conclusion', not success" >&2
  exit 1
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
gh run download "$run" --dir "$work" --pattern 'candidate-*'
mkdir -p "$out"
for t in linux-amd64 linux-aarch64 macos-aarch64; do
  f="$work/candidate-$t/jharness-$t.tar.gz"
  [ -f "$f" ] || { echo "release-candidate: run $run has no candidate for $t" >&2; exit 1; }
  cp "$f" "$out/"
done
(cd "$out" && if command -v sha256sum >/dev/null 2>&1; then sha256sum jharness-*.tar.gz; else shasum -a 256 jharness-*.tar.gz; fi) > "$out/SHA256SUMS"
cp "$root/scripts/install.sh" "$out/install.sh"
sha=$(gh run view "$run" --json headSha --jq .headSha)
printf 'run %s\ncommit %s\n' "$run" "$sha" > "$out/CANDIDATE"
echo "release-candidate: $out from run $run (commit $sha)"
