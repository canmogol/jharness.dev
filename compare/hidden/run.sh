#!/usr/bin/env bash
# Compares what both programs tell of hidden files, with recorded replies and no model: compare/hidden/run.sh ORIGINAL_PROGRAM OUT [SEED] [ROUNDS].
# ORIGINAL_PROGRAM is the original's jharness 0.0.6; ours is bin/here/jharness, which ./build.sh makes.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); theirs=$1; out=$2; shift 2
mkdir -p "$out"
bun "$here/compare.ts" "$theirs" "$here/../../bin/here/jharness" "$out" "$@"
