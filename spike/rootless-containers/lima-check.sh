#!/bin/bash
# arm64 confirmation of the chain (no proxy bridge: no Java 25 here; the pull runs with the VM's network).
set -u
cd $HOME; mkdir -p ws/.jharness sess/tmp .ssh .cache/jh-containers; echo SECRET > .ssh/id_test
A="/usr/bin/bwrap --die-with-parent --new-session --unshare-ipc --unshare-pid --unshare-uts --unshare-cgroup-try NET --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --bind $HOME/ws $HOME/ws --ro-bind $HOME/ws/.jharness $HOME/ws/.jharness --bind $HOME/sess/tmp $HOME/sess/tmp --bind $HOME/.cache/jh-containers $HOME/.cache/jh-containers --tmpfs $HOME/.ssh --tmpfs /run/user --dev-bind /dev/net/tun /dev/net/tun --chdir $HOME/ws"
chain() { local net=$1; shift; podman unshare ${A/NET/$net} -- python3 $HOME/sess/userns-mapper.py 65537 -- "$@"; }
echo "== single-UID podman inside the plain sandbox (unshare-all):"
bwrap --unshare-all --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp --bind $HOME/.cache/jh-containers $HOME/.cache/jh-containers --ro-bind /dev/null /etc/subuid --ro-bind /dev/null /etc/subgid -- sh -c 'unshare -Ur cat /proc/self/uid_map'
echo "== pull (network shared for this step only):"
chain "" $HOME/sess/inner-podman-full.sh pull -q docker.io/library/postgres:17-alpine docker.io/library/alpine:3.20 2>&1 | tail -2
echo "== postgres in the chain, no network:"
timeout 60 bash -c "$(declare -f chain); A='$A'; chain --unshare-net $HOME/sess/inner-podman-full.sh run --rm --network=none -e POSTGRES_PASSWORD=pw postgres:17-alpine" 2>&1 | grep -m1 "ready to accept"
echo "== umount of the hidden folder from B, and direct network:"
chain --unshare-net sh -c "python3 $HOME/sess/try-umount.py $HOME/.ssh; curl -s -m4 https://example.com >/dev/null; echo direct-net rc=\$?; uname -m"
