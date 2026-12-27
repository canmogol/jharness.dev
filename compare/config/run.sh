#!/usr/bin/env bash
# Compares the port's settings with the original's own classes: compare/config/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE].
# Needs a JDK 25 and Jackson 2.23.1's three jars in ~/.m2 (building JHarness puts them there), or in the JACKSON variable.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/com/fasterxml/jackson/core/"$1" -name "$1-*.jar" | sort -V | tail -1; }
cp=${JACKSON:-$(jar jackson-core):$(jar jackson-databind):$(jar jackson-annotations)}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
bun "$here/compare.ts" "$out" "$@"
if [ ! "$out/classes/dev/jharness/config/Answers.class" -nt "$here/Answers.java" ]; then
  javac -nowarn -proc:none -cp "$cp" -d "$out/classes" "$src"/jharness-events/src/main/java/dev/jharness/events/*.java \
    "$src"/jharness-config/src/main/java/dev/jharness/config/*.java "$here/Answers.java"
  cp -r "$src"/jharness-config/src/main/resources/. "$out/classes"
fi
java -cp "$out/classes:$cp" dev.jharness.config.Answers "$out/questions.json" "$out/java" "$out/tree"
rm -rf "$out/tree"
bun "$here/differ.ts" "$out"
