#!/usr/bin/env bash
# Compares the terminal's interface with the original's own: compare/tui/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE] [KIND]. KIND is editor (the line editor, key by
# key), text (what styles, wraps and measures text) or program (both programs in a pseudo-terminal, screen by screen); all of them when it isn't given.
# Needs what compare/session needs. PLANT=NAME puts a mistake into this port's side (see plants.ts), to show that the comparison finds it.
# ORIGINAL=PROGRAM is the original's own program, else tools/jharness/jharness, as scripts/build-jharness.sh builds it. CASE=FILE runs one case that differed again.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/"$1" -name "$2-[0-9]*.jar" | sort -V | tail -1; }
j=com/fasterxml/jackson/core; g=org/graalvm; cp=$HOME/.m2/repository/io/github/java-diff-utils/java-diff-utils/4.18/java-diff-utils-4.18.jar
for x in $j/jackson-core $j/jackson-databind $j/jackson-annotations org/jsoup/jsoup $g/sdk/{nativeimage,jniutils,nativebridge,collections,word} $g/polyglot/polyglot \
  $g/truffle/truffle-{api,compiler,enterprise,runtime} info/picocli/picocli org/jline/jline-{reader,native,terminal,terminal-ffm}; do cp=$cp:$(jar "$x" "$(basename "$x")"); done
cp=$cp:$(find ~/.m2/repository/$g/js/js-isolate-* -name '*.jar' | sort -V | tail -1)
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
main="$out/classes/dev/jharness/cli/Editor.class"
if [ ! "$main" -nt "$here/Editor.java" ]; then
  rm -f "$main"
  javac -nowarn -proc:none -cp "$cp" -d "$out/classes" $(find "$src"/jharness-{events,config,security,net,process,llm,mcp,lsp,sandbox,agent,web,cli}/src/main/java -name '*.java' ! -name module-info.java) "$here"/*.java
  for m in events config process sandbox agent web cli; do [ ! -d "$src/jharness-$m/src/main/resources" ] || cp -r "$src/jharness-$m/src/main/resources/." "$out/classes"; done
  mkdir -p "$out/classes/dev/jharness/process/tools" && cp "$src"/examples/.jharness/tools/*.json "$out/classes/dev/jharness/process/tools"
  echo version=0.0.4 > "$out/classes/dev/jharness/events/version.properties"
fi
bun "$here/compare.ts" "$out" "$out/classes:$cp" "$@"
