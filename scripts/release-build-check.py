#!/usr/bin/env python3
"""Builds the project at a release version and shows that the Maven pins hold there (spec 178, D-214).

Maven's trusted checksums (.mvn/maven.config) want a pin for every artifact that isn't a snapshot, this build's own
modules included, so modules with a release version can't be built. They always have the version internal-SNAPSHOT;
JHarness's own version is a property. In a copy of the commit, with the version set by scripts/set-version.sh, this:

1. at the release version, packages every module as the native builds do, stopping before native-image, with
   VersionTest and the class paths the dependency plugin writes; checks that the jar and the SBOMs prepared for the two
   published binaries have the release version; and runs the third-party notices check, whose builds stop
   before the package phase;
2. at both the release and the SNAPSHOT version, shows that a build fails, naming the artifact, when a library or a
   plugin has no pin or a wrong one, and when an artifact from outside claims this project's group: from the local
   repository or a remote one with no pin, and with a wrong pin. A snapshot isn't taken from a remote repository. One
   already in the local repository isn't checked, at any version, and this script doesn't claim it is.

  python3 -I scripts/release-build-check.py [COMMIT]     default: HEAD; MVN names the Maven to run

Nothing is installed: what a case plants goes into a temporary local repository in front of the usual one.
"""
import hashlib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import zipfile

SCRIPTS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(SCRIPTS)
SPEC = importlib.util.spec_from_file_location("maven_pins", os.path.join(SCRIPTS, "maven-pins.py"))
pins = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(pins)

PACKAGE = ["-Pnative", "-DnativeDryRun=true", "-Dcheckstyle.skip", "-Dtest=VersionTest",
           "-Dsurefire.failIfNoSpecifiedTests=false", "package",
           "org.apache.maven.plugins:maven-dependency-plugin:build-classpath", "-Dmdep.outputFile=target/classpath.txt"]
# A small build where one module uses another (its jar and test-jar) and libraries.
SMALL = ["-pl", "jharness-config", "-am", "-DskipTests", "-Dcheckstyle.skip", "test-compile"]
SMALL_POM = os.path.join("jharness-config", "pom.xml")
LIBRARY = "com.fasterxml.jackson.core:jackson-databind"
PLUGIN = "org.apache.maven.plugins:maven-compiler-plugin"
PUBLISHED = ("jharness-cli", "jharness-model-helper")
GROUP, OUTSIDE = "dev.jharness", "jharness-outside"
MISSING, CHANGED = "isn't pinned", "doesn't match its pin"
WRONG = "0" * 64


class CheckError(Exception):
    pass


def versions(current):
    """(release, snapshot) for the poms' version, which is either of them."""
    release = current.removesuffix("-SNAPSHOT")
    return release, release + "-SNAPSHOT"


def without(pinned, artifact):
    """The pins with no line for `artifact`'s (group:artifact) jars, in any version."""
    gone = jars(pinned, artifact)
    return {p: c for p, c in pinned.items() if p not in gone}


def wrong(pinned, artifact):
    return {**pinned, **dict.fromkeys(jars(pinned, artifact), WRONG)}


def jars(pinned, artifact):
    folder = artifact.replace(".", "/").replace(":", "/") + "/"
    found = {p for p in pinned if p.startswith(folder) and p.endswith(".jar")}
    if not found:
        raise CheckError(f"{artifact} has no pinned jar; name another artifact in this script")
    return found


def with_dependency(pom, version):
    """The module's pom with a dependency on the outside artifact."""
    at = "  <dependencies>\n"
    if pom.count(at) != 1:
        raise CheckError(f"{SMALL_POM} doesn't have one <dependencies>")
    return pom.replace(at, at + f"    <dependency><groupId>{GROUP}</groupId><artifactId>{OUTSIDE}</artifactId>"
                                f"<version>{version}</version></dependency>\n")


def plant(repository, version):
    """An artifact in this project's group, as a repository has it; returns its files' {repository path: checksum}."""
    base = f"{GROUP.replace('.', '/')}/{OUTSIDE}/{version}"
    folder = os.path.join(repository, *base.split("/"))
    os.makedirs(folder)
    pom, jar = (os.path.join(folder, f"{OUTSIDE}-{version}.{kind}") for kind in ("pom", "jar"))
    with open(pom, "w", encoding="utf-8") as f:
        f.write(f"<project><modelVersion>4.0.0</modelVersion><groupId>{GROUP}</groupId><artifactId>{OUTSIDE}"
                f"</artifactId><version>{version}</version></project>\n")
    with zipfile.ZipFile(jar, "w") as z:
        z.writestr("outside.txt", "not this project's\n")
    planted = {}
    for file in (pom, jar):
        with open(file, "rb") as f:
            planted[f"{base}/{os.path.basename(file)}"] = hashlib.sha256(f.read()).hexdigest()
    return planted


