#!/bin/sh
# Runs the built programs once each way that a user does, without a terminal, a model or a network: scripts/smoke.sh FOLDER, such as bin/here. Everything happens
# in a temporary home, which every call names: the program takes the home from the user database, not from $HOME.
set -eu
jh=$(cd "$1" && pwd)/jharness
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/home" "$work/ws"
echo "hello from the workspace" > "$work/ws/a.txt"
fail() { echo "smoke: $*" >&2; exit 1; }
# has WHAT TEXT: the last output has the text.
has() { grep -qF -- "$2" "$work/out" || { cat "$work/out" "$work/err" >&2; fail "$1: no \"$2\""; }; }
run() { "$jh" "$@" --home "$work/home" --cwd "$work/ws" > "$work/out" 2> "$work/err" || { cat "$work/out" "$work/err" >&2; fail "$* exited $?"; }; }

"$jh" --home "$work/home" --version > "$work/out" && has "--version" "jharness "
"$jh" --home "$work/home" --help > "$work/out" && has "--help" "Commands:"
cat > "$work/replies" <<'EOF'
{"reply":"```js\napi.writeFile('b.txt', [typeof process, typeof fetch, api.readFile('a.txt').trim()].join(' '))\n```"}
{"reply":"It says hello."}
EOF
mkdir -p "$work/home/.jharness"
echo '{"permissions": {"mode": "accept-edits"}}' > "$work/home/.jharness/settings.json"
"$jh" --home "$work/home" --cwd "$work/ws" --replay "$work/replies" --output stream-json -p "read a.txt" > "$work/out" 2> "$work/err" || { cat "$work/out" "$work/err" >&2; fail "-p exited $?"; }
has "agent code" '"type":"loop.result"'
has "the reply" "It says hello."
[ "$(cat "$work/ws/b.txt")" = "undefined undefined hello from the workspace" ] || fail "agent code wrote $(cat "$work/ws/b.txt")"
run log last && has "log" "turn.completed"
run usage --json last && has "usage" '"requests":2'
run tools check && has "tools" "All tool files are valid."
"$jh" models --home "$work/home" > "$work/out" && has "models" "whisper-base-en"
# The page is served to who has its link, and Ctrl-C ends it.
"$jh" view last --quiet --home "$work/home" --cwd "$work/ws" > "$work/out" 2> "$work/err" &
view=$!
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do grep -q "^Open " "$work/out" && break; sleep 0.25; done
url=$(sed -n 's/^Open \([^ ]*\) .*/\1/p' "$work/out")
curl -fsS --noproxy '*' "$url" > "$work/page" || { kill "$view"; fail "the page isn't served at $url"; }
grep -q "<title>" "$work/page" || { kill "$view"; fail "no page"; }
[ "$(curl -s --noproxy '*' -o /dev/null -w '%{http_code}' "${url%%\?*}app.js")" = 403 ] || { kill "$view"; fail "a file is served without the token"; }
kill -TERM "$view"
status=0
wait "$view" || status=$?
[ "$status" = 143 ] || fail "view ended with $status, not 143"
echo "smoke: pass"
