#!/bin/sh
# Spec 138, D-173: starts a finished ci-macos run of a pull request again when GitHub gave one of its macOS jobs no
# runner: the watchdog cancelled the run (D-149), or GitHub cancelled a job it couldn't place. Only the newest run of
# the branch, only when no macOS job ran and failed (a real failure is never retried), and at most MAX_ATTEMPTS
# attempts in all (default 3). Needs GH_TOKEN (actions: write), REPO and RUN (the finished run).
set -eu
max=${MAX_ATTEMPTS:-3}
macos='select(any(.labels[]?; startswith("macos")))'

info=$(gh api "repos/$REPO/actions/runs/$RUN" --jq '[.event, .conclusion, .run_attempt, .head_branch, .workflow_id] | map(tostring) | join(" ")')
# shellcheck disable=SC2086 # the five words above, none with spaces
set -- $info
event=$1 conclusion=$2 attempt=$3 branch=$4 workflow=$5

skip() {
  echo "No rerun: $1"
  exit 0
}
[ "$event" = pull_request ] || skip "a $event run"
case "$branch" in release-*) skip "a release branch waits for its runner" ;; esac
case "$conclusion" in cancelled | failure) ;; *) skip "the run concluded $conclusion" ;; esac
[ "$attempt" -lt "$max" ] || skip "attempt $attempt of $max"
newest=$(gh api "repos/$REPO/actions/workflows/$workflow/runs?branch=$branch&event=pull_request&per_page=1" --jq '.workflow_runs[0].id')
[ "$newest" = "$RUN" ] || skip "run $newest is newer"

jobs="repos/$REPO/actions/runs/$RUN/attempts/$attempt/jobs?per_page=100"
failed=$(gh api "$jobs" --jq "[.jobs[] | $macos | select(.conclusion == \"failure\" or .conclusion == \"timed_out\")] | length")
[ "$failed" -eq 0 ] || skip "$failed macOS job(s) ran and failed"
unplaced=$(gh api "$jobs" --jq "[.jobs[] | $macos | select(.conclusion == \"cancelled\" and (.runner_name // \"\") == \"\")] | length")
[ "$unplaced" -gt 0 ] || skip "every macOS job had a runner"

placed=$(gh api "$jobs" --jq "[.jobs[] | $macos | select((.runner_name // \"\") != \"\")] | length")
if [ "$placed" -eq 0 ]; then
  echo "Attempt $attempt: no macOS job got a runner; starting the whole run again"
  gh run rerun "$RUN" --repo "$REPO"
else
  echo "Attempt $attempt: $unplaced macOS job(s) got no runner; starting the cancelled and failed jobs again"
  gh run rerun "$RUN" --failed --repo "$REPO"
fi
