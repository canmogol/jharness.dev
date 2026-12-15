#!/usr/bin/env python3
"""Every Maven plugin a build runs has a fixed version (spec 187, D-223).

A goal called by prefix (`spotbugs:check`) makes Maven read each plugin group's `maven-metadata.xml` from Maven
Central to map the prefix to a plugin, even when the POM manages that plugin (Maven 3.9: five requests per build); a
goal called as `groupId:artifactId:goal` takes its version from the POM, and with none there Maven reads the plugin's
version metadata to choose one. Each costs requests (and 429s), and the second lets the version move. This check
fails when:

  - a workflow, action or script calls a goal by prefix: call it as `group:artifact:goal`;
  - it calls `group:artifact:goal` for a plugin with no version in the root POM (`pluginManagement` or build
    plugins, profiles included): add one, or call it as `group:artifact:version:goal`;
  - a plugin in any module's POM has no version and the root POM doesn't manage one;
  - a plugin of the default lifecycle the builds run (clean to install) has no version in the root POM, so Maven 3.9
    and 3.10 would each use their own default.

  python3 -I scripts/maven-plugin-versions.py [ROOT]
"""
import glob
import os
import re
import sys
import xml.etree.ElementTree as ET

NS = "{http://maven.apache.org/POM/4.0.0}"
# The plugins the jar and pom lifecycles bind from clean to install. deploy and site never run here.
LIFECYCLE = ("maven-clean-plugin", "maven-resources-plugin", "maven-compiler-plugin", "maven-surefire-plugin",
             "maven-jar-plugin", "maven-install-plugin")
GOAL = re.compile(r"^[a-z][\w.-]*(?::[\w.-]+){1,3}$")
QUOTED = re.compile(r"""["']([a-z][\w.-]*(?::[\w.-]+){1,3})["']""")
MVN = re.compile(r"(?:^|[\s\"'(/])mvnw?(?=$|[\s\"')])")


def prefix(artifact):
    """The goal prefix Maven derives from a plugin's artifactId (maven-X-plugin, X-maven-plugin, X-maven)."""
    m = re.fullmatch(r"maven-(.+)-plugin", artifact)
    if m:
        return m.group(1)
    for suffix in ("-maven-plugin", "-maven", "-plugin"):
        if artifact.endswith(suffix):
            return artifact[: -len(suffix)]
    return artifact


def text(e, tag):
    c = e.find(NS + tag)
    return c.text.strip() if c is not None and c.text else None


def plugins(pom):
    """(groupId, artifactId, version or None) of each Maven plugin the POM declares (build and pluginManagement,
    profiles included); plugins nested in a plugin's configuration (SpotBugs' own) are left out."""
    root = ET.parse(pom).getroot()
    found = []
    for build in root.iter(NS + "build"):
        for holder in (build, build.find(NS + "pluginManagement")):
            if holder is None:
                continue
            list_ = holder.find(NS + "plugins")
            for p in [] if list_ is None else list_.findall(NS + "plugin"):
                found.append((text(p, "groupId") or "org.apache.maven.plugins", text(p, "artifactId"), text(p, "version")))
    return found


def commands(path):
    """Maven command lines in a workflow, action or shell script (continuations joined), or the quoted goal-like
    strings of a Python script that runs Maven."""
    with open(path, encoding="utf-8") as f:
        body = f.read()
    if path.endswith(".py"):
        if not re.search(r"\bmvn\b|\bMVN\b", body):
            return []
        return [(n, m.group(1)) for n, line in enumerate(body.splitlines(), 1) for m in QUOTED.finditer(line)]
    found = []
    lines = body.splitlines()
    i = 0
    while i < len(lines):
        start, line = i + 1, lines[i]
        while line.endswith("\\") and i + 1 < len(lines):
            i += 1
            line = line[:-1] + " " + lines[i]
        i += 1
        if line.lstrip().startswith("#") or not MVN.search(line):
            continue
        for token in line.split():
            token = token.strip("\"'();|&")
            if GOAL.match(token) and not token.endswith(":"):
                found.append((start, token))
    return found


def problems(root):
    pom = os.path.join(root, "pom.xml")
    managed = {}
    for g, a, v in plugins(pom):
        if v:
            managed[(g, a)] = v
    by_prefix = {}
    for g, a in managed:
        by_prefix.setdefault(prefix(a), []).append((g, a))
    found = []
    for a in LIFECYCLE:
        if ("org.apache.maven.plugins", a) not in managed:
            found.append(f"pom.xml: {a} runs in every build but has no version; Maven 3.9 and 3.10 pick different ones. "
                         "Give it one in pluginManagement")
    for module in sorted(glob.glob(os.path.join(root, "*", "pom.xml"))):
        for g, a, v in plugins(module):
            if not v and (g, a) not in managed:
                found.append(f"{os.path.relpath(module, root)}: {g}:{a} has no version here or in the root POM's "
                             "pluginManagement")
    files = sorted(glob.glob(os.path.join(root, ".github", "workflows", "*.yml"))
                   + glob.glob(os.path.join(root, ".github", "actions", "*", "action.yml"))
                   + glob.glob(os.path.join(root, "scripts", "*.sh"))
                   + [p for p in glob.glob(os.path.join(root, "scripts", "*.py")) if not p.endswith("-test.py")])
    for path in files:
        rel = os.path.relpath(path, root)
        for line, goal in commands(path):
            parts = goal.split(":")
            if len(parts) == 4:
                continue  # group:artifact:version:goal names its version
            if len(parts) == 3:
                if (parts[0], parts[1]) not in managed:
                    found.append(f"{rel}:{line}: {goal} has no version: add {parts[0]}:{parts[1]} with a version to the "
                                 "root POM's pluginManagement, or call it as group:artifact:version:goal")
                continue
            known = by_prefix.get(parts[0])
            hint = f"call it as {known[0][0]}:{known[0][1]}:{parts[1]}" if known else (
                "add the plugin with a version to the root POM's pluginManagement and call it as group:artifact:goal, "
                "or call it as group:artifact:version:goal")
            found.append(f"{rel}:{line}: {goal} calls a plugin by its prefix, which makes Maven read the plugin groups' "
                         f"metadata from Maven Central to find it, even for a plugin the POM manages: {hint}")
    return found


def main(argv):
    root = argv[0] if argv else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    found = problems(root)
    prefix_ = "::error::" if os.environ.get("GITHUB_ACTIONS") == "true" else "maven-plugin-versions: "
    for f in found:
        print(prefix_ + f, file=sys.stderr)
    if found:
        return 1
    print("maven-plugin-versions: every plugin the builds call has a version")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
