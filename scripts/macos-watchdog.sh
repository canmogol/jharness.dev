#!/bin/sh
# Spec 116, D-149: cancels this ci-macos run when no macOS job of it has a runner after WAIT seconds (default 300).
# Spec 138, D-173: the run has several macOS jobs; once any has a runner, the rest are waiting for this account's macOS
# slots, not for GitHub, so the watchdog exits. Seconds while other runs of this repository hold SLOTS (default 5,
# GitHub's limit of macOS jobs at once on the Free plan) or more running macOS jobs don't count. The jobs are checked
# once more before cancelling, so a job that gets a runner at the limit (GitHub places waiting jobs again after about
# 300 s) isn't cancelled. Needs GH_TOKEN (actions: write), REPO and RUN; STEP (default 10) is the poll interval.
set -eu
wait=${WAIT:-300}
step=${STEP:-10}
slots=${SLOTS:-5}
macos='select(any(.labels[]?; startswith("macos")))'

# This run's macOS jobs that have a runner (in progress, or done after running).
started() {
  gh api "repos/$REPO/actions/runs/$RUN/jobs?per_page=100" --jq "[.jobs[] | $macos | select((.runner_name // \"\") != \"\")] | length"
}

# Running macOS jobs of this repository's other runs. A run with a queued job is listed as queued, not in progress.
busy() {
  n=0
  for r in $(for s in in_progress queued; do
    gh api "repos/$REPO/actions/runs?status=$s&per_page=100" --jq ".workflow_runs[] | select(.id != $RUN) | .id"
  done); do
    c=$(gh api "repos/$REPO/actions/runs/$r/jobs?per_page=100" --jq "[.jobs[] | $macos | select(.status == \"in_progress\")] | length")
    n=$((n + c))
  done
  echo "$n"
}

waited=0
while :; do
  if [ "$(started)" -gt 0 ]; then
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
