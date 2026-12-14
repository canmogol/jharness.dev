#!/usr/bin/env python3
"""Fails when a workflow or action uses an action that isn't pinned to a full commit SHA (spec 156, D-192).

Reads .github/workflows/*.yml and *.yaml and every action.yml or action.yaml under .github/. Each `uses:` must be
`OWNER/REPO[/PATH]@<40 hex digits> # vX.Y.Z`: the SHA fixes the code that runs, the comment names the release, and
Dependabot updates both. Local actions and workflows (`./...`) are exempt. A tag or branch can be moved to other code;
a commit can't. Run by the lint job: `python3 -I scripts/action-pins.py [ROOT]`.
"""
import glob
import os
import re
import sys

USES = re.compile(r"^\s*(?:-\s+)?uses:\s*(.*)$")
PINNED = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$")
VERSION = re.compile(r"^v\d+(?:\.\d+)*$")


def files(root):
    found = []
    for pattern in (".github/workflows/*.yml", ".github/workflows/*.yaml", ".github/**/action.yml", ".github/**/action.yaml"):
        found += glob.glob(os.path.join(root, pattern), recursive=True)
    return sorted(set(found))


def problem(value):
    """What is wrong with one `uses:` value (with its comment), or None."""
    ref, _, comment = value.partition("#")
    ref = ref.strip().strip("'\"")
    comment = comment.strip()
    if ref.startswith("./"):
        return None
    if not PINNED.match(ref):
        return f"{ref} is not pinned to a full commit SHA (OWNER/REPO@<40 hex> # vX.Y.Z)"
    if not VERSION.match(comment):
        return f"{ref} needs its release as a comment after the SHA (# vX.Y.Z)"
    return None


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else "."
    found = files(root)
    if not found:
        print(f"action-pins: no workflows under {root}/.github", file=sys.stderr)
        return 2
    bad = 0
    for path in found:
        with open(path, encoding="utf-8") as f:
            for n, line in enumerate(f, 1):
                m = USES.match(line)
                if m:
                    p = problem(m.group(1))
                    if p:
                        print(f"{os.path.relpath(path, root)}:{n}: {p}")
                        bad += 1
    if bad:
        print(f"action-pins: {bad} unpinned uses; see docs/testing/static-analysis.md (Pinned actions)", file=sys.stderr)
        return 1
    print(f"action-pins: every uses in {len(found)} files is pinned")
    return 0


if __name__ == "__main__":
    sys.exit(main())
