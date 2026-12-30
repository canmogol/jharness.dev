#!/usr/bin/env python3
"""release.json, which says what a release consists of (spec 218): its version, and each archive's SHA-256 and size. Its signature stands for all of them.

  release-manifest.py write VERSION CHANNEL FOLDER   writes FOLDER/release.json for the archives in FOLDER
  release-manifest.py check VERSION CHANNEL FOLDER   fails unless FOLDER/release.json is this version's and fits the archives
  release-manifest.py channel FOLDER                 prints the channel that FOLDER/release.json has, or fails when it is neither

CHANNEL is stable for a release, which has all three archives, or trial. scripts/install.sh reads the file with sed, and `jharness update` as JSON: a field that is
added must come after "files", and none of those that are there may go.
"""
import datetime
import hashlib
import json
import os
import re
import sys

ARCHIVES = ["jharness-%s.tar.gz" % t for t in ("linux-amd64", "linux-aarch64", "macos-aarch64")]


def entries(folder, channel):
    """What the archives in the folder are."""
    out = {}
    for name in ARCHIVES:
        path = os.path.join(folder, name)
        if not os.path.exists(path):
            if channel == "stable":
                raise SystemExit("release-manifest: a release has %s, and %s doesn't" % (name, folder))
            continue
        digest, size = hashlib.sha256(), 0
        with open(path, "rb") as f:
            while block := f.read(1 << 20):
                digest.update(block)
                size += len(block)
        out[name] = {"sha256": digest.hexdigest(), "bytes": size}
    if not out:
        raise SystemExit("release-manifest: no archive in " + folder)
    return out


def once(pairs):
    names = [k for k, _ in pairs]
    for k in names:
        if names.count(k) > 1:
            raise ValueError("%s is there twice" % k)
    return dict(pairs)


def load(folder):
    try:
        with open(os.path.join(folder, "release.json"), encoding="utf-8") as f:
            found = json.load(f, object_pairs_hook=once)
    except (OSError, ValueError) as e:
        raise SystemExit("release-manifest: release.json can't be read: %s" % e)
    if not isinstance(found, dict):
        raise SystemExit("release-manifest: release.json isn't an object")
    return found


def check(version, channel, folder):
    found = load(folder)
    for field, want in (("name", "jharness"), ("version", version), ("channel", channel)):
        if found.get(field) != want:
            raise SystemExit("release-manifest: release.json's %s is %r, not %r" % (field, found.get(field), want))
    want, files = entries(folder, channel), found.get("files")
    if not isinstance(files, dict) or sorted(files) != sorted(want):
        raise SystemExit("release-manifest: release.json names %s; the folder has %s" % (", ".join(files or []), ", ".join(want)))
    for name, entry in want.items():
        for field, value in entry.items():
            if files[name].get(field) != value:
                raise SystemExit("release-manifest: %s: %s is %r, and release.json says %r" % (name, field, value, files[name].get(field)))


def main(argv):
    if len(argv) == 2 and argv[0] == "channel":
        channel = load(argv[1]).get("channel")
        if channel not in ("stable", "trial"):
            raise SystemExit("release-manifest: %r is no channel" % (channel,))
        print(channel)
        return 0
    if len(argv) != 4 or argv[0] not in ("write", "check") or argv[2] not in ("stable", "trial") or not re.fullmatch(r"\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?", argv[1]):
        print("usage: release-manifest.py write|check VERSION stable|trial FOLDER, or channel FOLDER", file=sys.stderr)
        return 2
    command, version, channel, folder = argv
    path = os.path.join(folder, "release.json")
    if command == "write":
        now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        with open(path, "w", encoding="utf-8") as f:
            f.write(json.dumps({"name": "jharness", "version": version, "channel": channel, "published": now, "files": entries(folder, channel)}, indent=1) + "\n")
    check(version, channel, folder)
    print("release-manifest: %s fits the archives of %s (%s)" % (path, version, channel))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
