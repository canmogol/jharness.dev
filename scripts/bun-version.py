#!/usr/bin/env python3
"""Says whether a newer Bun is out than the one our programs are built with (spec 251). Dependabot doesn't see that one: scripts/setup.sh
fetches it by its version and checksum.

  bun-version.py    prints Markdown for the job's summary and asks api.github.com, or reads the file JHARNESS_BUN_RELEASES for a test

A newer version is a warning at first, as it goes through every check before it is taken. Once one has been out for 30 days the script
fails, so that it isn't forgotten: a fix in Bun reaches our users only with a build of ours. Without an answer it warns.
Exit code: 0, or 1 when a newer one has been out for that long.
"""
import datetime
import http.client
import json
import os
import re
import sys
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = "https://api.github.com/repos/oven-sh/bun/releases?per_page=100"
DAYS = 30


def number(version):
    """1.5.0 as (1, 5, 0); None for anything else, such as a canary."""
    m = re.fullmatch(r"(?:bun-v)?(\d+)\.(\d+)\.(\d+)", version or "")
    return m and tuple(int(x) for x in m.groups())


def pinned(root):
    with open(os.path.join(root, "scripts/setup.sh"), encoding="utf-8") as f:
        m = re.search(r"^B=(\d+\.\d+\.\d+);", f.read(), re.M)
    if not m:
        raise SystemExit("bun-version: scripts/setup.sh names no version (B=1.2.3;)")
    return m.group(1)


def newer(releases, own):
    """The releases after ours, oldest first, as (version, day)."""
    found = [(number(r.get("tag_name")), r.get("published_at") or "") for r in releases if not r.get("draft") and not r.get("prerelease")]
    return sorted((v, datetime.date.fromisoformat(at[:10])) for v, at in found if v and at and v > number(own))


def told(own, releases, today):
    """What to say, as (Markdown, a warning or None, whether it fails)."""
    after = newer(releases, own)
    if not after and all(number(r.get("tag_name")) != number(own) for r in releases):
        # The list goes back 100 releases. Without ours in it nothing was compared: other tags, or a very old Bun.
        text = f"Bun's releases don't name {own}, which the programs are built with, so nobody knows whether a newer one is out."
        return f"## Bun\n\n{text}\n", text, False
    if not after:
        return f"## Bun\n\nThe programs are built with Bun {own}, the newest.\n", None, False
    dot = ".".join
    first = min(day for _, day in after)
    days = (today - first).days
    names = ", ".join(f"{dot(map(str, v))} ({day})" for v, day in after)
    text = f"Bun {dot(map(str, after[-1][0]))} is out; the programs are built with {own}. A newer one has been out for {days} days."
    late = days >= DAYS
    rule = f"Newer: {names}. It is taken by a pull request that changes `scripts/setup.sh`, `scripts/bun.sha256` and `@types/bun`; after {DAYS} days this check fails."
    return f"## Bun\n\n{text}\n\n{rule}\n", text, late


def ask():
    kept = os.environ.get("JHARNESS_BUN_RELEASES")
    if kept:
        with open(kept, encoding="utf-8") as f:
            return json.load(f)
    head = {"Accept": "application/vnd.github+json"}
    if os.environ.get("GITHUB_TOKEN"):
        head["Authorization"] = "Bearer " + os.environ["GITHUB_TOKEN"]
    with urllib.request.urlopen(urllib.request.Request(URL, headers=head), timeout=30) as r:
        return json.load(r)


def main():
    own = pinned(ROOT)
    try:
        releases = ask()
        text, warning, late = told(own, releases, datetime.date.today())
    except (OSError, http.client.HTTPException, ValueError, AttributeError, TypeError) as e:
        text, warning, late = f"## Bun\n\nThe programs are built with Bun {own}. Its releases couldn't be read: {e}\n", f"Bun's releases couldn't be read: {e}", False
    print(text)
    if warning:
        # Beside the summary, which takes what is printed.
        print(f"::{'error' if late else 'warning'}::{' '.join(warning.split())}", file=sys.stderr)
    return 1 if late else 0


if __name__ == "__main__":
    sys.exit(main())
