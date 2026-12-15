#!/usr/bin/env python3
"""Every Maven plugin a build runs has a fixed version (spec 187, D-223).

A goal called by prefix (`spotbugs:check`) makes Maven read each plugin group's `maven-metadata.xml` from Maven
Central to map the prefix to a plugin, even when the POM manages that plugin (Maven 3.9: five requests per build); a
goal called as `groupId:artifactId:goal` takes its version from the POM, and with none there Maven reads the plugin's
version metadata to choose one. Each costs requests (and 429s), and the second lets the version move. This check
fails when:

  - a workflow, action, script or `.mvn` config file calls a goal by prefix: call it as `group:artifact:goal`. A
    token on a line that runs `mvn` counts, and so does a known plugin prefix anywhere else (an env value, a variable,
    a folded YAML block), since a goal can reach `mvn` through any of them;
  - it calls `group:artifact:goal` for a plugin with no version in the root POM (`pluginManagement` or build
    plugins, profiles included): add one, or call it as `group:artifact:version:goal`;
  - a plugin in any module's POM has no version and the root POM doesn't manage one;
  - a plugin of the default lifecycle the builds run (clean to install) has no version in the root POM, so Maven 3.9
    and 3.10 would each use their own default.

It reads every `.yml`, `.yaml`, `.sh`, `.py`, `.js` and `.mjs` file in the repository and `.mvn/*.config`, except
`spike/` (its own POM), `src/` (the product's own Maven calls), `docs/`, `specs/`, `examples/` and this check and its tests.
It is a lint: the host setup's Maven metadata guard fails a CI job whatever this misses.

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
MVN = re.compile(r"(?:^|[\s\"'(/{-])mvnw?(?=$|[\s\"'):}])|\bMVN\b|MAVEN_ARGS")
TOKEN = re.compile(r"[A-Za-z0-9_.:-]+")
# Goal prefixes of widely used plugins (Apache, MojoHaus and others), so a common prefix call is seen off a mvn line too.
KNOWN_PREFIXES = frozenset([
    "acr", "antrun", "app-client", "archetype", "assembly", "buildplan", "changelog", "changes", "checkstyle",
    "clean", "compiler", "dependency", "deploy", "doap", "ear", "ejb", "enforcer", "failsafe", "gpg", "help",
    "install", "invoker", "jar", "jarsigner", "javadoc", "jdeps", "jlink", "jmod", "jxr", "pdf", "plugin", "pmd",
    "project-info-reports", "rar", "release", "remote-resources", "resources", "scm", "scm-publish", "scripting",
    "shade", "site", "source", "stage", "surefire", "surefire-report", "toolchains", "verifier", "war", "wrapper",
    "animal-sniffer", "build-helper", "buildnumber", "exec", "flatten", "jaxb2", "license", "properties", "sonar",
    "templating", "versions", "cyclonedx", "dependency-check", "docker", "fmt", "frontend", "git-commit-id",
    "jacoco", "jib", "native", "pitest", "protobuf", "quarkus", "sortpom", "spotbugs", "spotless", "spring-boot",
    "central-publishing", "nexus-staging",
])
SKIP_DIRS = {".git", "target", "node_modules", "spike", "src", "docs", "specs", "examples", "mac-out"}
SCANNED = (".yml", ".yaml", ".sh", ".py", ".js", ".mjs")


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


def lines_of(body):
    """(line number, text) with shell continuations joined and comment lines left out."""
    lines = body.splitlines()
    i = 0
    while i < len(lines):
        start, line = i + 1, lines[i]
        while line.endswith("\\") and i + 1 < len(lines):
            i += 1
            line = line[:-1] + " " + lines[i]
        i += 1
        stripped = line.lstrip()
        if stripped.startswith("#") or stripped.startswith("//"):
            continue
        yield start, line


def commands(path, prefixes=KNOWN_PREFIXES):
    """Goal-like tokens: any `x:y` on a line that runs Maven (or names MVN or MAVEN_ARGS), and anywhere a known plugin
    prefix (`prefixes`) or a plugin's `group:artifact:goal`."""
    with open(path, encoding="utf-8", errors="replace") as f:
        body = f.read()
    config = os.path.basename(os.path.dirname(path)) == ".mvn"
    found = []
    for n, line in lines_of(body):
        on_mvn = config or bool(MVN.search(line))
        for token in TOKEN.findall(line):
            if not GOAL.match(token):
                continue
            parts = token.split(":")
            if on_mvn or (len(parts) == 2 and parts[0] in prefixes) or (
                    len(parts) >= 3 and re.search(r"(^maven-.+-plugin|-maven-plugin|-maven)$", parts[1])):
                found.append((n, token))
    return found


def files(root):
    for d, dirs, names in os.walk(root):
        dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS and not x.startswith(".jqwik"))
        for name in sorted(names):
            path = os.path.join(d, name)
            if name in ("maven-plugin-versions.py", "maven-plugin-versions-test.py"):
                continue
            if name.endswith(SCANNED) or (os.path.basename(d) == ".mvn" and name.endswith(".config")):
                yield path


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
    prefixes = KNOWN_PREFIXES | set(by_prefix)
    for path in files(root):
        rel = os.path.relpath(path, root)
        for line, goal in commands(path, prefixes):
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
