#!/usr/bin/env bash
# Compares sessions with subagents and plugins with the original's own Session: compare/subagents/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE] [KIND]. KIND is agents
# or plugins. Needs a JDK 25, git, rg, the OS sandbox, and Jackson's three jars, jsoup and java-diff-utils 4.18 in ~/.m2 (building JHarness puts them there), or
# in the JARS variable. The engine has a stand-in on both sides.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/"$1" -name "$2-*.jar" | sort -V | tail -1; }
j=com/fasterxml/jackson/core
cp=${JARS:-$(jar $j/jackson-core jackson-core):$(jar $j/jackson-databind jackson-databind):$(jar $j/jackson-annotations jackson-annotations):$(jar org/jsoup/jsoup jsoup):$HOME/.m2/repository/io/github/java-diff-utils/java-diff-utils/4.18/java-diff-utils-4.18.jar}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
main="$out/classes/dev/jharness/agent/Answers.class"
if [ ! -e "$main" ] || [ -n "$(find "$here" -name '*.java' -newer "$main")" ]; then
  roots=$(printf "$src/jharness-%s/src/main/java:" events config security net process llm mcp lsp sandbox agent)$src/jharness-events/src/test/java
  javac -nowarn -proc:none -implicit:class -cp "$cp" -sourcepath "$roots" -d "$out/classes" "$here"/standins/*.java "$here/Answers.java"
  cp -r "$src"/jharness-{config,events,process,sandbox,agent}/src/main/resources/. "$out/classes"
  mkdir -p "$out/classes/dev/jharness/process/tools"
  cp "$src"/examples/.jharness/tools/*.json "$out/classes/dev/jharness/process/tools/"
fi
# Both sides make their trees at the same place, one after the other, so that the paths in their answers are the same.
trap 'rm -rf "$out/tree"' EXIT
rm -rf "$out/tree"; mkdir "$out/tree"
bun "$here/compare.ts" "$out" "$@"
rm -rf "$out/tree"; mkdir "$out/tree"
java --enable-native-access=ALL-UNNAMED -cp "$out/classes:$cp" dev.jharness.agent.Answers "$out/questions" "$out/java" "$out/tree"
bun "$here/differ.ts" "$out"
