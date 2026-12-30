#!/bin/bash
# Says whether a signing step of the release has its secrets (spec 218): prints sign=true, or sign=false with a warning, or fails.
# Usage: NAME=true|false... REQUIRE_SIGNING=true|false scripts/release-secrets.sh WHAT NAME...
#   Each NAME says whether that secret is set; the secrets themselves stay with the step that signs. Some set and some not is a mistake, and fails.
#   Where none is set the release goes out without this signature, unless REQUIRE_SIGNING, a variable of the repository, is true.
set -euo pipefail
[ $# -ge 2 ] || { echo "usage: scripts/release-secrets.sh WHAT NAME..." >&2; exit 2; }
what=$1
shift
case "${REQUIRE_SIGNING:-false}" in
  true | false) ;;
  *) echo "::error::$what: REQUIRE_SIGNING is true or false" >&2; exit 2 ;;
esac
missing="" set=0
for name in "$@"; do
  case "${!name:-}" in
    true) set=$((set + 1)) ;;
    false) missing="$missing $name" ;;
    *) echo "::error::$what: $name must be true or false: whether the secret is set, never its text" >&2; exit 2 ;;
  esac
done
if [ -z "$missing" ]; then
  echo "sign=true"
elif [ "$set" -gt 0 ]; then
  echo "::error::$what: only some secrets are set; missing:$missing" >&2
  exit 1
elif [ "${REQUIRE_SIGNING:-false}" = true ]; then
  echo "::error::$what: REQUIRE_SIGNING is true, and these secrets aren't set:$missing" >&2
  exit 1
else
  echo "::warning::$what: left out, as these secrets aren't set:$missing" >&2
  [ -z "${GITHUB_STEP_SUMMARY:-}" ] || echo "- $what: **not signed**, as no secret for it is set" >> "$GITHUB_STEP_SUMMARY"
  echo "sign=false"
fi
