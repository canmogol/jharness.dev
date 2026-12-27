#!/bin/bash
# Writes docs/api.md, the reference, from assets/api.d.ts (spec 065). ApiReferenceTest checks that the two match.
set -euo pipefail
cd "$(dirname "$0")/.."
. ./env.sh
bun test/support/apireference.ts
