#!/bin/bash
# Builds the programs into bin/TARGET (default: this system). Usage: ./build.sh [linux-x64|linux-arm64|darwin-arm64]...
# One machine builds for every target: `bun build --compile` downloads Bun for the others once.
set -euo pipefail
cd "$(dirname "$0")"
. ./env.sh
# JHarness starts in projects it doesn't trust: neither .env nor bunfig.toml is read there. The host never turns text into code.
SAFE="--no-compile-autoload-dotenv --no-compile-autoload-bunfig"
# A browser sends the viewer the cookies of every port on 127.0.0.1; Bun's own limit for a request's headers is 16 kB.
HEADERS="--compile-exec-argv=--max-http-header-size=393216"
STRICT="--disallow-code-generation-from-strings=strict"
here=$(uname -s | tr A-Z a-z)-$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')
bun check
for t in "${@:-$here}"; do
  mkdir -p "bin/$t"
  bun build --compile --bytecode $SAFE --target="bun-$t" --outfile "bin/$t/jharness-engine" src/engine/worker/main.ts > /dev/null
  bun build --compile $SAFE --target="bun-$t" --outfile "bin/$t/jsbox" src/engine/jsbox.ts > /dev/null
  if [ -e src/cli/main.ts ]; then bun build --compile --bytecode $SAFE $STRICT $HEADERS --target="bun-$t" --outfile "bin/$t/jharness" \
    src/cli/main.ts src/reviewer/worker.ts > /dev/null; fi # the second entry is a thread of the local reviewer's model
  echo "bin/$t"
done
ln -sfn "$here" bin/here
