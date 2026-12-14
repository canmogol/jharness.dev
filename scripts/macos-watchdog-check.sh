#!/bin/sh
# Spec 138, D-173: checks scripts/macos-watchdog.sh and scripts/macos-rerun.sh against a stand-in gh that answers from
# JSON shaped like GitHub's (filtered with jq, as gh --jq does) and records cancels and reruns. Run by the lint job.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"
fails=0

# A job: NAME LABEL STATUS CONCLUSION RUNNER (- for none).
job() {
  c=null r=null
  [ "$4" = - ] || c="\"$4\""
  [ "$5" = - ] || r="\"$5\""
  printf '{"name": "%s", "labels": ["%s"], "status": "%s", "conclusion": %s, "runner_name": %s}' "$1" "$2" "$3" "$c" "$r"
}
jobs() {
  out=$1
  shift
  printf '{"total_count": %s, "jobs": [' "$#" > "$out"
  sep=""
  for j in "$@"; do
    printf '%s%s' "$sep" "$j" >> "$out"
    sep=", "
  done
  printf ']}\n' >> "$out"
}

cat > "$work/bin/gh" <<'EOF'
#!/bin/sh
# The stand-in gh: "api URL --jq FILTER" answers from $FAKE; "run cancel|rerun" is recorded.
next() {
  n=$(cat "$FAKE/$1.n" 2>/dev/null || echo 0)
  set -- "$1" $(cat "$FAKE/$1.seq")
  i=$((n + 2))
  [ "$i" -le "$#" ] || i=$#
  eval "name=\${$i}"
  echo $((n + 1)) > "$FAKE/$1.n"
  echo "$FAKE/$name.json"
}
# A fixture named error.json stands for a failed call: gh prints the error body and exits 1.
fail_if_error() {
  case "$1" in
    */error.json) echo '{"message": "Server Error", "status": "502"}'; exit 1 ;;
  esac
}
case "$1" in
  api)
    case "$2" in
      */actions/runs/"$RUN"/jobs* | */actions/runs/"$RUN"/attempts/*) f=$(next mine) ;;
      */actions/runs\?status=in_progress*) f=$FAKE/runs.json ;;
      */actions/runs\?status=queued*) f=$FAKE/queued-runs.json ;;
      */actions/runs/*/jobs*) f=$(next others) ;;
      */actions/runs/"$RUN") f=$FAKE/run.json ;;
      */actions/workflows/*/runs*) f=$FAKE/newest.json ;;
      *) echo "stand-in gh: unexpected $2" >&2; exit 1 ;;
    esac
    fail_if_error "$f"
    jq -r "$4" "$f"
    ;;
  run) echo "$*" >> "$FAKE/calls" ;;
  *) echo "stand-in gh: unexpected $1" >&2; exit 1 ;;
esac
EOF
chmod +x "$work/bin/gh"

# Fixtures.
f=$work/fx
mkdir -p "$f"
wd=$(job "macOS runner watchdog" ubuntu-24.04 in_progress - "GitHub Actions 1")
jobs "$f/queued.json" "$wd" "$(job "build (macos-aarch64) / JVM tests" macos-26 queued - -)" "$(job "build (macos-aarch64) / native smoke" macos-26 queued - -)"
jobs "$f/one-started.json" "$wd" "$(job "build (macos-aarch64) / JVM tests" macos-26 queued - -)" "$(job "build (macos-aarch64) / native smoke" macos-26 in_progress - "GitHub Actions 2")"
jobs "$f/unplaced-done.json" "$wd" "$(job "build (macos-aarch64) / JVM tests" macos-26 completed cancelled -)"
jobs "$f/busy.json" "$(job a macos-26 in_progress - r1)" "$(job b macos-26 in_progress - r2)" "$(job c macos-26 in_progress - r3)" \
  "$(job d macos-26 in_progress - r4)" "$(job e macos-26 in_progress - r5)" "$(job linux ubuntu-24.04 in_progress - r6)"
jobs "$f/idle.json" "$(job a macos-26 in_progress - r1)" "$(job linux ubuntu-24.04 in_progress - r6)"
jobs "$f/all-cancelled.json" "$(job wd ubuntu-24.04 completed cancelled "GitHub Actions 1")" \
  "$(job "build (macos-aarch64) / JVM tests" macos-26 completed cancelled -)" "$(job "build (macos-aarch64) / native smoke" macos-26 completed cancelled -)"
jobs "$f/some-unplaced.json" "$(job "build (macos-aarch64) / macos-aarch64" ubuntu-24.04 completed failure "GitHub Actions 1")" \
  "$(job "build (macos-aarch64) / JVM tests" macos-26 completed success r1)" "$(job "build (macos-aarch64) / native smoke" macos-26 completed cancelled -)"
jobs "$f/real-failure.json" "$(job "build (macos-aarch64) / JVM tests" macos-26 completed failure r1)" \
  "$(job "build (macos-aarch64) / native smoke" macos-26 completed cancelled -)"
jobs "$f/all-ran.json" "$(job "build (macos-aarch64) / JVM tests" macos-26 completed cancelled r1)"
echo '{"workflow_runs": [{"id": 7}]}' > "$f/runs.json"
echo '{"workflow_runs": [{"id": 42}, {"id": 8}]}' > "$f/queued-runs.json"

# watchdog CASE MINE-SEQ OTHERS-SEQ EXPECT-CANCELS [MIN-POLLS [OUTPUT]]: the watchdog must also exit 0.
watchdog() {
  rm -f "$f"/*.n "$f/calls"
  echo "$2" > "$f/mine.seq"
  echo "$3" > "$f/others.seq"
  code=0
  PATH="$work/bin:$PATH" FAKE=$f REPO=o/r RUN=42 WAIT=3 STEP=1 PAUSE=0 GH_TOKEN=x sh "$root/scripts/macos-watchdog.sh" > "$f/out" 2>&1 || code=$?
  got=0
  [ ! -f "$f/calls" ] || got=$(grep -c "run cancel 42" "$f/calls" || true)
  polls=$(cat "$f/mine.n")
  if [ "$got" = "$4" ] && [ "$polls" -ge "${5:-0}" ] && [ "$code" = 0 ] && ! grep -q "Illegal number\|unexpected" "$f/out" &&
    { [ -z "${6:-}" ] || grep -q "$6" "$f/out"; }; then
    echo "ok   watchdog: $1"
  else
    echo "FAIL watchdog: $1 (cancels $got, wanted $4; polls $polls; exit $code)"
    cat "$f/out"
    fails=$((fails + 1))
  fi
}
watchdog "queued past the limit cancels once" "queued" "idle" 1
watchdog "a job that starts exits without cancelling" "queued queued one-started" "idle" 0
watchdog "a job placed at the limit is seen by the last check" "queued queued queued one-started" "idle" 0
watchdog "a job GitHub cancelled unplaced isn't a start" "unplaced-done" "idle" 1
watchdog "slots held by other runs don't count" "queued" "busy busy busy busy busy busy busy busy busy busy busy busy idle" 1 9
# Spec 162: a failed API call is tried again, then reported as unknown; it never fails the check or cancels the run.
watchdog "an API error is tried three times, then unknown and no cancel" "error error error queued" "idle" 0 3 "is unknown"
watchdog "an API error that clears on a retry goes on" "error queued" "idle" 1 2
watchdog "a job seen after an API error exits without cancelling" "queued error one-started" "idle" 0
watchdog "an API error counting other runs' jobs counts as not busy" "queued" "error" 1

# rerun CASE EVENT CONCLUSION ATTEMPT BRANCH NEWEST MINE EXPECT (none, all or failed)
rerun() {
  rm -f "$f"/*.n "$f/calls"
  printf '{"event": "%s", "conclusion": "%s", "run_attempt": %s, "head_branch": "%s", "workflow_id": 9}\n' "$2" "$3" "$4" "$5" > "$f/run.json"
  printf '{"workflow_runs": [{"id": %s}]}\n' "$6" > "$f/newest.json"
  echo "$7" > "$f/mine.seq"
  PATH="$work/bin:$PATH" FAKE=$f REPO=o/r RUN=42 GH_TOKEN=x sh "$root/scripts/macos-rerun.sh" > "$f/out" 2>&1 || echo "exit $?" >> "$f/out"
  got=none
  if grep -q "run rerun 42 --failed" "$f/calls" 2>/dev/null; then got=failed; elif grep -q "run rerun 42" "$f/calls" 2>/dev/null; then got=all; fi
  if [ "$got" = "$8" ] && ! grep -q "^exit" "$f/out"; then
    echo "ok   rerun: $1"
  else
    echo "FAIL rerun: $1 (got $got, wanted $8)"
    cat "$f/out"
    fails=$((fails + 1))
  fi
}
rerun "a run the watchdog cancelled starts again" pull_request cancelled 1 138-x 42 all-cancelled all
rerun "a job GitHub never placed starts again, alone" pull_request failure 2 138-x 42 some-unplaced failed
rerun "not after the third attempt" pull_request cancelled 3 138-x 42 all-cancelled none
rerun "not a superseded run" pull_request cancelled 1 138-x 43 all-cancelled none
rerun "not a macOS job that ran and failed" pull_request failure 1 138-x 42 real-failure none
rerun "not when every job had a runner" pull_request cancelled 1 138-x 42 all-ran none
rerun "not a push to master" push cancelled 1 master 42 all-cancelled none
rerun "not a release branch" pull_request cancelled 1 release-v0.2.0 42 all-cancelled none
rerun "not a success" pull_request success 1 138-x 42 all-ran none

[ "$fails" -eq 0 ] || { echo "$fails case(s) failed" >&2; exit 1; }
echo "all cases passed"
