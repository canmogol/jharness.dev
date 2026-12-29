#!/bin/bash
# Checks containers/install-node.sh on this machine (spec 247, AC-05): what it installs, that it can run again, what --check finds missing, and --remove.
# It changes the machine, so it is for CI's runners and other machines nobody else uses, and it takes away what it installed. Run it as root:
#   sudo scripts/node-check.sh
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
[ "$(id -u)" = 0 ] || { echo "node-check: run it as root" >&2; exit 2; }
work=$(mktemp -d)
under='' namespaces=$(cat /proc/sys/user/max_user_namespaces)
clean() {
  echo "$namespaces" > /proc/sys/user/max_user_namespaces
  [ -z "$under" ] || kill "$under" 2> /dev/null || true
  "$script" --remove > /dev/null 2>&1 || true
  rm -rf "$work"
}
script=$root/containers/install-node.sh
seccomp=/var/lib/kubelet/seccomp/jharness.json profile=/etc/apparmor.d/jharness
# Whoever has them needs them.
[ ! -e "$seccomp" ] && [ ! -e "$profile" ] || { echo "node-check: this machine has the profiles already; take them away first: $script --remove" >&2; exit 2; }
trap clean EXIT
fail() { echo "node-check: $*" >&2; cat "$work/out" >&2; exit 1; }
# run CODE WORD... : the script's exit code. says TEXT: its output has a line that starts so.
run() { local want=$1 code=0; shift; "$script" "$@" > "$work/out" 2>&1 || code=$?; [ "$code" = "$want" ] || fail "install-node.sh $* ended with $code, not $want"; }
says() { grep -qF -- "$1" "$work/out" || fail "it doesn't say: $1"; }
apparmor=no
[ "$(cat /sys/module/apparmor/parameters/enabled 2> /dev/null)" != Y ] || apparmor=yes
loaded() { grep -q '^jharness (enforce)$' /sys/kernel/security/apparmor/profiles; }

! loaded 2> /dev/null || printf jharness > /sys/kernel/security/apparmor/.remove
run 1 --check
says "MISSING $seccomp"
[ $apparmor = no ] || { says "MISSING $profile"; says "MISSING the AppArmor profile jharness isn't loaded"; }
[ ! -e "$seccomp" ] || fail "--check installed something"
echo "ok   --check on a node without the profiles"

run 0
cmp "$seccomp" "$root/containers/jharness.seccomp.json"
[ "$(stat -c '%a %u' "$seccomp")" = "644 0" ] || fail "$seccomp has other rights"
if [ $apparmor = yes ]; then
  loaded || fail "the profile isn't loaded"
  [ "$(stat -c '%a %u' "$profile")" = "644 0" ] || fail "$profile has other rights"
  # Only the two lines that AppArmor 3 can't read may differ.
  other=$(diff "$profile" "$root/containers/jharness.apparmor" | grep '^[<>]' || true)
  case $(apparmor_parser --version | head -n 1) in
    *" version 3."*) [ "$other" = $'< abi <abi/3.0>,\n> abi <abi/4.0>,\n>   userns,' ] || fail "the form for AppArmor 3 has other lines: $other" ;;
    *) [ -z "$other" ] || fail "the profile isn't the repository's: $other" ;;
  esac
  # As at the node's start, from the file.
  apparmor_parser -r -K "$profile"
fi
run 0 --check
before=$(stat -c '%Y %i' "$seccomp" "$profile" 2> /dev/null || true)
run 0
says "is there:  $seccomp"
[ "$(stat -c '%Y %i' "$seccomp" "$profile" 2> /dev/null || true)" = "$before" ] || fail "the second run wrote the files again"
[ -z "$(find "$(dirname "$seccomp")" "$(dirname "$profile")" -name '.jharness.*')" ] || fail "a temporary file is left"
echo "ok   it installs, and a second run changes nothing"

echo '{}' > "$seccomp"
run 1 --check
says "MISSING $seccomp is another version"
if [ $apparmor = yes ]; then
  echo '# older' >> "$profile"
  run 1 --check
  says "MISSING $profile is another version"
  printf jharness > /sys/kernel/security/apparmor/.remove
  run 1 --check
  says "MISSING the AppArmor profile jharness isn't loaded"
