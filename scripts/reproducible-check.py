#!/usr/bin/env python3
"""Builds the JVM jars twice from the same commit and compares them byte for byte (spec 178, D-214).

Each build runs in its own copy of the commit (`git archive`), in a different folder at a different time, with
`mvn package -DskipTests`. Every jar under `*/target/` must be identical; for one that isn't, the entries that differ
(content, timestamp, order, present in one only) are named. Native images aren't byte-stable and aren't compared.

  python3 -I scripts/reproducible-check.py [COMMIT]      default: HEAD; MVN names the Maven to run
"""
import glob
import hashlib
import os
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = ["-B", "-ntp", "-q", "-DskipTests", "-Dcheckstyle.skip", "package"]


def copy(commit, folder):
    os.makedirs(folder)
    archive = os.path.join(os.path.dirname(folder), os.path.basename(folder) + ".tar")
    subprocess.run(["git", "-C", ROOT, "archive", "--format=tar", "-o", archive, commit], check=True)
    with tarfile.open(archive) as t:
        t.extractall(folder, filter="data")
    os.remove(archive)


def build(folder):
    p = subprocess.run([os.environ.get("MVN") or "mvn", *BUILD], cwd=folder, capture_output=True, text=True, check=False)
    if p.returncode != 0:
        print((p.stdout + p.stderr)[-4000:], file=sys.stderr)
        raise SystemExit(f"reproducible-check: the build in {folder} failed")


def jars(folder):
    return {os.path.relpath(j, folder): j for j in sorted(glob.glob(os.path.join(folder, "*", "target", "*.jar")))}


def digest(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def entries(path):
    """[(name, date_time, crc, size)] in file order."""
    with zipfile.ZipFile(path) as z:
        return [(i.filename, i.date_time, i.CRC, i.file_size) for i in z.infolist()]


def differences(a, b):
    """What differs between two jars, one line per entry."""
    ea, eb = entries(a), entries(b)
    da, db = {e[0]: e for e in ea}, {e[0]: e for e in eb}
    found = []
    for name in sorted(set(da) | set(db)):
        if name not in db:
            found.append(f"{name}: only in the first build")
        elif name not in da:
            found.append(f"{name}: only in the second build")
        elif da[name][2:] != db[name][2:]:
            found.append(f"{name}: content differs")
        elif da[name][1] != db[name][1]:
            found.append(f"{name}: timestamp differs ({da[name][1]} and {db[name][1]})")
    if not found and [e[0] for e in ea] != [e[0] for e in eb]:
        found.append("entries are in a different order")
    if not found:
        found.append("the entries match but the bytes don't (zip headers, comments or extra fields)")
    return found


def compare(first, second):
    """Problems, as lines: a jar missing from one build, or a jar whose bytes differ."""
    ja, jb = jars(first), jars(second)
    problems = []
    for name in sorted(set(ja) | set(jb)):
        if name not in ja or name not in jb:
            problems.append(f"{name}: built only once")
        elif digest(ja[name]) != digest(jb[name]):
            problems += [f"{name}: {d}" for d in differences(ja[name], jb[name])]
    return problems, len(ja)


def main(argv):
    commit = argv[0] if argv else "HEAD"
    work = tempfile.mkdtemp(prefix="reproducible-")
    try:
        first, second = os.path.join(work, "first"), os.path.join(work, "second-copy")
        started = time.monotonic()
        copy(commit, first)
        build(first)
        time.sleep(2)  # so that a build time in a jar shows
        copy(commit, second)
        build(second)
        problems, count = compare(first, second)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    if problems:
        prefix = "::error::" if os.environ.get("GITHUB_ACTIONS") == "true" else "reproducible-check: "
        for p in problems:
            print(prefix + p, file=sys.stderr)
        print("reproducible-check: the jars differ between two builds of the same commit; see CONTRIBUTING.md "
              "(Reproducible jars)", file=sys.stderr)
        return 1
    if count == 0:
        print("reproducible-check: no jars were built", file=sys.stderr)
        return 1
    print(f"reproducible-check: {count} jars are identical in two builds of {commit} "
          f"({time.monotonic() - started:.0f} s)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
