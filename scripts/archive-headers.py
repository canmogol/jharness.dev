#!/usr/bin/env python3
"""Fails unless a release's archive holds nothing but plain files and folders below jharness-TARGET/ (spec 218), as `jharness update` takes no other.

  archive-headers.py ARCHIVE TARGET

It looks at each header itself: Python's tarfile reads the kinds that must not be there, pax headers with extended attributes, without a word. macOS's tar writes
those, and files named ._NAME, unless it is told not to.
"""
import gzip
import sys

BLOCK = 512


def headers(path):
    """(name, type) of each header of the archive, in order."""
    with gzip.open(path) as f:
        while True:
            h = f.read(BLOCK)
            if len(h) < BLOCK:
                raise ValueError("it ends without an end")
            if not any(h):
                return
            if h[257:262] != b"ustar":
                raise ValueError("a header isn't ustar's")
            name = h[:100].split(b"\0")[0].decode()
            if h[257:265] == b"ustar\x0000" and h[345]:
                name = h[345:500].split(b"\0")[0].decode() + "/" + name
            yield name, chr(h[156])
            size = int(h[124:136].strip(b"\0 "), 8)
            size += -size % BLOCK
            while size:
                got = len(f.read(min(size, 1 << 20)))
                if not got:
                    raise ValueError("it ends in the middle of " + name)
                size -= got


def problems(path, target):
    top, count, out = "jharness-" + target, 0, []
    try:
        for name, kind in headers(path):
            count += 1
            parts = name.rstrip("/").split("/")
            if kind not in "05":
                out.append("%s has the type %r; only plain files (0) and folders (5) may be there" % (name, kind))
            elif parts[0] != top or ".." in parts:
                out.append("%s isn't below %s/" % (name, top))
            elif any(p.startswith("._") for p in parts):
                out.append("%s is one of macOS's files for extended attributes" % name)
    except (OSError, EOFError, ValueError) as e:
        out.append("it can't be read: %s" % e)
    return out or ([] if count else ["it is empty"])


def main(argv):
    if len(argv) != 2:
        print("usage: archive-headers.py ARCHIVE TARGET", file=sys.stderr)
        return 2
    found = problems(*argv)
    for p in found:
        print("archive-headers: %s: %s" % (argv[0], p), file=sys.stderr)
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
