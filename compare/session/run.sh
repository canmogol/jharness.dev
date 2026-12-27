#!/usr/bin/env bash
# Compares whole runs without a terminal with the original's own program: compare/session/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE] [KIND].
# Needs GraalVM 25 as java, and in ~/.m2 what building JHarness puts there: its libraries, and GraalVM's JavaScript isolate.
# PLANT=NAME puts a mistake into this port's side (see compare.ts), to show that the comparison finds it.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/"$1" -name "$2-[0-9]*.jar" | sort -V | tail -1; }
j=com/fasterxml/jackson/core; g=org/graalvm; cp=$HOME/.m2/repository/io/github/java-diff-utils/java-diff-utils/4.18/java-diff-utils-4.18.jar
for x in $j/jackson-core $j/jackson-databind $j/jackson-annotations org/jsoup/jsoup $g/sdk/{nativeimage,jniutils,nativebridge,collections,word} $g/polyglot/polyglot \
  $g/truffle/truffle-{api,compiler,enterprise,runtime} info/picocli/picocli org/jline/jline-{reader,native,terminal,terminal-ffm}; do cp=$cp:$(jar "$x" "$(basename "$x")"); done
cp=$cp:$(find ~/.m2/repository/$g/js/js-isolate-* -name '*.jar' | sort -V | tail -1)
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
main="$out/classes/dev/jharness/cli/Runner.class"
if [ ! "$main" -nt "$here/Runner.java" ]; then
  rm -f "$main"
  javac -nowarn -proc:none -cp "$cp" -d "$out/classes" $(find "$src"/jharness-{events,config,security,net,process,llm,mcp,lsp,sandbox,agent,web,cli}/src/main/java -name '*.java' ! -name module-info.java) "$here/Runner.java"
  for m in events config process sandbox agent web cli; do [ ! -d "$src/jharness-$m/src/main/resources" ] || cp -r "$src/jharness-$m/src/main/resources/." "$out/classes"; done
  mkdir -p "$out/classes/dev/jharness/process/tools" && cp "$src"/examples/.jharness/tools/*.json "$out/classes/dev/jharness/process/tools"
  echo version=0.0.4 > "$out/classes/dev/jharness/events/version.properties"
fi
bun "$here/compare.ts" "$out" "$out/classes:$cp" "$@"
