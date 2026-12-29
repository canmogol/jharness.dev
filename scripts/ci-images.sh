#!/bin/bash
# The images that the job `container` needs from elsewhere (spec 247): Debian's part of ours, and the one whose folders scripts/in-container.sh uses. They are kept in
# FOLDER, which CI caches by the name that `key` gives, so that a day without Docker Hub or snapshot.debian.org holds up only a change of the pins.
# It checks nothing: every check runs on what it brings, wherever that came from. A release takes nothing from here.
# Usage: scripts/ci-images.sh key | FOLDER      It ends with 75 when something couldn't be fetched.
set -euo pipefail
cd "$(dirname "$0")/.."
from=$(sed -n 's/^IMAGE=${JHARNESS_TEST_IMAGE:-\(.*\)}$/\1/p' scripts/in-container.sh)
packages=$(scripts/image.sh --name) kept=jharness-test-system:kept
[ -n "$from" ] && [ $# -eq 1 ] || { echo "usage: scripts/ci-images.sh key | FOLDER" >&2; exit 2; }
if [ "$1" = key ]; then echo "$packages-$(sha256sum <<< "$from" | cut -c1-16)" | tr : -; exit; fi
folder=$1 whole=yes
mkdir -p "$folder"
[ ! -s "$folder/images.tar.gz" ] || docker load -i "$folder/images.tar.gz"
if ! docker image inspect "$kept" > /dev/null 2>&1; then
  whole=no
  for n in 1 2 3; do
    if docker pull -q "$from"; then break; fi
    [ "$n" -lt 3 ] || { echo "::error::$from couldn't be fetched, three times. Nothing was checked: run the job again later"; exit 75; }
    sleep 20
  done
  docker tag "$from" "$kept"
fi
docker image inspect "$packages" > /dev/null 2>&1 || whole=no
code=0
scripts/image.sh --packages || code=$?
[ $code != 75 ] || echo "::error::Debian's packages for the image couldn't be fetched, three times. Nothing was checked: run the job again later"
[ $code = 0 ] || exit $code
[ $whole = yes ] || docker save "$kept" "$packages" | gzip -1 > "$folder/images.tar.gz"
[ -z "${GITHUB_ENV:-}" ] || echo "JHARNESS_TEST_IMAGE=$kept" >> "$GITHUB_ENV"
