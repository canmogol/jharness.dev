#!/bin/bash
# Runs a command with a memory limit of its own: scripts/capped.sh [SIZE] COMMAND... (default 4G). Past it only this command
# ends. Without it one runaway test can take the whole terminal session with it, and every other builder's work.
set -euo pipefail
size=4G; [[ $1 =~ ^[0-9]+[MG]$ ]] && { size=$1; shift; }
[ "$(uname -s)" = Linux ] || exec "$@"
exec systemd-run --user --scope --quiet --collect -p "MemoryMax=$size" -p MemorySwapMax=0 -- "$@"
