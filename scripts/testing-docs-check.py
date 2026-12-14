#!/usr/bin/env python3
"""Keeps docs/testing/README.md, the index of every test type, complete and current (spec 162, D-198).

Fails when the index leaves out:
- a CI job: every job of .github/workflows/*.yml needs a row `| `FILE.yml` | `JOB-ID` | ...` in its CI jobs table;
- a check script: every scripts/*-check* file is named as `scripts/NAME`;
- a test doc: every other file in docs/testing/ is linked as `(NAME)`.
Fails too on a stale entry: a CI jobs row whose workflow or job is gone, a `scripts/...` path that doesn't exist, or a
relative link in any docs/testing/ file that points at nothing. Run by the lint job:
`python3 -I scripts/testing-docs-check.py [ROOT]`.
"""
import glob
import os
import re
import sys

INDEX = "docs/testing/README.md"
JOB_ROW = re.compile(r"^\|\s*`([A-Za-z0-9_.-]+\.ya?ml)`\s*\|\s*`([A-Za-z0-9_-]+)`\s*\|")
JOB = re.compile(r"^  ([A-Za-z0-9_-]+):\s*(?:#.*)?$")
SCRIPT = re.compile(r"scripts/[A-Za-z0-9_.\-/]*[A-Za-z0-9_\-/]")
LINK = re.compile(r"\]\(([^)\s]+)\)")


def workflow_jobs(root):
    """{(workflow file name, job id)} for every job in .github/workflows/*.yml and *.yaml."""
    found = set()
    for path in sorted(glob.glob(os.path.join(root, ".github/workflows/*.y*ml"))):
        name = os.path.basename(path)
        in_jobs = False
        with open(path, encoding="utf-8") as f:
            for line in f:
                if line.startswith("#"):
                    continue
                if re.match(r"^\S", line):
                    in_jobs = line.startswith("jobs:")
                    continue
                m = JOB.match(line)
                if in_jobs and m:
                    found.add((name, m.group(1)))
    return found


def problems(root):
    index_path = os.path.join(root, INDEX)
    if not os.path.isfile(index_path):
        return [f"{INDEX} is missing"]
    with open(index_path, encoding="utf-8") as f:
        index = f.read()
    out = []

    listed = set()
    for n, line in enumerate(index.splitlines(), 1):
        m = JOB_ROW.match(line)
        if m:
            listed.add((m.group(1), m.group(2)))
    jobs = workflow_jobs(root)
    for wf, job in sorted(jobs - listed):
        out.append(f"{INDEX}: CI job {wf} {job} isn't in the CI jobs table (add a row: | `{wf}` | `{job}` | ... |)")
    for wf, job in sorted(listed - jobs):
        out.append(f"{INDEX}: CI jobs row {wf} {job} names a job that doesn't exist")

    for path in sorted(glob.glob(os.path.join(root, "scripts/*-check*"))):
        name = "scripts/" + os.path.basename(path)
        if not re.search(re.escape(name) + r"(?![A-Za-z0-9_.-])", index):
            out.append(f"{INDEX}: {name} isn't named")
    for name in sorted(set(SCRIPT.findall(index))):
        if not os.path.exists(os.path.join(root, name)):
            out.append(f"{INDEX}: {name} doesn't exist")

    folder = os.path.join(root, "docs/testing")
    links = {target.split("#")[0] for target in LINK.findall(index)}
    for name in sorted(os.listdir(folder)):
        if name != "README.md" and name not in links and "./" + name not in links:
            out.append(f"{INDEX}: docs/testing/{name} isn't linked")
    for path in sorted(glob.glob(os.path.join(folder, "*.md"))):
        with open(path, encoding="utf-8") as f:
            text = f.read()
        for target in LINK.findall(text):
            target = target.split("#")[0]
            if not target or re.match(r"^[a-z]+:", target):
                continue
            if not os.path.exists(os.path.normpath(os.path.join(folder, target))):
                out.append(f"docs/testing/{os.path.basename(path)}: link {target} points at nothing")
    return out


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
    found = problems(root)
    for p in found:
        print(p)
    if found:
        print(f"{len(found)} problem(s); docs/testing/README.md is the index of every test type (spec 162)", file=sys.stderr)
        return 1
    print("docs/testing/README.md names every CI job, check script and test doc")
    return 0


if __name__ == "__main__":
    sys.exit(main())
