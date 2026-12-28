#!/bin/bash
# Runs a command in a container as a pod would have it: no capability, no new privileges, a normal user, Docker's own limits on /proc and
# /sys, and the two profiles of containers/ (spec 247). For the job `container` and for scripts/container-check.py.
#
#   scripts/in-container.sh [--seccomp FILE|default] [--apparmor NAME|default] [--as USER] [--memory SIZE] [--cpus N] [--name NAME] [--cgroupns host] [--pid host] [--mount FROM:TO] [--env NAME=VALUE]... COMMAND...
#
# The programs in it are this machine's: /usr, but for /usr/sbin, and /opt are mounted read-only, so that a test finds the same tools inside as outside, and is
# skipped in neither or in both. The image only gives the rest of a system's folders. The home and this checkout are the same too; /tmp and
# /var/tmp are the container's own, on disk. It needs Docker, and the AppArmor profile loaded, where the machine has AppArmor:
#   sudo apparmor_parser -r containers/jharness.apparmor
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=${JHARNESS_TEST_IMAGE:-ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09}
seccomp=$ROOT/containers/jharness.seccomp.json apparmor=jharness user=$(id -u):$(id -g) memory=6g env=() more=()
if [ -n "${JAVA_HOME:-}" ]; then env+=(-e "JAVA_HOME=$JAVA_HOME"); fi
while [ $# -gt 1 ]; do
  case $1 in
    --seccomp) seccomp=$2 ;;
    --apparmor) apparmor=$2 ;;
    --as) user=$2 ;;
    --memory) memory=$2 ;;
    --cpus) more+=(--cpus "$2") ;;
    --name) more+=(--name "$2") ;;
    --cgroupns) more+=(--cgroupns "$2") ;;
    --pid) more+=(--pid "$2") ;;
    --mount) more+=(-v "$2") ;;
    --env) env+=(-e "$2") ;;
    *) break ;;
  esac
  shift 2
done
options=(--security-opt no-new-privileges)
[ "$seccomp" = default ] || options+=(--security-opt "seccomp=$seccomp")
# A machine without AppArmor has no such profile, and Docker then refuses one by name.
if [ "$apparmor" != default ] && [ -e /sys/module/apparmor/parameters/enabled ]; then options+=(--security-opt "apparmor=$apparmor"); fi
mounts=(-v "$ROOT:$ROOT" -v "$HOME:$HOME")
# The programs once more, where root without its capabilities finds them: the home may be closed to it.
[ ! -e "$ROOT/bin/here" ] || mounts+=(-v "$(readlink -f "$ROOT/bin/here"):/jharness:ro")
# Not /usr as a whole, nor /usr/sbin: Docker puts its init there.
for d in /usr/*/ /opt /etc/passwd /etc/group /etc/alternatives /etc/ssl /etc/java* /etc/maven /etc/npmrc /etc/nodejs /etc/python3* /etc/ld.so.cache /etc/ld.so.conf /etc/ld.so.conf.d; do
  d=${d%/}
  [ ! -e "$d" ] || [ "$d" = /usr/sbin ] || mounts+=(-v "$d:$d:ro")
done
# The volumes for the temporary folders get the image's own mode, and go with the container. A user's runtime folder is there as on the machine: a test asks
# what of it a child sees.
exec docker run --rm --init --cap-drop ALL "${more[@]}" "${options[@]}" --user "$user" --memory "$memory" --memory-swap "$memory" \
  --tmpfs "/run/user/${user%%:*}:mode=700,uid=${user%%:*},gid=${user##*:}" "${mounts[@]}" -v /tmp -v /var/tmp -w "$PWD" -e HOME="$HOME" -e PATH="$PATH" -e CI="${CI:-}" "${env[@]}" "$IMAGE" "$@"
