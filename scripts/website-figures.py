#!/usr/bin/env python3
"""Writes the figures of the repository into website/how-its-built.html and docs/how-its-made.md (spec 266): the specs, the
decisions and the merged pull requests, with their date, as they are on master.

    python3 scripts/website-figures.py [REF]      # REF: origin/master unless given

The date is that of REF's last commit. scripts/website-check.py holds the two files to each other.
"""
import datetime
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGE, DOC = "website/how-its-built.html", "docs/how-its-made.md"


def git(*args):
    return subprocess.run(["git", "-C", ROOT, *args], capture_output=True, text=True, check=True).stdout


def figures(ref):
    if git("rev-parse", "--is-shallow-repository").strip() == "true":
        raise SystemExit("this clone lacks the history, so merges can't be counted: git fetch --unshallow")
    day = datetime.date.fromisoformat(git("log", "-1", "--format=%cs", ref).strip())
    return {
        "date": f"{day.day} {day:%B %Y}",
        "specs": str(len(re.findall(r"^specs/\d{3}-", git("ls-tree", "--name-only", ref, "specs/"), re.M))),
        "decisions": str(len(re.findall(r"^## D-\d+ ", git("show", f"{ref}:product/decisions.md"), re.M))),
        "merged": f"{len(git('log', ref, '--merges', '--format=%s', '--grep=^Merge pull request #').splitlines()):,}",
    }


def change(path, edits):
    with open(os.path.join(ROOT, path), encoding="utf-8") as f:
        text = f.read()
    for pattern, new in edits:
        text, n = re.subn(pattern, new, text)
        if n != 1:
            raise SystemExit(f"{path}: {n} places for {pattern}, not 1")
    with open(os.path.join(ROOT, path), "w", encoding="utf-8") as f:
        f.write(text)


def main(argv):
    f = figures(argv[1] if len(argv) > 1 else "origin/master")
    change(PAGE, [(rf'(data-figure="{k}">)[^<]*', rf"\g<1>{v}") for k, v in f.items()])
    change(DOC, [(r"On \d+ \w+ \d{4} the repository held \d+ specs, \d+ decisions and [\d,]+ merged pull requests",
                  f"On {f['date']} the repository held {f['specs']} specs, {f['decisions']} decisions and {f['merged']} merged pull requests")])
    print(", ".join(f"{k} {v}" for k, v in f.items()))


if __name__ == "__main__":
    main(sys.argv)
