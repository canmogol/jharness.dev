#!/bin/sh
# The spike's full chain, run as the unprivileged user: podman's rootless user namespace (A, with
# /etc/subuid ranges) -> bubblewrap with ChildSandbox's binds (no user namespace of its own, so the
# ranges stay) -> the JHarness proxy bridge -> a nested user namespace B (locks bubblewrap's mounts)
# -> the command (podman in root mode, inner-podman-full.sh). Usage: chain.sh <command...>
exec podman unshare $(cat $HOME/sess/bwrap-A.args) -- $(cat $HOME/sess/bridge.cmd) python3 $HOME/sess/userns-mapper.py 65537 -- "$@"