def local_settings(text, port):
    """CI's Maven settings with every repository's URL on 127.0.0.1, so its policies are the ones tested."""
    urls = re.compile(r"<url>[^<]*</url>")
    if len(urls.findall(text)) < 2:
        raise CheckError(".github/maven-settings.xml names no repositories")
    return urls.sub(f"<url>http://127.0.0.1:{port}/maven2/</url>", text)


def judge(name, code, out, artifact, says):
    """Fails unless the build failed because of `artifact`'s pin."""
    found = pins.problems(out)
    if code == 0:
        raise CheckError(f"{name}: the build passed")
    named = [f for f in found if says in f and artifact in f]
    if not named:
        raise CheckError(f"{name}: the build failed, but not saying that {artifact} {says}: {found or out[-3000:]}")
    return named[0]


def expand(commit, folder):
    archive = folder + ".tar"
    subprocess.run(["git", "-C", ROOT, "archive", "--format=tar", "-o", archive, commit], check=True)
    os.makedirs(folder)
    with tarfile.open(archive) as t:
        t.extractall(folder, filter="data")
    os.remove(archive)


def script(tree, *args):
    p = subprocess.run([os.path.join(tree, "scripts", args[0]), *args[1:]], capture_output=True, text=True, check=False)
    if p.returncode != 0:
        raise CheckError(f"{' '.join(args)} failed: {p.stdout}{p.stderr}")
    return p.stdout.strip()


def reported(tree):
    """The version in the events module's jar, which `jharness --version` prints."""
    folder = os.path.join(tree, "jharness-events", "target")
    built = [j for j in os.listdir(folder) if re.fullmatch(r"jharness-events-\w+-SNAPSHOT\.jar", j)]
    if len(built) != 1:
        raise CheckError(f"jharness-events has {len(built)} jars: {built}")
    with zipfile.ZipFile(os.path.join(folder, built[0])) as z:
        return z.read("dev/jharness/events/version.properties").decode().strip().removeprefix("version=")


def sbom_versions(tree, module):
    """The versions of this project's components in the SBOM native-image would embed (scripts/sbom-check.py checks what
    it did embed)."""
    with open(os.path.join(tree, module, "target", "base_sbom.json"), encoding="utf-8") as f:
        sbom = json.load(f)
    return {(c.get("version"), c["purl"].partition("@")[2].partition("?")[0])
            for c in [sbom["metadata"]["component"], *sbom["components"]] if c.get("group") == GROUP}


def release_build(tree, release):
    code, out = pins.run(PACKAGE, cwd=tree)
    if code != 0:
        raise CheckError("the build failed: " + ("; ".join(pins.problems(out)) or out[-4000:]))
    if reported(tree) != release:
        raise CheckError(f"the jar reports {reported(tree)}, not {release}")
    for module in PUBLISHED:
        if sbom_versions(tree, module) != {(release, release)}:
            raise CheckError(f"{module}'s SBOM has the versions {sbom_versions(tree, module)}, not {release}")
    p = subprocess.run([sys.executable, "-I", os.path.join(tree, "scripts", "third-party-notices.py"), "check"],
                       capture_output=True, text=True, check=False)
    if p.returncode != 0:
        raise CheckError(f"third-party-notices.py check failed: {(p.stdout + p.stderr)[-4000:]}")
    print(f"release-build-check: {release}: every module builds, the jar and the SBOMs say {release}, and the notices check passes", flush=True)


