#!/bin/sh
# Debian's part of the image (spec 247): the packages of one moment of Debian's archive, and the base brought up to it. containers/Dockerfile runs it, as root.
#   packages.sh SNAPSHOT                        SNAPSHOT such as 20261228T000000Z
#   packages.sh check SNAPSHOT LISTS RELEASE    only whether the lists in this folder are those of the moment, for a base of this Debian release, such as 13.8
#   packages.sh said FILE                       only what a failed `apt-get update` with these words means: 75 or 1
# It ends with 75 when something couldn't be fetched, and with 1 when what came isn't right: the first may be tried again, the second is a finding.
set -eu
fail() { echo "packages.sh: $*" >&2; exit 1; }

# The archive's signatures are checked by apt. Their age isn't, as an old moment's have run out by now; so an old but signed list could be given in place of the
# moment's. Debian says itself how long each list holds, a week at most, but for the main one, which changes only with a release such as 13.8.
check() {
  text=$(echo "$1" | sed -nE 's/^([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z$/\1-\2-\3 \4:\5:\6/p')
  [ -n "$text" ] || fail "$1 is no moment such as 20261228T000000Z"
  moment=$(date -u -d "$text" +%s)
  for suite in trixie trixie-updates trixie-security; do
    f=$(find "$2" -name "*_dists_${suite}_InRelease")
    [ -s "$f" ] || fail "no list of $suite"
    made=$(sed -n 's/^Date: //p' "$f") until=$(sed -n 's/^Valid-Until: //p' "$f")
    echo "$suite: made $made, valid until ${until:-the next release}"
    [ "$(date -u -d "$made" +%s)" -le "$moment" ] || fail "the list of $suite is newer than $1"
    if [ "$suite" = trixie ]; then
      release=$(sed -n 's/^Version: //p' "$f")
      [ "$(printf '%s\n' "$3" "$release" | sort -V | tail -n 1)" = "$release" ] || fail "the list of trixie is of $release, older than the base's $3"
    else
      [ -n "$until" ] || fail "the list of $suite doesn't say how long it holds"
      [ "$(date -u -d "$until" +%s)" -ge "$moment" ] || fail "the list of $suite had run out by $1: the server gave an older one"
    fi
  done
}
if [ "$1" = check ]; then check "$2" "$3" "$4"; exit; fi

# apt also says "is not signed" where a server answered with an error, so only words on a signature that it has read count, or on a list that isn't one.
said() {
  if grep -Eqi 'signature|NO_PUBKEY|clearsigned' "$1"; then fail "a list isn't signed by Debian"; fi
  exit 75
}
if [ "$1" = said ]; then said "$2"; fi

key=/usr/share/keyrings/debian-archive-keyring.pgp at=http://snapshot.debian.org/archive
# Signed, so plain HTTP is enough, and the base has no CA certificates yet.
{
  echo "deb [signed-by=$key] $at/debian/$1 trixie main"
  echo "deb [signed-by=$key] $at/debian/$1 trixie-updates main"
  echo "deb [signed-by=$key] $at/debian-security/$1 trixie-security main"
} > /tmp/pinned.list
# The base's own package sources stay as they are, for whoever builds an image on this one.
pinned() { apt-get -q -y -o Dir::Etc::SourceList=/tmp/pinned.list -o Dir::Etc::SourceParts=/dev/null -o Acquire::Check-Valid-Until=false -o Acquire::Retries=1 -o Acquire::http::Timeout=20 "$@"; }
export DEBIAN_FRONTEND=noninteractive
packages='bubblewrap ca-certificates git ripgrep tini'
if ! pinned -o APT::Update::Error-Mode=any update > /tmp/said 2>&1; then
  cat /tmp/said
  said /tmp/said
fi
cat /tmp/said
check "$1" /var/lib/apt/lists "$(cat /etc/debian_version)"
pinned --download-only upgrade || exit 75
# shellcheck disable=SC2086
pinned --download-only install --no-install-recommends $packages || exit 75
pinned upgrade
# shellcheck disable=SC2086
pinned install --no-install-recommends $packages
rm -rf /tmp/pinned.list /tmp/said /var/lib/apt/lists/* /var/cache/apt/* /var/log/apt /var/log/dpkg.log /var/log/alternatives.log
