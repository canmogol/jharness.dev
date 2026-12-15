#!/usr/bin/env python3
"""Maven artifacts pinned by SHA-256 (spec 178, D-214).

`.mvn/maven.config` turns on Maven Resolver's trusted checksums: every artifact a build resolves, from Maven Central
or the local repository, plugins and their dependencies included, must match its line in
`.mvn/checksums/checksums.sha256`, and an artifact with no line fails the build. This script keeps that file.

  python3 -I scripts/maven-pins.py update [--native]   record the artifacts the builds use and add the new ones
  python3 -I scripts/maven-pins.py check               resolve the CI builds' artifacts and name any not pinned
  python3 -I scripts/maven-pins.py selftest            show that a changed or missing pin fails the build

`update` records into an empty folder and refuses to change a pinned checksum: a changed artifact is what pinning
catches, so it is never written over. `--native` also runs the three native builds, for a change to the Native Build
Tools plugin. MVN names the Maven to run (default: mvn); for `update` it may list several, separated by the path
separator (`MVN=mvn:/opt/maven-3.9/bin/mvn`), since Maven 3.9 and 3.10 read different POMs. CI's runners have Maven 3.9.
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PINS = os.path.join(ROOT, ".mvn", "checksums", "checksums.sha256")
LINE = re.compile(r"^([0-9a-f]{64})  (\S+)$")
RECORD = "-Daether.artifactResolver.postProcessor.trustedChecksums.record=true"
BASEDIR = "-Daether.trustedChecksumsSource.summaryFile.basedir="
REFRESH = "python3 -I scripts/maven-pins.py update"
PLATFORMS = ("linux-amd64", "linux-aarch64", "darwin-aarch64")

# What CI's builds resolve. Each list is one Maven run; a run's artifacts are recorded even if a later one fails.
# VersionTest makes surefire resolve its JUnit provider, which it only does when a module has a test to run. CI runs
# `mvn install`; the install plugin loads (and its dependencies resolve) but installs nothing here.
BUILD = ["clean", "install", "-Dmaven.install.skip=true", "-Pcoverage", "-Dtest=VersionTest",
         "-Dsurefire.failIfNoSpecifiedTests=false"]
PLATFORM = ["-pl", "jharness-sandbox", "-am", "-DskipTests", "-Dcheckstyle.skip", "test-compile"]
# The nightly and weekly tools: SpotBugs runs on one module (it loads FindSecBugs when it runs); PIT and
# dependency-check load their plugins and stop. The dependency plugin writes the CLI's class path for the differential
# test's JVM side (spec 170, build.yml's native job).
TOOLS = ["-Pmutation", "-pl", "jharness-events", "-DskipTests", "-Dcheckstyle.skip", "-DskipPitest=true",
         "-Ddependency-check.skip=true", "test-compile", "spotbugs:spotbugs",
         "org.pitest:pitest-maven:mutationCoverage", "dependency-check:aggregate", "dependency:build-classpath"]
NATIVE = ["-Pnative", "-pl", "jharness-cli,jharness-testkit,jharness-model-helper", "-am", "-DskipTests", "package"]

MISSING = re.compile(r"Missing from \S+ trusted checksum\(s\) \[[^\]]*\] for artifact (\S+)")
MISMATCH_19 = re.compile(r"Artifact (\S+) trusted checksum mismatch: \S+=([0-9a-f]+); calculated=([0-9a-f]+)")
MISMATCH_20 = re.compile(r"Checksum validation failed, expected '([0-9a-f]+)' \(PROVIDED\) but is actually "
                         r"'([0-9a-f]+)' \(Trusted Checksums Source")
NEAR_ARTIFACT = re.compile(r"([\w.-]+:[\w.-]+:[\w.-]+(?::[\w.-]+)*)")
DESCRIPTOR = re.compile(r"Failed to read artifact descriptor for (\S+)")


def mavens():
    return [m for m in (os.environ.get("MVN") or "mvn").split(os.pathsep) if m]


def mvn():
    return mavens()[0]


def read(path):
    """The pins as {path: checksum}; raises ValueError on a malformed or repeated line."""
    pins = {}
    if not os.path.exists(path):
        return pins
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            line = line.rstrip("\n")
            m = LINE.match(line)
            if not m:
                raise ValueError(f"{path}:{n}: not '<sha256>  <path>': {line!r}")
            if m.group(2) in pins:
                raise ValueError(f"{path}:{n}: {m.group(2)} is pinned twice")
            pins[m.group(2)] = m.group(1)
    return pins


def write(path, pins):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        for p in sorted(pins):
            f.write(f"{pins[p]}  {p}\n")


def merge(pinned, recorded):
    """(merged, added, changed): changed lists (path, pinned, recorded) and means nothing may be written."""
    changed = [(p, pinned[p], c) for p, c in sorted(recorded.items()) if p in pinned and pinned[p] != c]
    added = sorted(p for p in recorded if p not in pinned)
    merged = dict(pinned)
    if not changed:
        merged.update(recorded)
    return merged, added, changed


def problems(output):
    """Pin failures in Maven's output, as messages that name the artifact and what to do."""
    found = []
    lines = output.splitlines()
    for i, line in enumerate(lines):
        m = MISSING.search(line)
        if m:
            found.append(f"{m.group(1)} isn't pinned in .mvn/checksums/checksums.sha256; run `{REFRESH}` and commit "
                         "the file (review the new lines: they trust what Maven Central serves now)")
            continue
        m = MISMATCH_19.search(line)
        if m:
            found.append(changed_message(m.group(1), m.group(2), m.group(3)))
            continue
        m = MISMATCH_20.search(line)
        if m:
            artifact = "an artifact"
            for before in [line[:m.start()], *reversed(lines[max(0, i - 3):i])]:
                a = NEAR_ARTIFACT.findall(before)
                if a:
                    artifact = a[-1]
                    break
            found.append(changed_message(artifact, m.group(1), m.group(2)))
            continue
        m = DESCRIPTOR.search(line)
        if m and "trusted checksum" not in output:
            # Maven 3.9 hides the cause when a plugin dependency's POM (or its parent) has no pin.
            found.append(f"Maven couldn't read the POM of {m.group(1)} or its parent; with Maven Central reachable, that "
                         f"is a missing pin: run `{REFRESH}` with the Maven that failed (MVN=...) and commit the file")
    return list(dict.fromkeys(found))


