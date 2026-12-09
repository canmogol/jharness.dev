#!/bin/sh
# Spec 116, D-149: cancels this ci-macos run when its macOS job is still waiting for a runner after WAIT seconds
# (default 300). Needs GH_TOKEN (actions: write), REPO and RUN.
set -eu
wait=${WAIT:-300}
step=10
waited=0
while [ "$waited" -lt "$wait" ]; do
  status=$(gh api "repos/$REPO/actions/runs/$RUN/jobs" --jq '[.jobs[] | select(.name | startswith("build (macos")) | .status] | first // "queued"')
  case "$status" in
    queued | waiting | pending | requested) ;;
    *)
      echo "macOS job is $status after ${waited}s"
      exit 0
      ;;
  esac
  sleep "$step"
  waited=$((waited + step))
done
msg="No macOS runner took the job within $((wait / 60)) minutes, so this run was cancelled. Check this commit on a local macOS machine before merging (D-149)."
echo "$msg"
echo "$msg" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
gh run cancel "$RUN" --repo "$REPO"
