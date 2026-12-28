#!/usr/bin/env python3
"""Makes containers/jharness.seccomp.json, the system call filter of a container in which JHarness's own sandbox works (spec 247).

It is Docker's default profile, as it applies to a container without capabilities on x86-64 and ARM64, and five names more, which
bubblewrap needs. Docker's file is kept in scripts/seccomp/ with its license, from github.com/moby/profiles at the commit below. The
result is in the runtime's own format, so that Docker and the runtime below a kubelet read the same file.

  seccomp-profile.py write [--without NAME] [FILE]   writes the profile, for a test without one of the five names; "-" is standard output
  seccomp-profile.py check [ROOT]                    fails when Docker's file or the profile isn't what it should be, byte for byte (lint)
  seccomp-profile.py upstream                        says whether Docker's default has changed since that commit; asks github.com,
                                                     or JHARNESS_SECCOMP_LATEST for a test
"""
import hashlib
import json
import os
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE, PROFILE = "scripts/seccomp/moby-default.json", "containers/jharness.seccomp.json"
COMMIT, SHA256 = "9ee3204f0d0c", "3320527d4568265ac97a077609b1bfd4cfd0d789eeb9239b7e094b1526675406"
LATEST = os.environ.get("JHARNESS_SECCOMP_LATEST") or "https://raw.githubusercontent.com/moby/profiles/main/seccomp/default.json"

# What bubblewrap needs besides. clone: with the flags for namespaces, which the default refuses. unshare: only the sandbox of builds and
# git, not that of agent code. clone3 stays refused as if the kernel lacked it, so the C library uses clone.
ADDED = ["clone", "mount", "pivot_root", "umount2", "unshare"]
ARCHES = {"amd64", "arm64"}
# As architectures lists them: the processor itself, then those whose programs it runs too.
ARCHITECTURES = ["SCMP_ARCH_X86_64", "SCMP_ARCH_X86", "SCMP_ARCH_X32", "SCMP_ARCH_AARCH64", "SCMP_ARCH_ARM"]
KERNEL = "4.8"  # every kernel that lets a normal user make namespaces as bubblewrap does is later


def holds(rule):
    """Whether a rule of Docker's file is in force for a container without capabilities, on one of our processors."""
    wanted, unwanted = rule.get("includes") or {}, rule.get("excludes") or {}
    unknown = (set(wanted) | set(unwanted)) - {"caps", "arches", "minKernel"} | set(unwanted) & {"minKernel"}
    if unknown or wanted.get("minKernel", KERNEL) != KERNEL:
        raise SystemExit(f"seccomp-profile: a condition this script doesn't know, on {rule['names']}: {wanted} {unwanted}")
    if set(unwanted.get("arches") or []) & ARCHES:
        raise SystemExit(f"seccomp-profile: a rule for only one of our processors, on {rule['names']}")
    return not wanted.get("caps") and ("arches" not in wanted or bool(set(wanted["arches"]) & ARCHES))


def profile(base, without=None):
    """The profile's text, from the bytes of Docker's file."""
    if hashlib.sha256(base).hexdigest() != SHA256:
        raise SystemExit(f"seccomp-profile: {BASE} isn't Docker's file at {COMMIT}")
    if without is not None and without not in ADDED:
        raise SystemExit(f"seccomp-profile: {without} isn't one of {', '.join(ADDED)}")
    d = json.loads(base)
    rules = [{k: r[k] for k in ("names", "action", "errnoRet", "args") if k in r} for r in d["syscalls"] if holds(r)]
    rules.append({"names": [n for n in ADDED if n != without], "action": "SCMP_ACT_ALLOW"})
    head = {k: d[k] for k in ("defaultAction", "defaultErrnoRet")}
    lines = [f' {json.dumps(k)}: {json.dumps(v)},' for k, v in {**head, "architectures": ARCHITECTURES}.items()]
    # One rule on each line, so that a change shows as the rules it changes.
    return "\n".join(["{", *lines, ' "syscalls": [', ",\n".join("  " + json.dumps(r) for r in rules), " ]", "}"]) + "\n"


def read(root, path):
    with open(os.path.join(root, path), "rb") as f:
        return f.read()


def check(root):
    if read(root, PROFILE) != profile(read(root, BASE)).encode():
        print(f"::error::{PROFILE} isn't what scripts/seccomp-profile.py makes; run: python3 scripts/seccomp-profile.py write")
        return 1
    print(f"seccomp-profile: {PROFILE} is Docker's default at {COMMIT} and {', '.join(ADDED)}")
    return 0


def upstream():
    try:
        with urllib.request.urlopen(LATEST, timeout=30) as r:
            now = r.read(1 << 20)
    except OSError as e:
        # Not a reason to call the whole night red, but nobody may take it for "no change".
        print(f"::warning::Whether Docker's default seccomp profile has changed isn't known: {LATEST} can't be read ({e})")
        return 0
    if hashlib.sha256(now).hexdigest() == SHA256:
        print(f"Docker's default seccomp profile is still that of {COMMIT}.")
    else:
        print(f"::warning::Docker's default seccomp profile has changed since {COMMIT}. Compare {LATEST} with {BASE}, take it over with its checksum,"
              " and run the container job.")
    return 0


def main(argv):
    if argv[:1] == ["check"] and len(argv) <= 2:
        return check(argv[1] if len(argv) == 2 else ROOT)
    if argv == ["upstream"]:
        return upstream()
    if argv[:1] == ["write"]:
        rest, without = argv[1:], None
        if rest[:1] == ["--without"] and len(rest) >= 2:
            without, rest = rest[1], rest[2:]
        if len(rest) <= 1 and (rest or without is None):
            text = profile(read(ROOT, BASE), without)
            if rest == ["-"]:
                sys.stdout.write(text)
            else:
                with open(rest[0] if rest else os.path.join(ROOT, PROFILE), "w", encoding="utf-8") as f:
                    f.write(text)
            return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
