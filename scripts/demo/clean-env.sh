#!/usr/bin/env bash
# Runs a command in the demo's clean setting (spec 208): every environment variable and exported function is dropped
# except the few variables below, so no real user name, home folder, machine name or setting reaches the recording.
# The API key stays in the environment only (never in an argument, a file or the screen).
#
#   scripts/demo/clean-env.sh CMD [ARG...]
#
# DEMO_ROOT (default /tmp/jharness-demo) holds the fresh HOME (DEMO_ROOT/demo) and the project copy (DEMO_ROOT/shop).
# JHARNESS, if set, becomes a script that runs that binary with --home on the fresh HOME: the binary takes the home folder
# from the system's user record, not from HOME, so without it a take would use the real user's ~/.jharness.
# DEMO_BIN, if set, is a folder of links to the recording's tools (VHS, ttyd, Chromium) put first on PATH.
set -euo pipefail

root=${DEMO_ROOT:-/tmp/jharness-demo}
# Keep the folders the tools were found in (Node, Java, ffmpeg); the rest of PATH goes.
path=""
for tool in node npm java; do
  if dir=$(command -v "$tool" 2>/dev/null); then
    dir=$(dirname "$dir")
    case ":$path:" in *":$dir:"*) ;; *) path="$path:$dir" ;; esac
  fi
done
path="${path#:}:/usr/local/bin:/usr/bin:/bin"
[ -n "${DEMO_BIN:-}" ] && path="$DEMO_BIN:$path"

keep_key=${ANTHROPIC_API_KEY:-}
keep_jh=${JHARNESS:-}
keep_java=${JAVA_HOME:-}
keep_lang=C.UTF-8
demo_tmp=${DEMO_TMP:-$root/tmp}
for name in $(compgen -e); do
  unset "$name" 2>/dev/null || true
done
# Exported functions (BASH_FUNC_name%%) aren't variables: drop them too, or they reach every child.
for name in $(compgen -A function); do
  unset -f "$name"
done

export HOME="$root/demo" USER=demo LOGNAME=demo PATH="$path" TERM=xterm-256color COLORTERM=truecolor LANG="$keep_lang"
export TMPDIR="$demo_tmp" PS1='$ ' HOSTNAME=demo SHELL=/bin/bash
[ -n "$keep_key" ] && export ANTHROPIC_API_KEY="$keep_key"
[ -n "$keep_java" ] && export JAVA_HOME="$keep_java"
unset keep_key
mkdir -p "$HOME" "$TMPDIR"
if [ -n "$keep_jh" ]; then
  export JHARNESS="$root/bin/jharness"
  mkdir -p "$root/bin"
  printf '#!/bin/bash\nexec %q --home %q "$@"\n' "$keep_jh" "$HOME" >"$JHARNESS"
  chmod 755 "$JHARNESS"
  # A caller that names the binary itself gets the script too.
  if [ "${1:-}" = "$keep_jh" ]; then
    set -- "$JHARNESS" "${@:2}"
  fi
fi
exec "$@"
