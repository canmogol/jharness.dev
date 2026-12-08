#!/usr/bin/env bash
# Spec 108, D-143: reads the whole build once before the real work, so the parent and imported BOMs are downloaded
# here. Maven Central sometimes answers 429 while Maven reads the build, and the resolver's own retries don't cover that
# step; a failure here waits and tries again instead of failing the job. Checkstyle is skipped: a violation isn't a
# download problem and fails the next step anyway.
set -euo pipefail

waits=(30 60 120)
for attempt in 1 2 3 4; do
  if mvn -B -ntp -q -Dcheckstyle.skip validate "$@"; then
    exit 0
  fi
  if [ "$attempt" -eq 4 ]; then
    break
  fi
  wait=${waits[$((attempt - 1))]}
  echo "Maven couldn't read the build (attempt $attempt of 4; often a 429 from Maven Central); trying again in ${wait} s" >&2
  sleep "$wait"
done
echo "Maven couldn't read the build after 4 attempts" >&2
exit 1
