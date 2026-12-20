#!/bin/sh
# Spec 181 (D-217): checks the TLA+ model of the session flow, tla/SessionFlow.tla, with TLC.
#   1. Downloads the pinned tla2tools.jar once into TLA_CACHE (default ~/.cache/jharness-tla) and checks its SHA-256
#      every run; a jar that doesn't match is refused.
#   2. Checks the model with tla/SessionFlow.cfg: every invariant and property must hold.
#   3. Checks it with tla/SessionFlowBefore.cfg and tla/SessionFlowLateEsc.cfg, the flow before spec 181's two Esc
#      fixes: TLC must find EscStops and EscOwnTurn violated there, so each property still tells the two flows apart.
# Needs Java 11 or later and curl. Usage: scripts/tlc-check.sh
set -eu

TLA_VERSION=v1.8.0
TLA_SHA256=b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7

root=$(cd "$(dirname "$0")/.." && pwd)
cache=${TLA_CACHE:-${HOME}/.cache/jharness-tla}
jar="$cache/$TLA_VERSION/tla2tools.jar"
work="$root/target/tlc"

sha256() {
    if command -v sha256sum > /dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    else
        shasum -a 256 "$1" | cut -d' ' -f1
    fi
}

if [ ! -f "$jar" ]; then
    mkdir -p "$cache/$TLA_VERSION"
    curl -fsSL -o "$jar.part" "https://github.com/tlaplus/tlaplus/releases/download/$TLA_VERSION/tla2tools.jar"
    mv "$jar.part" "$jar"
fi
got=$(sha256 "$jar")
if [ "$got" != "$TLA_SHA256" ]; then
    echo "tla2tools.jar $TLA_VERSION has SHA-256 $got, expected $TLA_SHA256: refused (delete $jar to download it again)" >&2
    exit 1
fi

mkdir -p "$work"
tlc() {
    # -metadir keeps TLC's state files out of the repository and -cleanup removes them after a run; -noGenerateSpecTE
    # writes no trace spec beside the model when a property fails (the trace is in the output).
    java -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers auto -cleanup -noGenerateSpecTE -metadir "$work/$1" -config "$root/tla/$1.cfg" "$root/tla/SessionFlow.tla"
}

echo "== SessionFlow.cfg: every invariant and property holds"
tlc SessionFlow

# A config of the flow before a spec 181 fix: TLC must find exactly this violation, so the property still tells the
# old flow from the fixed one.
broken() {
    echo "== $1.cfg: the flow before spec 181 must break $2"
    if out=$(tlc "$1" 2>&1); then
        printf '%s\n' "$out"
        echo "TLC found no violation with $1.cfg: $2 no longer tells the old flow from the fixed one" >&2
        exit 1
    fi
    if ! printf '%s\n' "$out" | grep -q "$3"; then
        printf '%s\n' "$out"
        echo "TLC failed with $1.cfg, but not on $2" >&2
        exit 1
    fi
    echo "$2 is violated there, as it must be"
}
broken SessionFlowBefore EscStops "Action property EscStops is violated"
broken SessionFlowLateEsc EscOwnTurn "Invariant EscOwnTurn is violated"
