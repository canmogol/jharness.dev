#!/bin/bash
# Has Apple notarize the two programs of a signed macOS archive (spec 218), and prints the notary's log. Any answer but "Accepted" fails.
# The ticket stays with Apple, where a Mac asks for it: a program outside an app bundle can't carry one.
# Usage: scripts/macos-notarize.sh ARCHIVE
#   NOTARY_API_KEY_P8 (the text of the key's file), NOTARY_API_KEY_ID, NOTARY_API_ISSUER_ID: an App Store Connect API key
set -euo pipefail
[ $# -eq 1 ] || { echo "usage: scripts/macos-notarize.sh ARCHIVE" >&2; exit 2; }
name=jharness-macos-aarch64
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/programs"
tar -C "$work" -xzf "$1"
mv "$work/$name/jharness" "$work/$name/jharness-engine" "$work/programs/"
ditto -c -k --keepParent "$work/programs" "$work/programs.zip"
printf '%s\n' "$NOTARY_API_KEY_P8" > "$work/key.p8"
credentials=(--key "$work/key.p8" --key-id "$NOTARY_API_KEY_ID" --issuer "$NOTARY_API_ISSUER_ID")
code=0
xcrun notarytool submit "$work/programs.zip" "${credentials[@]}" --wait --timeout 40m --output-format json > "$work/answer.json" || code=$?
cat "$work/answer.json"
echo
# field NAME: a text in the answer, or nothing.
field() {
  python3 -I -c '
import json, sys
try:
    with open(sys.argv[1], encoding="utf-8") as f:
        value = json.load(f).get(sys.argv[2])
except (ValueError, AttributeError):
    value = None
print(value if isinstance(value, str) else "")' "$work/answer.json" "$1"
}
id=$(field id)
status=$(field status)
# Also when it was accepted: there may be warnings.
if [ -n "$id" ]; then
  xcrun notarytool log "$id" "${credentials[@]}" || echo "macos-notarize.sh: no log for $id" >&2
fi
if [ "$code" != 0 ] || [ "$status" != Accepted ]; then
  echo "macos-notarize.sh: not notarized: the notary says '$status' (notarytool exited $code)" >&2
  exit 1
fi
echo "macos-notarize.sh: notarized, submission $id"
