#!/bin/bash
# Makes a worktree for one piece of work: scripts/worktree.sh BRANCH [BASE]. It lies in work/wt/BRANCH and shares the
# fetched tools, the original's source and the development packages.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd); b=$1; base=${2:-origin/master}
git -C "$root" fetch -q origin
git -C "$root" worktree add -q -b "$b" "$root/work/wt/$b" "$base"
for d in tools third_party node_modules; do ln -s "$root/$d" "$root/work/wt/$b/$d"; done
mkdir -p "$root/work/wt/$b/work"
echo "$root/work/wt/$b"
