#!/bin/sh
# The local reviewer's case sets (specs 076 and 119) against a model helper binary, each with --check.
# Usage: scripts/helper-case-sets.sh HELPER TARGET; writes helper-cases-SET-TARGET.json.
set -eu
helper=$1 target=$2
root=$(cd "$(dirname "$0")/.." && pwd)
weights="$HOME/.cache/jharness/models/laya-q8_0.gguf"
ls -l "$helper" "$weights"
for set in calibration check summaries; do
  python3 -I "$root/scripts/helper-cases.py" "$helper" "$weights" --cases "$root/jharness-model-helper/src/test/resources/reviewer-$set.json" \
    --rounds 1 --check --json "helper-cases-$set-$target.json"
done
