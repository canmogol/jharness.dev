#!/usr/bin/env bash
# Compares the api with the original's own HostApi on random sessions: compare/api/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE] [KIND].
# KIND is files, git, services, code, moves, or purpose: sessions in which both sides must differ, as the port refuses what the original does.
# Needs a JDK 25, git, rg, python3, the OS sandbox, and Jackson's three jars, jsoup and java-diff-utils 4.18 in ~/.m2 (building JHarness puts
# them there), or in the JARS variable. GraalVM's annotation and AgentIsolate have stand-ins.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/"$1" -name "$2-*.jar" | sort -V | tail -1; }
j=com/fasterxml/jackson/core
cp=${JARS:-$(jar $j/jackson-core jackson-core):$(jar $j/jackson-databind jackson-databind):$(jar $j/jackson-annotations jackson-annotations):$(jar org/jsoup/jsoup jsoup):$HOME/.m2/repository/io/github/java-diff-utils/java-diff-utils/4.18/java-diff-utils-4.18.jar}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
main="$out/classes/dev/jharness/sandbox/Answers.class"
if [ ! -e "$main" ] || [ -n "$(find "$here" -name '*.java' -newer "$main")" ]; then
  roots=$(printf "$src/jharness-%s/src/main/java:" events config security net process mcp lsp sandbox)
  javac -nowarn -proc:none -implicit:class -cp "$cp" -sourcepath "$roots" -d "$out/classes" "$here"/standins/*.java "$here/../host/standins/AgentIsolate.java" "$here/../security/AnyCase.java" "$here/Answers.java"
  cp -r "$src"/jharness-{config,events,process,sandbox}/src/main/resources/. "$out/classes"
  mkdir -p "$out/classes/dev/jharness/process/tools"
  cp "$src"/examples/.jharness/tools/*.json "$out/classes/dev/jharness/process/tools/"
fi
rm -f "$out/port"
python3 "$here/server.py" "$out/port" & server=$!
# For the proxies' sockets, whose paths must be short.
export COMPARE_NET=$(mktemp -d)
trap 'kill "$server" 2>/dev/null || true; rm -rf "$COMPARE_NET"' EXIT
for _ in $(seq 100); do [ -s "$out/port" ] && break; sleep 0.1; done
bun "$here/compare.ts" "$out" "$@"
java --enable-native-access=ALL-UNNAMED -cp "$out/classes:$cp" dev.jharness.sandbox.Answers "$out/questions" "$out/java"
chmod -R u+rwx "$out/tree" 2>/dev/null || true
rm -rf "$out/tree"
bun "$here/differ.ts" "$out"
