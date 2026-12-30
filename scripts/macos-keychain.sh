#!/bin/bash
# A keychain with the release's Developer ID certificate, for the time of one step (spec 218).
# Usage: scripts/macos-keychain.sh create KEYCHAIN   makes it, has it searched, and prints the SHA-1 of its one Developer ID certificate, for codesign --sign
#          MACOS_CERTIFICATE_P12: the certificate and its key as base64 of a .p12; MACOS_CERTIFICATE_PASSWORD: that file's password
#        scripts/macos-keychain.sh delete KEYCHAIN   deletes it, if it is there
set -euo pipefail
if [ $# -ne 2 ]; then
  echo "usage: scripts/macos-keychain.sh create|delete KEYCHAIN" >&2
  exit 2
fi
keychain=$2
case "$1" in
  create) ;;
  delete)
    [ ! -e "$keychain" ] || security delete-keychain "$keychain"
    exit 0 ;;
  *) echo "macos-keychain.sh: create or delete, not $1" >&2; exit 2 ;;
esac
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Nobody needs this password again: the keychain is open until it is deleted, or for an hour.
password=$(head -c 24 /dev/urandom | base64)
security create-keychain -p "$password" "$keychain" >&2
security set-keychain-settings -lut 3600 "$keychain" >&2
security unlock-keychain -p "$password" "$keychain" >&2
printf '%s' "$MACOS_CERTIFICATE_P12" | base64 --decode > "$work/certificate.p12"
security import "$work/certificate.p12" -f pkcs12 -k "$keychain" -P "$MACOS_CERTIFICATE_PASSWORD" -T /usr/bin/codesign >&2
rm "$work/certificate.p12"
# Without it macOS asks, in a window, whether codesign may use the key.
security set-key-partition-list -S apple-tool:,apple: -k "$password" "$keychain" > /dev/null
# codesign looks for the authority's certificate in the keychains that are searched; the user's others stay among them.
searched=()
while IFS= read -r line; do
  line=${line#*\"}
  searched+=("${line%\"*}")
done < <(security list-keychains -d user)
security list-keychains -d user -s "$keychain" ${searched[@]+"${searched[@]}"} >&2
found=$(security find-identity -v -p codesigning "$keychain")
ids=$(awk '/"Developer ID Application: / { print $2 }' <<< "$found")
[[ "$ids" =~ ^[0-9A-F]{40}$ ]] || { echo "macos-keychain.sh: MACOS_CERTIFICATE_P12 must hold one Developer ID Application certificate that is valid, with its key" >&2; exit 1; }
echo "$ids"
