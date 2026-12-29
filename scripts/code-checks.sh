#!/bin/bash
# The checks of the TypeScript itself (spec 249), as CI's lint job runs them: types, rules, unused exports, what each module may do and load, and what the
# browser page reads. Some seconds; needs scripts/setup.sh once, no build.
set -euo pipefail
cd "$(dirname "$0")/.."
. ./env.sh
bun check
bun lint
bun scripts/unused.ts
bun test ./test/lint.test.ts ./test/unused.test.ts ./test/architecture.test.ts ./test/web/pagefields.test.ts
