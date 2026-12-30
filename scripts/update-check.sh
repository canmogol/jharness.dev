#!/bin/bash
# Checks `jharness update` on built programs (spec 218): scripts/update-check.sh FOLDER TARGET, such as bin/here linux-amd64.
#
# A jharness that differs from the release's only in where it looks for releases and in whose keys it trusts (test/support/updatemain.ts) updates itself from a
# folder's server on 127.0.0.1 to the programs in FOLDER, packed as for a release, on macOS signed as well, but without an identity. Then those go back and forth
# again.
# It needs about 1.5 GB under work/, not in /tmp, which may be small.
set -euo pipefail
bin=$(cd "$1" && pwd)
target=$2
cd "$(dirname "$0")/.."
. ./env.sh
mkdir -p work
work=$(mktemp -d "$PWD/work/update-check.XXXXXX")
server=
trap '[ -z "$server" ] || kill "$server" 2>/dev/null || true; rm -rf "$work"' EXIT
fail() { echo "update-check: $*" >&2; exit 1; }
newest=99.0.0 name=jharness-$target.tar.gz
at=$work/bin
mkdir -p "$at" "$work/home" "$work/releases" "$work/pack"

# The archive as scripts/package.sh and this system's tar make it, but of a version that is newer than this source's.
scripts/package.sh "$bin" "$target" "$work/dist" > /dev/null
tar -C "$work/pack" -xzf "$work/dist/$name"
rm -r "$work/dist"
version=$(sed -n 's/^  "version": "\(.*\)",*$/\1/p' package.json)
bill=$work/pack/jharness-$target/sbom.cdx.json
sed "s/\"version\": \"$version\"/\"version\": \"$newest\"/" "$bill" > "$work/bill"
cp "$work/bill" "$bill"
tar -C "$work/pack" -cf - "jharness-$target" | gzip -1 > "$work/$name"
rm -r "$work/pack"
files=$work/releases/download/v$newest
mkdir -p "$files"
if [ "$(uname -s)" = Darwin ]; then scripts/macos-sign.sh "$work/$name" - "$files" > /dev/null; rm "$work/$name"; else mv "$work/$name" "$files/"; fi
# A release has an archive for each system; the other two are only named here.
for t in linux-amd64 linux-aarch64 macos-aarch64; do [ -e "$files/jharness-$t.tar.gz" ] || ln "$files/$name" "$files/jharness-$t.tar.gz"; done
python3 -I scripts/release-manifest.py write "$newest" stable "$files" > /dev/null
bun test/support/releasefolder.ts "$work/releases" "$newest"

# With the flags of build.sh.
bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --disable-code-generation-from-strings=strict --outfile "$at/jharness" \
  test/support/updatemain.ts > /dev/null
cp "$bin/jharness-engine" "$at/jharness-engine"
# So that the two engines differ too; what follows the end of a program isn't loaded.
[ "$(uname -s)" = Darwin ] || echo "the engine before the update" >> "$at/jharness-engine"
old=$(cksum < "$at/jharness") old_engine=$(cksum < "$at/jharness-engine")
new=$(tar -xzOf "$files/$name" "jharness-$target/jharness" | cksum) new_engine=$(tar -xzOf "$files/$name" "jharness-$target/jharness-engine" | cksum)

bun test/support/folderserver.ts "$work/releases" > "$work/server" 2> "$work/server-errors" &
server=$!
for _ in $(seq 100); do grep -q "^[0-9]" "$work/server" && break; sleep 0.1; done
port=$(head -1 "$work/server")
if [ -z "$port" ]; then
  if kill -0 "$server" 2>/dev/null; then state="its process still runs"; else state="its process has ended"; fi
  fail "no server after 10 seconds; $state: $(cat "$work/server-errors")"
fi
export UPDATE_CHECK_BASE="http://127.0.0.1:$port" UPDATE_CHECK_KEYS="$work/releases/keys.txt"

# run CODE ARGS: `jharness update ARGS` ends with this code.
run() {
  local want=$1 code=0
  shift
  "$at/jharness" update --home "$work/home" "$@" > "$work/out" 2>&1 || code=$?
  [ "$code" = "$want" ] || fail "update $* ended with $code and not $want: $(cat "$work/out")"
}
says() { grep -qF -- "$1" "$work/out" || fail "no \"$1\" in: $(cat "$work/out")"; }
# in_place JHARNESS ENGINE: the programs in place have these checksums, and nothing half done lies beside them.
in_place() {
  [ "$(cksum < "$at/jharness")" = "$1" ] && [ "$(cksum < "$at/jharness-engine")" = "$2" ] || fail "other programs are in place"
  [ -z "$(find "$at" -name '.*.new' -o -name '.*.old' -o -name '.*.download')" ] || fail "something was left: $(ls -A "$at")"
}

run 0 --check
says "JHarness $newest is out"
in_place "$old" "$old_engine"

# One changed byte in the archive.
flip() { python3 -I - "$files/$name" <<'EOF'
import sys
with open(sys.argv[1], "r+b") as f:
    f.seek(1000)
    b = f.read(1)
    f.seek(1000)
    f.write(bytes([b[0] ^ 1]))
EOF
}
flip
run 1
says "the checksum of $name is wrong"
in_place "$old" "$old_engine"
flip

# A manifest that another key signed.
mv "$work/releases/keys.txt" "$work/before"
bun test/support/releasefolder.ts "$work/releases" "$newest"
mv "$work/releases/keys.txt" "$work/keys"
mv "$work/before" "$work/releases/keys.txt"
run 1
says "isn't by a key that this jharness trusts"
in_place "$old" "$old_engine"
mv "$work/keys" "$work/releases/keys.txt"

run 0
says "JHarness $newest is installed in"
in_place "$new" "$new_engine"
scripts/smoke.sh "$at" > /dev/null || fail "what was installed doesn't work"

# From here on it is the release's own program, which knows neither the server nor the test's keys.
run 0 --keys
[ "$(cut -d' ' -f1 "$work/out" | sort)" = "$(cut -d' ' -f2 assets/release-keys.txt | while read -r k; do echo "$k" | python3 -Ic 'import base64, hashlib, sys; print(hashlib.sha256(base64.b64decode(sys.stdin.read())).hexdigest()[:16])'; done | sort)" ] \
  || fail "the built program trusts other keys: $(cat "$work/out")"
run 0 --rollback
in_place "$old" "$old_engine"
run 0 --rollback
in_place "$new" "$new_engine"
"$at/jharness" log --home "$work/home" --cwd "$at" --all > /dev/null
[ "$(cat "$work"/home/.jharness/sessions/*/*.jsonl | grep -c '"type":"update\.\(refused\|installed\|rolled_back\)"')" = 5 ] || fail "not two refusals, one update and two rollbacks in the log"
echo "update-check: pass"