def changed_message(artifact, pinned, got):
    return (f"{artifact} doesn't match its pin (pinned {pinned}, got {got}); the artifact changed since it was pinned. "
            "Don't update the pin until you know why: compare it with Maven Central and the local repository")


def run(args, cwd=ROOT, quiet=False, maven=None):
    cmd = [maven or mvn(), "-B", "-ntp", *args]
    if not quiet:
        print("+ " + " ".join(cmd), flush=True)
    p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, check=False)
    return p.returncode, p.stdout + p.stderr


def runs(native):
    yield BUILD
    for platform in PLATFORMS:
        yield [f"-Djs.isolate.platform={platform}", *PLATFORM]
    yield TOOLS
    if native:
        yield NATIVE


def update(native):
    try:
        pinned = read(PINS)
    except ValueError as e:
        print(f"maven-pins: {e}", file=sys.stderr)
        return 1
    folder = tempfile.mkdtemp(prefix="maven-pins-")
    try:
        failed = 0
        for maven, args in ((m, a) for m in mavens() for a in runs(native)):
            code, out = run([RECORD, BASEDIR + folder, *args], maven=maven)
            if code != 0:
                failed += 1
                print(out[-4000:], file=sys.stderr)
                print("maven-pins: that run failed; what it resolved before failing is still recorded", file=sys.stderr)
        recorded = read(os.path.join(folder, "checksums.sha256"))
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    merged, added, changed = merge(pinned, recorded)
    if changed:
        for p, old, new in changed:
            print(f"maven-pins: {p} changed: pinned {old}, now {new}", file=sys.stderr)
        print("maven-pins: nothing was written; a pinned artifact never changes. Find out why before removing its line",
              file=sys.stderr)
        return 1
    write(PINS, merged)
    for p in added:
        print(f"added {p}")
    print(f"maven-pins: {len(added)} added, {len(merged)} pinned in {os.path.relpath(PINS, ROOT)}")
    return 1 if failed else 0


def check():
    try:
        read(PINS)
    except ValueError as e:
        report([str(e)])
        return 1
    waits = (30, 60, 120)
    for args in [list(a) for a in runs(False)]:
        args = [a for a in args if a != "clean"]
        for attempt in range(len(waits) + 1):
            code, out = run(args)
            if code == 0:
                break
            found = problems(out)
            if found:
                report(found)
                return 1
            if attempt == len(waits):
                print(out[-4000:], file=sys.stderr)
                print("maven-pins: Maven failed for another reason (see above)", file=sys.stderr)
                return 1
            # Spec 108: Maven Central sometimes answers 429; that isn't a pin problem.
            print(f"maven-pins: Maven failed without a pin problem; trying again in {waits[attempt]} s", file=sys.stderr)
            time.sleep(waits[attempt])
    print("maven-pins: every artifact the CI builds resolve is pinned")
    return 0


def report(found):
    prefix = "::error::" if os.environ.get("GITHUB_ACTIONS") == "true" else "maven-pins: "
    for f in found:
        print(prefix + f, file=sys.stderr)


def selftest():
    """A changed pin and a missing pin each fail a build that resolves from the local repository."""
    pinned = read(PINS)
    if not pinned:
        print("maven-pins: no pins to test", file=sys.stderr)
        return 1
    args = ["-o", "-pl", "jharness-events", "-DskipTests", "-Dcheckstyle.skip", "test-compile"]
    code, out = run(args, quiet=True)
    if code != 0:
        print(out[-4000:], file=sys.stderr)
        print("maven-pins: selftest needs a build that passes first", file=sys.stderr)
        return 1
    folder = tempfile.mkdtemp(prefix="maven-pins-selftest-")
    try:
        cases = {
            "changed": ({p: ("0" * 64 if c != "0" * 64 else "1" * 64) for p, c in pinned.items()}, "doesn't match"),
            "missing": ({}, "isn't pinned"),
        }
        for name, (pins, says) in cases.items():
            write(os.path.join(folder, "checksums.sha256"), pins)
            code, out = run([*args, BASEDIR + folder], quiet=True)
            found = problems(out)
            if code == 0 or not any(says in f for f in found):
                print(out[-4000:], file=sys.stderr)
                print(f"maven-pins: selftest: a {name} pin didn't fail the build as expected", file=sys.stderr)
                return 1
            print(f"maven-pins: selftest: a {name} pin fails the build: {found[0]}")
    finally:
        shutil.rmtree(folder, ignore_errors=True)
    return 0


def main(argv):
    if len(argv) >= 1 and argv[0] == "update" and set(argv[1:]) <= {"--native"}:
        return update("--native" in argv[1:])
    if argv == ["check"]:
        return check()
    if argv == ["selftest"]:
        return selftest()
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
