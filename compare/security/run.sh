#!/usr/bin/env bash
# Compares the port with JHarness's own Java classes on random questions: compare/security/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE].
# Needs a JDK 25 and Jackson's three jars in ~/.m2 (building JHarness puts them there), or in the JACKSON variable.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"
jar() { find ~/.m2/repository/com/fasterxml/jackson/core/"$1" -name "$1-*.jar" | sort -V | tail -1; }
cp=${JACKSON:-$(jar jackson-core):$(jar jackson-databind):$(jar jackson-annotations)}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
export XDG_CONFIG_HOME=$out/tree/ws/xdg
bun "$here/compare.ts" "$out" "$@"
if [ ! -e "$out/classes/dev/jharness/security/Answers.class" ]; then
  javac -nowarn -proc:none -cp "$cp" -d "$out/classes" "$src"/jharness-events/src/main/java/dev/jharness/events/*.java \
    "$src"/jharness-config/src/main/java/dev/jharness/config/{Environment,Glob}.java \
    "$src"/jharness-security/src/main/java/dev/jharness/security/*.java "$here/AnyCase.java" "$here/Answers.java"
fi
java -cp "$out/classes:$cp" dev.jharness.security.Answers "$out/questions.json" "$out/java"
bun "$here/differ.ts" "$out"
