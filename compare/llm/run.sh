#!/usr/bin/env bash
# Compares the port's models part with the original's own classes: compare/llm/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE].
# Needs a JDK 25, and Jackson 2.23.1's three jars and jsoup 1.24.1 in ~/.m2 (building JHarness puts them there), or in the JARS variable.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/"$1" -name "$2-*.jar" | sort -V | tail -1; }
j=com/fasterxml/jackson/core
cp=${JARS:-$(jar $j/jackson-core jackson-core):$(jar $j/jackson-databind jackson-databind):$(jar $j/jackson-annotations jackson-annotations):$(jar org/jsoup/jsoup jsoup)}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
bun "$here/compare.ts" "$out" "$@"
if [ -n "$(find "$here" -name '*.java' -newer "$out/classes/dev/jharness/llm/Answers.class" 2>/dev/null)" ] || [ ! -e "$out/classes/dev/jharness/llm/Answers.class" ]; then
  javac -nowarn -proc:none -cp "$cp" -d "$out/classes" $(find "$src"/jharness-{events,config,security,net,llm}/src/main/java -name '*.java' ! -name module-info.java) "$here"/*.java
  cp -r "$src"/jharness-config/src/main/resources/. "$src"/jharness-events/src/main/resources/. "$out/classes"
fi
java -cp "$out/classes:$cp" dev.jharness.llm.Answers "$out/questions.json" "$out/java"
bun "$here/../config/differ.ts" "$out"
