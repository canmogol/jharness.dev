#!/bin/bash
# Signs a release (spec 218): writes FOLDER/release.json.sig, the 64 bytes of the Ed25519 signature over the bytes of FOLDER/release.json, and checks it with the
# public key named `release`, so that a wrong secret fails here and not at the users'. A manifest with the channel stable makes a release of what it names, so it is
# signed in a run for a pushed version tag alone, whatever the workflow wrote into it; one of a trial always.
# Usage: scripts/release-sign.sh FOLDER [KEYS]   KEYS: the public keys, a line each; assets/release-keys.txt unless a test has its own
#   RELEASE_SIGNING_KEY: the private key as PEM; GITHUB_EVENT_NAME, GITHUB_REF: what the run is for, which GitHub sets. Needs OpenSSL 3.
set -euo pipefail
[ $# -ge 1 ] || { echo "usage: scripts/release-sign.sh FOLDER [KEYS]" >&2; exit 2; }
folder=$1 keys=${2:-$(dirname "$0")/../assets/release-keys.txt}
die() { echo "release-sign.sh: $*" >&2; exit 1; }
channel=$(python3 -I "$(dirname "$0")/release-manifest.py" channel "$folder") || die "the channel of $folder/release.json can't be read"
case "$channel ${GITHUB_EVENT_NAME:-} ${GITHUB_REF:-}" in
  "trial "* | "stable push refs/tags/v"*) ;;
  *) die "$folder/release.json has the channel $channel, which only a pushed version tag may have; it wasn't signed" ;;
esac
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
public=$(awk '$1 == "release" { print $2 }' "$keys")
[ -n "$public" ] || die "$keys has no key named release"
printf -- '-----BEGIN PUBLIC KEY-----\n%s\n-----END PUBLIC KEY-----\n' "$public" > "$work/public.pem"
printf '%s\n' "$RELEASE_SIGNING_KEY" > "$work/private.pem"
openssl pkeyutl -sign -rawin -inkey "$work/private.pem" -in "$folder/release.json" -out "$work/sig" || die "RELEASE_SIGNING_KEY can't sign: it must be an Ed25519 key as PEM"
rm "$work/private.pem"
[ "$(wc -c < "$work/sig" | tr -d ' ')" = 64 ] || die "the signature isn't one of Ed25519"
openssl pkeyutl -verify -rawin -pubin -inkey "$work/public.pem" -in "$folder/release.json" -sigfile "$work/sig" > /dev/null ||
  die "the signature doesn't fit the key 'release' of $keys: RELEASE_SIGNING_KEY is another key"
(umask 022 && cat "$work/sig" > "$folder/release.json.sig")
echo "release-sign.sh: signed $folder/release.json with the key $(openssl base64 -d -A <<< "$public" | openssl dgst -sha256 -r | cut -c1-16)"
