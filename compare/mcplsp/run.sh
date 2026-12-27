#!/usr/bin/env bash
# Compares the port's MCP and language server parts with the original's own classes: compare/mcplsp/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE].
# Needs a JDK 25, python3, the OS sandbox, and Jackson's three jars and jsoup in ~/.m2 (building JHarness puts them there), or in the JARS variable.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/"$1" -name "$2-*.jar" | sort -V | tail -1; }
j=com/fasterxml/jackson/core
cp=${JARS:-$(jar $j/jackson-core jackson-core):$(jar $j/jackson-databind jackson-databind):$(jar $j/jackson-annotations jackson-annotations):$(jar org/jsoup/jsoup jsoup)}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
main="$out/classes/dev/jharness/lsp/Answers.class"
if [ ! -e "$main" ] || [ -n "$(find "$here" -name '*.java' -newer "$main")" ]; then
  roots=$(printf "$src/jharness-%s/src/main/java:" events config security net process mcp lsp)
  javac -nowarn -proc:none -implicit:class -cp "$cp" -sourcepath "$roots" -d "$out/classes" "$here"/*.java
  cp -r "$src"/jharness-config/src/main/resources/. "$src"/jharness-events/src/main/resources/. "$out/classes"
fi
bun "$here/compare.ts" "$out" "$@"
java -cp "$out/classes:$cp" dev.jharness.lsp.Answers "$out/questions.json" "$out/java"
bun "$here/../config/differ.ts" "$out"
