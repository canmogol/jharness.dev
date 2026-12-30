#!/bin/bash
# Signs the two programs in the macOS archive and packs them again (spec 218). It starts neither.
# Usage: scripts/macos-sign.sh ARCHIVE IDENTITY OUTDIR   writes OUTDIR/jharness-macos-aarch64.tar.gz
#          IDENTITY: the SHA-1 of a Developer ID certificate in a keychain that is searched; or -, which signs without one and without a timestamp, to see
#          whether the programs still work under the hardened runtime
#        scripts/macos-sign.sh --check FOLDER   fails unless both programs in FOLDER are signed as a release's are
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
name=jharness-macos-aarch64
die() { echo "macos-sign.sh: $*" >&2; exit 1; }

# What Apple's Gatekeeper asks of a Developer ID: the certificate's own mark and that of the authority that gave it.
developer_id="=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"

# holds FOLDER PROGRAM IDENTITY: the program is signed as it should be; IDENTITY - asks for no certificate and no timestamp.
holds() {
  local file=$1/$2 info
  if [ "$3" = - ]; then
    codesign --verify --strict "$file" || die "$2's signature doesn't hold"
  else
    codesign --verify --strict -R "$developer_id" "$file" || die "$2 isn't signed with a Developer ID, or its signature doesn't hold"
  fi
  info=$(codesign --display --verbose=4 "$file" 2>&1) || die "$2's signature can't be read: $info"
  grep -qxF "Identifier=dev.jharness.$2" <<< "$info" || die "$2 has another identifier than dev.jharness.$2"
  grep -Eq '^CodeDirectory .* flags=0x[0-9a-f]+\(([a-z-]+,)*runtime(,[a-z-]+)*\)' <<< "$info" || die "$2 is signed without the hardened runtime"
  [ "$3" = - ] || grep -q '^Timestamp=' <<< "$info" || die "$2 has no secure timestamp"
  codesign --display --entitlements - --xml "$file" 2> /dev/null | python3 -I -c '
import plistlib, sys
with open(sys.argv[1], "rb") as f:
    sys.exit(plistlib.load(f) != plistlib.loads(sys.stdin.buffer.read().rstrip(b"\0")))' "$root/scripts/macos/$2.entitlements" || die "$2 has other entitlements than scripts/macos/$2.entitlements"
}

if [ $# -eq 2 ] && [ "$1" = --check ]; then
  for p in jharness jharness-engine; do holds "$2" "$p" developer-id; done
  echo "macos-sign.sh: both programs in $2 have their Developer ID signature"
  exit 0
fi
[ $# -eq 3 ] && [ -n "$2" ] || { echo "usage: scripts/macos-sign.sh ARCHIVE IDENTITY OUTDIR, or --check FOLDER" >&2; exit 2; }
archive=$1 identity=$2 out=$3
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -C "$work" -xzf "$archive"
timestamp=--timestamp
[ "$identity" != - ] || timestamp=--timestamp=none
for p in jharness jharness-engine; do
  # codesign passes over options that come before --sign.
  codesign --sign "$identity" --force --options runtime "$timestamp" --identifier "dev.jharness.$p" --entitlements "$root/scripts/macos/$p.entitlements" "$work/$name/$p"
done
for p in jharness jharness-engine; do holds "$work/$name" "$p" "$identity"; done
# macOS's tar would add extended attributes, as pax headers and as files named ._NAME, and `jharness update` refuses both. ustar has no room for them, and the
# signature lies in the program itself.
COPYFILE_DISABLE=1 tar -C "$work" --format=ustar --no-xattrs --no-acls -czf "$work/$name.tar.gz" "$name"
python3 -I "$root/scripts/archive-headers.py" "$work/$name.tar.gz" macos-aarch64 || die "the new archive holds more than plain files and folders"
[ "$(tar -tzf "$work/$name.tar.gz" | sort)" = "$(tar -tzf "$archive" | sort)" ] || die "the new archive holds other files than $archive"
mkdir -p "$out"
mv "$work/$name.tar.gz" "$out/$name.tar.gz"
echo "$out/$name.tar.gz"