fi
echo 0 > /proc/sys/user/max_user_namespaces
run 1
says "MISSING user.max_user_namespaces is 0"
echo "$namespaces" > /proc/sys/user/max_user_namespaces
run 0
run 0 --check
echo "ok   it finds and repairs another version and an unloaded profile, and names namespaces that are turned off"

if [ $apparmor = yes ]; then
  python3 -I -c 'import os; open("/proc/self/attr/apparmor/exec", "w").write("exec jharness"); os.execv("/bin/sleep", ["sleep", "60"])' &
  under=$!
  for _ in $(seq 50); do grep -q '^jharness' "/proc/$under/attr/current" && break; sleep 0.1; done
  run 1 --remove
  says "1 processes run under the AppArmor profile jharness"
  loaded && [ -e "$profile" ] || fail "it took the profile from a process that runs under it"
  kill "$under"
  wait "$under" || true
  under=''
fi
run 0 --remove
[ ! -e "$seccomp" ] && [ ! -e "$profile" ] || fail "a file is left"
[ $apparmor = no ] || ! loaded || fail "the profile is still loaded"
run 0 --remove
echo "ok   --remove takes both away, but not from under a process"

# Nodes that this machine isn't: one without AppArmor, and one whose AppArmor is too old. In a folder of their own.
mkdir -p "$work/node" "$work/bin"
run 0 --root "$work/node"
says "this node has no AppArmor"
cmp "$work/node$seccomp" "$root/containers/jharness.seccomp.json"
[ ! -e "$work/node/etc" ] || fail "it installed AppArmor's on a node without"
run 0 --root "$work/node" --kubelet /opt/kubelet
[ -e "$work/node/opt/kubelet/seccomp/jharness.json" ] || fail "--kubelet didn't count"
if [ $apparmor = yes ]; then
  printf '#!/bin/sh\necho "AppArmor parser version 2.13.3"\n' > "$work/bin/apparmor_parser"
  chmod +x "$work/bin/apparmor_parser"
  PATH=$work/bin:$PATH run 1
  says "AppArmor is too old: AppArmor parser version 2.13.3"
  ! loaded || fail "it loaded something"
fi
run 2 --kubelet
mkdir "$work/links" "$work/alone"
ln -s "$script" "$work/links/install"
"$work/links/install" --root "$work/node" > "$work/out" 2>&1 || fail "it doesn't work through a link"
cp "$script" "$work/alone/"
code=0
"$work/alone/install-node.sh" > "$work/out" 2>&1 || code=$?
[ $code = 1 ] || fail "without its files it ended with $code"
says "jharness.seccomp.json isn't there: the script needs the two files beside it"
# A signal in the middle of writing: this cmp stands in for a slow one.
printf '#!/bin/sh\nsleep 1\nexit 1\n' > "$work/bin/cmp"
chmod +x "$work/bin/cmp"
for s in HUP:129 INT:130 TERM:143; do
  # Python, as a shell has a program in the background ignore INT.
  code=0
  PATH=$work/bin:$PATH python3 -I -c 'import signal, subprocess, sys, time
p = subprocess.Popen(sys.argv[2:])
time.sleep(0.5)
p.send_signal(getattr(signal, "SIG" + sys.argv[1]))
sys.exit(p.wait())' "${s%:*}" "$script" --root "$work/node" > "$work/out" 2>&1 || code=$?
  [ "$code" = "${s#*:}" ] || fail "SIG${s%:*} ended it with $code"
  [ -z "$(find "$work/node" -name '.jharness.*')" ] || fail "SIG${s%:*} left a temporary file"
done
rm "$work/bin/cmp"
echo "ok   through a link, without its files, and ended by a signal"
echo "ok   nodes without AppArmor, or with one that is too old"
echo "node-check: pass ($([ $apparmor = no ] && echo "no AppArmor" || apparmor_parser --version | head -n 1), kernel $(uname -r))"
