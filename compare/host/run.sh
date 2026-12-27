#!/usr/bin/env bash
# Compares diffs, reads, charsets, api docs, plain files and checkpoints with the original's own classes:
# compare/host/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE] [KIND]. Needs a JDK 25, and Jackson's three jars and java-diff-utils 4.18 in
# ~/.m2 (building JHarness puts them there), or in the JARS variable. HostApi and AgentIsolate have stand-ins, as they need GraalVM.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/"$1" -name "$2-*.jar" | sort -V | tail -1; }
j=com/fasterxml/jackson/core
cp=${JARS:-$(jar $j/jackson-core jackson-core):$(jar $j/jackson-databind jackson-databind):$(jar $j/jackson-annotations jackson-annotations):$HOME/.m2/repository/io/github/java-diff-utils/java-diff-utils/4.18/java-diff-utils-4.18.jar}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
box=dev/jharness/sandbox
if [ ! "$out/classes/$box/Answers.class" -nt "$here/Answers.java" ]; then
  main() { echo "$src/jharness-$1/src/main/java/dev/jharness/$1"; }
  javac -nowarn -proc:none -cp "$cp" -d "$out/classes" "$(main events)"/*.java "$(main config)"/{Environment,Glob}.java "$(main security)"/*.java \
    "$(main lsp)"/{NonBlockingFolder,Posix}.java "$(main sandbox)"/{Diffs,Reads,PlainFiles,Checkpoints,OthersText,ApiDocs}.java "$here"/standins/*.java "$here/Answers.java"
  cp "$src/jharness-sandbox/src/main/resources/$box/api.d.ts" "$out/classes/$box/"
fi
java -cp "$out/classes:$cp" dev.jharness.sandbox.Answers charsets > "$out/charsets"
bun "$here/compare.ts" "$out" "$@"
rm -rf "$out/tree"
java --enable-native-access=ALL-UNNAMED -cp "$out/classes:$cp" dev.jharness.sandbox.Answers "$out/questions" "$out/java" "$out/tree"
rm -rf "$out/tree" "$out/own"
bun "$here/differ.ts" "$out"
