#!/bin/bash
# Checks JHarness's image as a pod would run it (spec 247, AC-15): its own user, a read-only root with three folders to write in, no capability, the two profiles
# of containers/. Usage: scripts/image-check.sh IMAGE ARCHIVE      ARCHIVE is what scripts/image.sh made the image from
#
# - The programs are the archive's, byte for byte, and say the version of package.json; nothing in the image gives its user more rights than it has.
# - The license text of every Debian package is in it, and JHarness's own notices.
# - Agent code, git and ripgrep work; nothing that has ended stays behind, which a control without the image's init shows can be seen.
# - On a terminal, Ctrl-Z stops JHarness only where a shell can go on with it.
# - SIGTERM ends a session in the middle of a run with 143 within 15 seconds, and the session can be resumed.
#
# It needs Docker and, where the machine has AppArmor, the profile loaded: sudo apparmor_parser -r containers/jharness.apparmor. No model is called.
# Its containers and volumes have a name of their own and go at the end.
set -euo pipefail
[ $# -eq 2 ] || { echo "usage: scripts/image-check.sh IMAGE ARCHIVE" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
image=$1 archive=$2 target=$(basename "$2" .tar.gz)
version=$("$root/scripts/release-version.sh" --current)
name=jharness-image-check-$$
work=$(mktemp -d)
clean() {
  docker rm -f "$name" > /dev/null 2>&1 || true
  docker volume rm -f "$name-work" "$name-home" "$name-tmp" > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap clean EXIT
fail() { echo "image-check: $*" >&2; exit 1; }
ok() { echo "ok   $*"; }

pod=(--read-only --cap-drop ALL --security-opt no-new-privileges --security-opt "seccomp=$root/containers/jharness.seccomp.json" --memory 1g --memory-swap 1g
  -v "$name-work:/work" -v "$name-home:/home/jharness" -v "$name-tmp:/tmp")
[ ! -e /sys/module/apparmor/parameters/enabled ] || pod+=(--security-opt apparmor=jharness)
in_image() { docker run --rm -i "${pod[@]}" --entrypoint /bin/sh "$image" -euc "$1"; }

# What it is made of.
said=$(docker run --rm "${pod[@]}" "$image" --version)
[ "$said" = "jharness $version" ] || fail "--version says \"$said\", not \"jharness $version\""
[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}} {{.Config.User}}' "$image")" = "$version 1000:1000" ] ||
  fail "the label's version or the user is another"
tar -xzf "$archive" -C "$work" "$target"
for f in jharness jharness-engine; do
  want=$(sha256sum < "$work/$target/$f")
  [ "$(in_image "sha256sum < /usr/local/bin/$f")" = "$want" ] || fail "$f isn't the archive's"
done
for f in LICENSE THIRD-PARTY-NOTICES.md third-party-licenses/bun/LGPL-2.1.txt; do
  in_image "cat /usr/share/doc/jharness/$f" | cmp -s - "$work/$target/$f" || fail "$f isn't the archive's"
done
for f in install-node.sh jharness.seccomp.json jharness.apparmor; do
  in_image "cat /usr/local/share/jharness/$f" | cmp -s - "$root/containers/$f" || fail "$f isn't the repository's"
done
ok "the version, the archive's programs and notices, and the profiles with their script"
in_image '
  [ "$(id -u):$(id -g):$(id -G)" = 1000:1000:1000 ] || { echo "runs as $(id)"; exit 1; }
  [ "$PWD:$HOME" = /work:/home/jharness ] || { echo "starts in $PWD, with the home $HOME"; exit 1; }
  for d in / /usr /etc /var /var/tmp /opt; do if touch "$d/x" 2> /dev/null; then echo "$d can be written"; exit 1; fi; done
  for d in /work /home/jharness /tmp; do touch "$d/x" && rm "$d/x"; done
  found=$(find / -xdev \( -type f -perm /6000 -o -type f -path "/usr/*" -perm /022 -o -type f -path "/etc/*" -perm /022 \) 2> /dev/null || true)
  [ -z "$found" ] || { echo "set-user-ID or writable by others: $found"; exit 1; }
  grep -q "^CapEff:.0*$" /proc/self/status' || fail "the user, its folders or its rights"
ok "user 1000, a read-only root, three folders to write in, and nothing that gives more rights"
# The texts that a copyright file only refers to come with base-files, in common-licenses.
in_image '
  n=0
  for p in $(dpkg-query -W -f "\${Package}\n"); do
    n=$((n + 1)); [ -s "/usr/share/doc/$p/copyright" ] || { echo "$p has no license text"; exit 1; }
  done
  [ "$n" -gt 80 ]
  for l in $(cat /usr/share/doc/*/copyright | grep -oE "/usr/share/common-licenses/(L?GPL|Apache|Artistic|MPL)[A-Za-z0-9.+-]*[A-Za-z0-9]" | sort -u); do
    [ -s "$l" ] || { echo "$l is missing"; exit 1; }
  done
  echo "ok   the license texts of $n Debian packages; $(bwrap --version), $(git --version), $(rg --version | head -1), $(tini --version | cut -d" " -f1-3)"' ||
  fail "a license text is missing"

# A session: work, then a run that is ended for its time, so that what lay above it is left to the init, then runs that go on until somebody stops them.
js() { printf '{"reply":"```js\\n%s\\n```"}\n' "$1"; }
spin='while (true) {}'
{
  js "const g = JSON.parse(api.git({op: 'status'})), r = JSON.parse(api.grep({pattern: 'hel+o'})); api.writeFile('said.txt', [6 * 7, 'git ' + g.exitCode, 'rg ' + r.matches.length].join(' | '))"
  js "$spin"
  js "api.writeFile('later.txt', 'on')"
  for _ in 1 2 3 4 5 6 7 8; do js "$spin"; done
} > "$work/replies"
{ js "api.writeFile('again.txt', api.readFile('said.txt'))"; echo '{"reply":"Went on."}'; } > "$work/more"
in_image 'cat > /home/jharness/replies' < "$work/replies"
in_image 'cat > /home/jharness/more; mkdir -p /home/jharness/.jharness /work/p; cd /work/p; git init -q -b main .; echo hello > a.txt
  echo "{\"sandbox\": {\"main\": {\"sandbox.MaxCPUTime\": \"3s\"}}}" > /home/jharness/.jharness/settings.json' < "$work/more"

# start ENTRYPOINT...: the session in the background, until its first run has been ended and the next goes on.
start() {
  local entry=$1
  shift
  docker run -d --name "$name" "${pod[@]}" --entrypoint "$entry" "$image" "$@" --cwd /work/p --replay /home/jharness/replies --mode auto --output stream-json -p go > /dev/null
  for _ in $(seq 120); do
    if docker exec "$name" test -e /work/p/later.txt 2> /dev/null; then sleep 1; return; fi
    sleep 0.5
  done
  docker logs "$name" | tail -20 >&2
  fail "the session didn't get to its third step"
}
ended() { docker exec "$name" sh -c 'cat /proc/[0-9]*/stat 2> /dev/null | sed "s/.*) //" | grep -c "^Z"' || true; }

start /usr/local/bin/jharness
left=$(ended)
docker rm -f "$name" > /dev/null
[ "$left" -gt 0 ] || fail "the control without an init left no ended process, so the check below would prove nothing"
in_image 'rm -rf /work/p/later.txt /work/p/said.txt'

start /usr/bin/tini -- /usr/local/bin/jharness
[ "$(docker exec "$name" cat /proc/1/comm)" = tini ] || fail "tini isn't the first process"
said=$(docker exec "$name" cat /work/p/said.txt)
[ "$said" = "42 | git 0 | rg 1" ] || fail "agent code, git and ripgrep said: $said"
ok "agent code, git and ripgrep"
[ "$(ended)" = 0 ] || fail "$(ended) ended processes are left"
ok "no ended process is left, with $left in the control without an init"

began=$(date +%s)
docker kill -s TERM "$name" > /dev/null
code=$(timeout 30 docker wait "$name") || fail "SIGTERM didn't end it in 30 seconds"
took=$(($(date +%s) - began))
[ "$code" = 143 ] && [ "$took" -le 15 ] || fail "SIGTERM ended it with $code after $took s"
docker rm "$name" > /dev/null
docker run --rm "${pod[@]}" "$image" --cwd /work/p --resume --replay /home/jharness/more --mode auto -p "go on" > "$work/out" 2> "$work/err" ||
  { cat "$work/out" "$work/err" >&2; fail "the session can't be resumed"; }
[ "$(in_image 'cat /work/p/again.txt')" = "42 | git 0 | rg 1" ] && grep -q "Went on" "$work/out" || { cat "$work/out" "$work/err" >&2; fail "the resumed session did nothing"; }
ok "SIGTERM ends it with 143 after $took s, and the session goes on when resumed"

# Ctrl-Z on a real terminal, under the image's init and in a shell.
printf '%s\n' '{"reply":"Heard you, José."}' '{"reply":"Heard you, José."}' > "$work/spoken"
in_image 'cat > /home/jharness/spoken; mkdir -p /home/jharness/.jharness
  echo "{\"projects\": {\"/work/p\": {\"trusted\": true, \"date\": \"2026-01-01\", \"tools\": {}}}}" > /home/jharness/.jharness/trusted.json' < "$work/spoken"
python3 -I "$root/scripts/ctrl-z.py" "$name" docker run -it --name "$name" "${pod[@]}" "$image" || fail "Ctrl-Z"
ok "Ctrl-Z stops nothing under the init, and in a shell of the container it does, until fg"

# The image's own entry point, which the runs above named by hand to have a control.
[ "$(docker image inspect --format '{{json .Config.Entrypoint}} {{json .Config.Cmd}}' "$image")" = '["/usr/bin/tini","--","/usr/local/bin/jharness"] null' ] || fail "another entry point"
echo "image-check: pass"
