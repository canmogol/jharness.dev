#!/bin/sh
# Spec 116, D-149: cancels this ci-macos run when no macOS job of it has a runner after WAIT seconds (default 300).
# Spec 138, D-173: the run has several macOS jobs; once any has a runner, the rest are waiting for this account's macOS
# slots, not for GitHub, so the watchdog exits. Seconds while other runs of this repository hold SLOTS (default 5,
# GitHub's limit of macOS jobs at once on the Free plan) or more running macOS jobs don't count. The jobs are checked
# once more before cancelling, so a job that gets a runner at the limit (GitHub places waiting jobs again after about
# 300 s) isn't cancelled. Needs GH_TOKEN (actions: write), REPO and RUN; STEP (default 10) is the poll interval.
# Spec 162: an API call that fails or answers something other than a count is tried TRIES times (default 3, PAUSE
# seconds apart, default 5); then the count is "unknown". An unknown start ends the watchdog without cancelling (it
# can't tell a stuck runner from a GitHub error; GitHub cancels a job it can't place after 15 minutes, and
# ci-macos-rerun starts that run again); an unknown
# count of other runs' jobs counts as not busy, and so does a failed list of other runs, which isn't retried.
set -eu
wait=${WAIT:-300}
step=${STEP:-10}
slots=${SLOTS:-5}
tries=${TRIES:-3}
pause=${PAUSE:-5}
macos='select(any(.labels[]?; startswith("macos")))'

# count URL FILTER: the number FILTER gives for URL's answer, or "unknown" after TRIES failed or non-numeric answers.
count() {
  i=1
  while :; do
    if out=$(gh api "$1" --jq "$2" 2>/dev/null); then
      case "$out" in
        '' | *[!0-9]*) ;;
        *) echo "$out"; return 0 ;;
      esac
    fi
    [ "$i" -lt "$tries" ] || break
    i=$((i + 1))
    sleep "$pause"
  done
  echo unknown
}

# This run's macOS jobs that have a runner (in progress, or done after running).
started() {
  count "repos/$REPO/actions/runs/$RUN/jobs?per_page=100" "[.jobs[] | $macos | select((.runner_name // \"\") != \"\")] | length"
}

# Running macOS jobs of this repository's other runs. A run with a queued job is listed as queued, not in progress.
busy() {
  n=0
  for r in $(for s in in_progress queued; do
    gh api "repos/$REPO/actions/runs?status=$s&per_page=100" --jq ".workflow_runs[] | select(.id != $RUN) | .id" 2>/dev/null |
      grep -E '^[0-9]+$' || true
  done); do
    c=$(count "repos/$REPO/actions/runs/$r/jobs?per_page=100" "[.jobs[] | $macos | select(.status == \"in_progress\")] | length")
    [ "$c" = unknown ] || n=$((n + c))
  done
  echo "$n"
}

waited=0
while :; do
  st=$(started)
  if [ "$st" = unknown ]; then
    msg="The watchdog couldn't read this run's jobs from the GitHub API after $tries tries, so whether a macOS runner took one is unknown; it stops without cancelling the run."
    echo "$msg"
    echo "$msg" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
    exit 0
  fi
  if [ "$st" -gt 0 ]; then
    echo "A macOS job has a runner (counted wait ${waited}s)"
    exit 0
  fi
  if [ "$waited" -ge "$wait" ]; then
    break
  fi
  b=$(busy)
  if [ "$b" -ge "$slots" ]; then
    echo "Other runs of this repository hold $b macOS jobs; waiting for a slot doesn't count"
  else
    waited=$((waited + step))
  fi
  sleep "$step"
done
msg="No macOS runner took a job of this run within $((wait / 60)) minutes, so this run was cancelled. ci-macos-rerun starts it again (twice at most, D-173); after that, check this commit on a local macOS machine before merging (D-149)."
echo "$msg"
echo "$msg" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
gh run cancel "$RUN" --repo "$REPO"
