#!/usr/bin/env python3
"""Spike helper, run as root of podman's rootless user namespace (A) inside bubblewrap: forks a child
into a new user and mount namespace (B), writes B's ID maps from A (no newuidmap, so no setuid
binary is needed under no-new-privs), then the child runs the command as root of B. Mounts made by
bubblewrap are locked in B, so nothing in B can unmount the tmpfs that hides the home's secrets.
Usage: userns-mapper.py <count> -- <command...>"""
import os, sys

count = int(sys.argv[1])
argv = sys.argv[3:]
r1, w1 = os.pipe()
r2, w2 = os.pipe()
pid = os.fork()
if pid == 0:
    os.close(w1 if False else r1); os.close(w2)
    os.unshare(os.CLONE_NEWUSER | os.CLONE_NEWNS)
    os.write(w1, b"u")
    os.read(r2, 1)
    os.setgroups([]); os.setresgid(0, 0, 0); os.setresuid(0, 0, 0)
    os.execvp(argv[0], argv)
os.close(w1); os.close(r2)
os.read(r1, 1)
with open(f"/proc/{pid}/uid_map", "w") as f:
    f.write(f"0 0 1\n1 1 {count - 1}\n")
with open(f"/proc/{pid}/gid_map", "w") as f:
    f.write(f"0 0 1\n1 1 {count - 1}\n")
os.write(w2, b"g")
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
