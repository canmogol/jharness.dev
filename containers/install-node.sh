#!/bin/sh
# Puts JHarness's two security profiles on this node (or Docker machine), so that its sandbox works in the containers that name them. What they open, and why, is in
# docs/containers.md. Run it as root, from whatever sets the node up, with the two files beside it. It asks nothing of the network and restarts nothing.
#
#   install-node.sh             installs both; again, it changes nothing, or brings an older version up to date
#   install-node.sh --check     changes nothing; says what is missing, and ends with 1 then
#   install-node.sh --remove    takes both away, unless a container still runs under one
#   --kubelet FOLDER            the kubelet's folder, if it isn't /var/lib/kubelet
#   --root FOLDER               the node's file system, if this runs in a container that has it there (kubernetes/node-profiles.yaml)
set -eu
PATH=$PATH:/usr/sbin:/sbin # where a normal user's sudo or cloud-init may not look
umask 022
# Started through a link, the two files are still beside the script itself.
here=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
do=install kubelet=/var/lib/kubelet root=''
while [ $# -gt 0 ]; do
  case $1 in
    --check) do=check ;;
    --remove) do=remove ;;
    --kubelet|--root)
      case ${2:-} in /*) ;; *) echo "install-node.sh: $1 needs a folder, from / on" >&2; exit 2 ;; esac
      if [ "$1" = --root ]; then root=${2%/}; else kubelet=${2%/}; fi
      shift ;;
    *) sed -n 's/^#   //p' "$0" >&2; exit 2 ;;
  esac
  shift
done
fail() { echo "install-node.sh: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "run it as root"
for f in jharness.seccomp.json jharness.apparmor; do
  [ -r "$here/$f" ] || fail "$here/$f isn't there: the script needs the two files beside it, all three of one version"
done

seccomp=$kubelet/seccomp/jharness.json
profile=/etc/apparmor.d/jharness
securityfs=$root/sys/kernel/security/apparmor
new=''
trap 'rm -f "$new"' EXIT
# A shell that a signal ends does nothing at its end, unless it ends itself.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
# The node's own parser, as it fits the node's kernel.
parser() { if [ -n "$root" ]; then chroot "$root" apparmor_parser "$@"; else apparmor_parser "$@"; fi; }
apparmor=no
if [ "$(cat "$root/sys/module/apparmor/parameters/enabled" 2>/dev/null)" = Y ]; then apparmor=yes; fi

# The profile as the node's parser takes it: AppArmor 3 has neither the rules' version 4.0 nor the word userns, and doesn't restrict what the word allows.
form() {
  said=$(parser --version 2>/dev/null) || fail "this node has AppArmor, but no apparmor_parser: install the package apparmor"
  major=$(echo "$said" | sed -n 's/.* version \([0-9][0-9]*\)\..*/\1/p')
  case $major in
    '' | 0 | 1 | 2) fail "this node's AppArmor is too old: $(echo "$said" | head -n 1). It needs version 3 or later" ;;
    3) sed -e 's|^abi <abi/4\.0>,$|abi <abi/3.0>,|' -e '/^  userns,$/d' "$here/jharness.apparmor" ;;
    *) cat "$here/jharness.apparmor" ;;
  esac
}
# place PATH < TEXT: whole or not at all, and only where it differs.
place() {
  new=$(mktemp "$root$(dirname "$1")/.jharness.XXXXXX")
  cat > "$new"
  if cmp -s "$new" "$root$1"; then rm -f "$new"; echo "is there:  $1"; return; fi
  chmod 644 "$new"
  mv -f "$new" "$root$1"
  echo "installed: $1"
}
loaded() { grep -q '^jharness (enforce)$' "$securityfs/profiles" 2>/dev/null; }

missing=0
no() { echo "MISSING $*"; missing=1; }
check() {
  if cmp -s "$here/jharness.seccomp.json" "$root$seccomp"; then echo "ok      $seccomp"
  elif [ -e "$root$seccomp" ]; then no "$seccomp is another version than this script's: run it without --check"
  else no "$seccomp: run this script without --check"; fi
  if [ "$apparmor" = yes ]; then
    text=$(form)
    if [ ! -e "$root$profile" ]; then no "$profile, which the node loads at each start: run this script without --check"
    elif [ "$text" = "$(cat "$root$profile")" ]; then echo "ok      $profile"
    else no "$profile is another version than this script's: run it without --check"; fi
    if loaded; then echo "ok      the AppArmor profile jharness is loaded"
    else no "the AppArmor profile jharness isn't loaded: apparmor_parser -r $profile"; fi
  else
    echo "ok      this node has no AppArmor: leave appArmorProfile out of the pods that run on it"
  fi
  # The second is Debian's own.
  for s in user.max_user_namespaces kernel.unprivileged_userns_clone; do
    n=$(cat "$root/proc/sys/$(echo $s | tr . /)" 2>/dev/null) || continue
    if [ "$n" -gt 0 ]; then echo "ok      $s is $n"; else no "$s is 0, so nobody can make a user namespace: set it above 0 with sysctl"; fi
  done
}

case $do in
  install)
    mkdir -p "$root$kubelet/seccomp"
    place "$seccomp" < "$here/jharness.seccomp.json"
    if [ "$apparmor" = yes ]; then
      text=$(form)
      # Loaded first: what the node refuses isn't left in the folder that it loads at each start.
      printf '%s\n' "$text" | parser -r -K || fail "this node's AppArmor doesn't take the profile"
      printf '%s\n' "$text" | place "$profile"
    fi
    check
    [ $missing = 0 ] || exit 1
    echo "Next, tell Kubernetes which nodes have the profiles: kubectl label node NAME jharness.dev/profiles=1" ;;
  check)
    check
    exit $missing ;;
  remove)
    if [ "$apparmor" = yes ] && loaded; then
      # What runs under a profile that goes would run on without any.
      n=$(cat "$root"/proc/[0-9]*/attr/current 2>/dev/null | grep -Ec '^(.*//&)?jharness( |//&)') || true
      [ "$n" = 0 ] || fail "$n processes run under the AppArmor profile jharness, and would go on without one: end those containers first"
      printf jharness > "$securityfs/.remove"
      echo "unloaded:  the AppArmor profile jharness"
    fi
    for f in "$seccomp" "$profile"; do
      if [ -e "$root$f" ]; then rm -f "$root$f"; echo "removed:   $f"; fi
    done
    echo "Next, take the label away: kubectl label node NAME jharness.dev/profiles-" ;;
esac
