#!/bin/bash
# Builds JHarness 0.0.6 from its tag, as its release.yml does, into tools/jharness.
# Needs Oracle GraalVM 25 as JAVA_HOME (or on PATH) and Maven; about 14 minutes and 7 GB of memory. The clone in third_party
# stays as it is: the build runs in a copy.
set -euo pipefail
cd "$(dirname "$0")/.."
native-image --version | head -1
rm -rf tools/build && mkdir -p tools/build tools/jharness
cp -a third_party/jharness tools/build/jharness-src
cd tools/build/jharness-src
mvn -B -ntp -Pnative -pl jharness-cli,jharness-model-helper,jharness-testkit -am package -DskipTests > ../build.log 2>&1 || { tail -40 ../build.log; exit 1; }
grep -E 'Total time|Finished generating' ../build.log
cp jharness-cli/target/jharness jharness-model-helper/target/jharness-model-helper jharness-testkit/target/jharness-smoke ../../jharness/
../../jharness/jharness --version
