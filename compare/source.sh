# Sourced by each run.sh right after `here=`: `src` becomes the original's source, which is the first argument when that is a folder with it, else what
# scripts/setup.sh fetches; and `out` the next argument.
src=$here/../../third_party/jharness
if [ -d "${1:-}/jharness-events" ]; then src=$1; shift; fi
case ${2:-} in ""|[0-9]*) ;; *) echo "$1 isn't a folder with the original's source" >&2; exit 2;; esac
[ $# -gt 0 ] || { echo "give a folder for what the comparison writes" >&2; exit 2; }
# The port follows 0.0.6, whose last part this is.
compgen -G "$src/specs/239-*" > /dev/null || { echo "$src isn't JHarness 0.0.6 or later: scripts/setup.sh fetches it, or give its folder" >&2; exit 2; }
src=$(cd "$src" && pwd); out=$1; shift
