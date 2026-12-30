#!/usr/bin/env bash
# Compares the port's rules for child processes with JHarness's own Java classes on random questions:
#   compare/process/run.sh [JHARNESS_SOURCE] OUT [SEED] [SIZE] [PART]
# PART is child (runs, the default), git, pattern, tools, search or time (git calls that run out of time or are stopped).
# Needs a JDK 25 and Jackson's three jars in ~/.m2 (building JHarness puts them there), or in
# the JACKSON variable.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); . "$here/../source.sh"; seed=${1:-1}; size=${2:-1}; part=${3:-child}
case $part in child) main=Answers;; git) main=GitAnswers;; pattern) main=PatternAnswers;; tools) main=ToolsAnswers;; search) main=SearchAnswers;; time) main=TimeAnswers;; *) echo "no part $part" >&2; exit 2;; esac
jar() { find ~/.m2/repository/com/fasterxml/jackson/core/"$1" -name "$1-*.jar" | sort -V | tail -1; }
jsoup=$(find ~/.m2/repository/org/jsoup/jsoup -name "jsoup-*.jar" 2>/dev/null | sort -V | tail -1) # only so that net compiles
cp=${JACKSON:-$(jar jackson-core):$(jar jackson-databind):$(jar jackson-annotations)}${jsoup:+:$jsoup}
mkdir -p "$out/classes"
out=$(cd "$out" && pwd)
if [ ! "$out/classes/dev/jharness/process/$main.class" -nt "$here/$main.java" ]; then
  # Only what the questions reach: some of the rest needs more libraries.
  roots=$(printf "$src/jharness-%s/src/main/java:" events config security net process)
  javac -nowarn -proc:none -implicit:class -cp "$cp" -sourcepath "$roots" -d "$out/classes" "$here/$main.java" "$here/../security/AnyCase.java" $([ "$part" != time ] || echo "$here/GitAnswers.java")
fi
# What Maven puts beside the classes.
mkdir -p "$out/classes/dev/jharness/process/tools"
cp "$src"/examples/.jharness/tools/*.json "$out/classes/dev/jharness/process/tools/"
cp "$src/jharness-process/src/main/resources/dev/jharness/process/tools-shipped.txt" "$out/classes/dev/jharness/process/"
bun "$here/$part.ts" "$out" "$seed" "$size"
java -cp "$out/classes:$cp" "dev.jharness.process.$main" "$out/questions.json" "$out/java"
if [ -e "$out/tmp" ]; then rm -rf "$(cat "$out/tmp")" 2>/dev/null || { chmod -R u+rwx "$(cat "$out/tmp")"; rm -rf "$(cat "$out/tmp")"; }; fi
bun "$here/differ.ts" "$out"
