#!/usr/bin/env bash
# Compares the agent's parts that need no session with the original's own classes: compare/agent/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE] [KIND].
# Needs a JDK 25, and in ~/.m2 (building JHarness puts them there) or in the JARS variable: Jackson's three jars, jsoup, java-diff-utils 4.18 and
# GraalVM's polyglot, collections and nativeimage. GraalVM's are only compiled against: nothing asked here runs JavaScript.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/"$1" -name "$2-[0-9]*.jar" | sort -V | tail -1; }
j=com/fasterxml/jackson/core; g=org/graalvm
cp=${JARS:-$(jar $j/jackson-core jackson-core):$(jar $j/jackson-databind jackson-databind):$(jar $j/jackson-annotations jackson-annotations):$(jar org/jsoup/jsoup jsoup):$HOME/.m2/repository/io/github/java-diff-utils/java-diff-utils/4.18/java-diff-utils-4.18.jar:$(jar $g/polyglot/polyglot polyglot):$(jar $g/sdk/collections collections):$(jar $g/sdk/nativeimage nativeimage)}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
main="$out/classes/dev/jharness/agent/Answers.class"
if [ ! "$main" -nt "$here/Answers.java" ]; then
  rm -f "$main"
  javac -nowarn -proc:none -cp "$cp" -d "$out/classes" $(find "$src"/jharness-{events,config,security,net,process,llm,mcp,lsp,sandbox,agent}/src/main/java -name '*.java' ! -name module-info.java) "$here/Answers.java" "$here/../security/AnyCase.java"
  for m in events config process sandbox agent; do cp -r "$src/jharness-$m/src/main/resources/." "$out/classes"; done
fi
# Both sides make their trees at the same place, one after the other, so that the paths in their answers are the same.
rm -rf "$out/tree"
bun "$here/compare.ts" "$out" "$@"
rm -rf "$out/tree"
java --enable-native-access=ALL-UNNAMED -cp "$out/classes:$cp" dev.jharness.agent.Answers "$out/questions" "$out/java" "$out/tree"
rm -rf "$out/tree"
bun "$here/differ.ts" "$out"
