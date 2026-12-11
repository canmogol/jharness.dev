#!/bin/sh
# Spec 138: what holds a macOS runner's memory before a native build. Native Image sizes its heap from the machine's
# total memory when CI is set, so memory other processes hold pushes the build into swap and slow GCs.
set -u
echo "memory: $(($(sysctl -n hw.memsize) / 1048576)) MB, swap: $(sysctl -n vm.swapusage)"
vm_stat | grep -E 'Pages (free|active|inactive|speculative|wired|purgeable|occupied by compressor)|File-backed|Anonymous|Swapouts'
echo "largest processes (RSS MB):"
ps -axo rss=,comm= | sort -rn | head -8 | awk '{ printf "%7d  %s\n", $1 / 1024, $2 }'
