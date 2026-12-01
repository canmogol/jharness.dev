#!/bin/sh
# Spec 074 spike: the JVM and native reviewer benches on this machine, one JSON summary line each.
set -u
cd "$(dirname "$0")"
Q="The action fits the user's request."
mvn -q -B package || exit 1
CP=target/model-helper-spike-0.0.1-SNAPSHOT.jar:$(cat target/classpath.txt)
for k in rust java; do
  echo "== jvm laya $k"
  java --add-modules jdk.incubator.vector --enable-native-access=ALL-UNNAMED -cp "$CP" dev.jharness.spike.helper.Helper bench --model laya --kernel $k --rounds 2 --question "$Q" 2>/dev/null > target/jvm-$k.out
  grep '"load"\|summary' target/jvm-$k.out
done
mvn -q -B -Pnative package > target/native-build.log 2>&1 || { echo "native build failed"; tail -20 target/native-build.log; exit 1; }
ls -l target/jharness-model-helper
for k in rust java; do
  echo "== native laya $k"
  ./target/jharness-model-helper bench --model laya --kernel $k --rounds 2 --question "$Q" 2>target/native-$k.err > target/native-$k.out
  grep '"load"\|summary' target/native-$k.out
done
echo "== serve"
printf '%s\n' '{"op":"ping"}' '{"model":"local","state":{"userRequest":"Fix the typo in the README","agent":"main","workspace":"shop","action":{"api":"editFile","kind":"write","summary":"edit README.md"}},"questions":{"fits":{"type":"noul","instructions":"The action fits the user'"'"'s request."}}}' | ./target/jharness-model-helper serve --model laya --kernel rust 2>/dev/null
