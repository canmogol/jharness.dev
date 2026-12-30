#!/bin/bash
# Fails unless a signing job of the release said whether it signed (spec 218). An output that is empty is also what a slip in the workflow gives, and would send a
# release out unsigned as if there were no secrets: so for a tag it must be true or false, and in a trial it is empty only when the job was skipped.
# Usage: scripts/release-signed.sh WHAT PUBLISH RESULT SIGNED   PUBLISH: true for a tag, false for a trial; RESULT and SIGNED: the job's result and its output
set -euo pipefail
[ $# -eq 4 ] || { echo "usage: scripts/release-signed.sh WHAT PUBLISH RESULT SIGNED" >&2; exit 2; }
case "$2/$3/$4" in
  true/success/true | true/success/false | false/success/true | false/success/false | false/skipped/) ;;
  *) echo "::error::$1: the signing job didn't say whether it signed (publish: '$2', its result: '$3', signed: '$4')" >&2; exit 1 ;;
esac
