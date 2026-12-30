#!/bin/bash
# Fails unless the commit that is checked out in the current folder is on the server's master (spec 218): what is signed and published went through a pull request.
# It needs the whole history: in a shallow one a commit may look as if it weren't there.
set -euo pipefail
unknown() { echo "release-on-master.sh: whether this commit is on master can't be told: $*" >&2; exit 1; }
commit=$(git rev-parse --verify --quiet 'HEAD^{commit}') || unknown "there is no repository with a commit here"
[ "$(git rev-parse --is-shallow-repository)" = false ] || unknown "the history is cut short (fetch-depth: 0 fetches it all)"
# By its full name, as a tag or a branch may be called origin/master too.
master=$(git rev-parse --verify --quiet 'refs/remotes/origin/master^{commit}') || unknown "there is no refs/remotes/origin/master"
status=0
git merge-base --is-ancestor "$commit" "$master" || status=$?
case "$status" in
  0) ;;
  1) echo "release-on-master.sh: $commit isn't on master; a release is made of a commit that was merged" >&2; exit 1 ;;
  *) unknown "git merge-base exited $status" ;;
esac