def strictness(tree, work, version):
    """Each case is one build that must fail because of one artifact."""
    pinned = pins.read(os.path.join(tree, ".mvn", "checksums", "checksums.sha256"))
    release, snapshot = versions(version)
    usual = os.environ.get("MAVEN_PINS_REPOSITORY") or os.path.expanduser("~/.m2/repository")
    pom = os.path.join(tree, SMALL_POM)
    with open(pom, encoding="utf-8") as f:
        original = f.read()
    outside = f"{GROUP}:{OUTSIDE}"
    planted = {}
    server = None

    def small(changed_pins=None, *more, offline=True):
        with tempfile.TemporaryDirectory(dir=work) as folder:
            args = ["-o"] if offline else []
            if changed_pins is not None:
                pins.write(os.path.join(folder, "checksums.sha256"), changed_pins)
                args.append(pins.BASEDIR + folder)
            return pins.run([*args, *more, *SMALL], cwd=tree, quiet=True)

    def fails(name, artifact, says, code, out):
        print(f"release-build-check: {version}: {name} fails the build: "
              f"{judge(name, code, out, artifact, says).split(';')[0]}", flush=True)

    code, out = small()
    if code != 0:
        raise CheckError(f"the small build has to pass first: {pins.problems(out) or out[-3000:]}")
    for kind, artifact in (("a library", LIBRARY), ("a plugin", PLUGIN)):
        fails(f"{kind} with no pin", artifact, MISSING, *small(without(pinned, artifact)))
        fails(f"{kind} with a wrong pin", artifact, CHANGED, *small(wrong(pinned, artifact)))
    try:
        front = os.path.join(work, "front-" + version)
        planted = plant(front, release)
        chained = [f"-Dmaven.repo.local={front}", f"-Dmaven.repo.local.tail={usual}"]
        with open(pom, "w", encoding="utf-8") as f:
            f.write(with_dependency(original, release))
        fails("this project's group from the local repository, with no pin", outside, MISSING, *small(None, *chained))
        fails("this project's group from the local repository, with a wrong pin", outside, CHANGED,
              *small({**pinned, **dict.fromkeys(planted, WRONG)}, *chained))

        remote = os.path.join(work, "remote-" + version)
        plant(remote, release)
        plant(remote, snapshot)
        server, asked = pins.stand_in(remote, False)
        settings = os.path.join(work, "settings.xml")
        with open(os.path.join(tree, ".github", "maven-settings.xml"), encoding="utf-8") as f:
            text = local_settings(f.read(), server.server_address[1])
        with open(settings, "w", encoding="utf-8") as f:
            f.write(text)

        def from_remote(name):
            return small(None, "-gs", settings, "-s", settings, f"-Dmaven.repo.local={os.path.join(work, name + version)}",
                         f"-Dmaven.repo.local.tail={usual}", offline=False)
        fails("this project's group from a remote repository, with no pin", outside, MISSING, *from_remote("a-"))
        if not any(OUTSIDE in p for p in asked):
            raise CheckError("the stand-in repository wasn't asked for the outside artifact, so that case shows nothing")
        asked.clear()
        with open(pom, "w", encoding="utf-8") as f:
            f.write(with_dependency(original, snapshot))
        code, out = from_remote("b-")
        got = [p for p in asked if OUTSIDE in p]
        if code == 0 or got or f"{OUTSIDE}" not in out:
            raise CheckError(f"a snapshot of this project's group from a remote repository: Maven exit {code}, asked for "
                             f"{got}: {out[-3000:]}")
        print(f"release-build-check: {version}: a snapshot of this project's group isn't taken from a remote repository")
    finally:
        with open(pom, "w", encoding="utf-8") as f:
            f.write(original)
        if server:
            server.shutdown()


def main(argv):
    if len(argv) > 1 or (argv and argv[0].startswith("-")):
        print(__doc__, file=sys.stderr)
        return 2
    started = time.monotonic()
    work = tempfile.mkdtemp(prefix="release-build-")
    try:
        tree = os.path.join(work, "tree")
        expand(argv[0] if argv else "HEAD", tree)
        release, snapshot = versions(script(tree, "release-version.sh", "--current"))
        for version in (release, snapshot):
            try:
                script(tree, "set-version.sh", version)
                if version == release:
                    release_build(tree, release)
                strictness(tree, work, version)
            except CheckError as e:
                raise CheckError(f"{version}: {e}") from e
    except CheckError as e:
        prefix = "::error::" if os.environ.get("GITHUB_ACTIONS") == "true" else "release-build-check: "
        first, _, rest = str(e).partition("\n")
        print(prefix + first + ("\n" + rest if rest else ""), file=sys.stderr)
        return 1
    finally:
        shutil.rmtree(work, ignore_errors=True)
    print(f"release-build-check: passed in {time.monotonic() - started:.0f} s")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
