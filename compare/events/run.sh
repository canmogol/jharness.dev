#!/usr/bin/env bash
# Compares events and web with JHarness's own Java classes on random questions: compare/events/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE].
# Needs a JDK 25 and Jackson 2.23.1's three jars in ~/.m2 (building JHarness puts them there), or in the JACKSON variable.
# JH_PLANT=1 changes one answer of every kind on our side, to show that each kind of question can fail.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/com/fasterxml/jackson/core/"$1" -name "$1-*.jar" | sort -V | tail -1; }
cp=${JACKSON:-$(jar jackson-core):$(jar jackson-databind):$(jar jackson-annotations)}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
rm -rf "$out/tree"
bun "$here/compare.ts" "$out" "$@"
if [ ! -e "$out/classes/dev/jharness/web/Answers.class" ]; then
  javac -nowarn -proc:none -cp "$cp" -d "$out/classes" "$src"/jharness-events/src/main/java/dev/jharness/events/*.java \
    "$src"/jharness-web/src/main/java/dev/jharness/web/*.java "$here"/*.java
fi
java -cp "$out/classes:$cp" dev.jharness.web.Answers "$out/questions.jsonl" "$out/java" "$out/tree/java"
bun "$here/../security/differ.ts" "$out"
