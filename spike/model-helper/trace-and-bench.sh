#!/bin/sh
# Spec 074 spike: trace the native-image config on this machine (merged into native-config/), then run the benches.
set -u
cd "$(dirname "$0")"
Q="The action fits the user's request."
mvn -q -B package || exit 1
CP=target/model-helper-spike-0.0.1-SNAPSHOT.jar:$(cat target/classpath.txt)
J="java -agentlib:native-image-agent=config-merge-dir=native-config --add-modules jdk.incubator.vector --enable-native-access=ALL-UNNAMED -cp $CP dev.jharness.spike.helper.Helper"
for k in rust java; do $J bench --model laya --kernel $k --rounds 1 --question "$Q" 2>/dev/null | tail -1; done
exec ./run-bench.sh
