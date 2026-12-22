#!/usr/bin/env python3
"""License notices for the libraries in the release binaries (spec 199, D-230).

Reads what Maven puts on the native images' class paths (the dependency plugin's `list` goal, runtime scope, for
jharness on each release target and for jharness-model-helper), each artifact's POM licenses (following its parents)
and the license and NOTICE files inside its jar, and writes the libraries part of `THIRD-PARTY-NOTICES.md` and the
files in `third-party-licenses/`. Every license must be in `config/license-allowlist.json`.

  python3 -I scripts/third-party-notices.py update [--offline]   write the notices
  python3 -I scripts/third-party-notices.py check [--offline]    fail if the notices are out of date or a license
                                                                 isn't allowed

MVN names the Maven to run (default: mvn). `--offline` passes `-o`, for a local repository that already has the
artifacts of all three targets.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NOTICES = os.path.join(ROOT, "THIRD-PARTY-NOTICES.md")
FILES_DIR = "third-party-licenses"
ALLOWLIST = os.path.join(ROOT, "config", "license-allowlist.json")
BEGIN = "<!-- BEGIN libraries: written by scripts/third-party-notices.py; edit the script, not this part -->"
END = "<!-- END libraries -->"
REFRESH = "python3 -I scripts/third-party-notices.py update"

# The release targets and the js.isolate.platform each builds with (the root pom's platform profiles).
TARGETS = (("linux-amd64", "linux-amd64"), ("linux-aarch64", "linux-aarch64"), ("macos-aarch64", "darwin-aarch64"))
CLI = "jharness"
HELPER = "jharness-model-helper"

LINE = re.compile(r"^\s+([^:\s]+):([^:\s]+):([^:\s]+)(?::([^:\s]+))?:([^:\s]+):(compile|runtime|system):(\S+?)"
                  r"(?: \(optional\))?(?: -- module .*)?\s*$")
RESOLVED = "The following files have been resolved:"
# The artifact's own license and notice files; any other license file in the jar is a bundled work's.
OWN = re.compile(r"^META-INF/(?:[^/]+/)?(LICENSE|NOTICE)(?:\.txt|\.md)?$", re.IGNORECASE)
NOTICE = re.compile(r"^META-INF/(?:[^/]+/)?NOTICE(?:\.txt|\.md)?$", re.IGNORECASE)
# A file whose name, or a folder above it under META-INF, says license, notice or copying (META-INF/licenses/x.txt).
LICENSE_FILE = re.compile(r"^META-INF/(?!.*\.class$)(?:.*/)?[^/]*(?:LICEN[CS]E|NOTICE|COPYING)[^/]*(?:/.+)?$",
                          re.IGNORECASE)
# Capital C: the Apache License's text says "copyright notice" and "copyright license" at the start of lines.
COPYRIGHT = re.compile(r"^(?:Copyright\b|\([cC]\) ?\d|©)")
MAX_COPYRIGHTS = 3

# Built into every native image by Native Image itself, not listed by Maven.
NATIVE_IMAGE = {
    "name": "Oracle GraalVM Native Image: the runtime and the JDK class library compiled into each binary",
    "version": "the release build's GraalVM 25.0.x",
    "binaries": f"{CLI}, {HELPER}",
    "licenses": ["GFTC"],
    "copyright": "Copyright (c) Oracle and/or its affiliates",
}


class NoticeError(Exception):
    pass


def parse_list(text):
    """Artifacts in the dependency plugin's list output (-DoutputAbsoluteArtifactFilename=true): (group, artifact,
    type, version, path), without this project's own modules and pom-only artifacts."""
    found = []
    inside = False
    for line in text.splitlines():
        if line.strip() == RESOLVED:
            inside = True
            continue
        # A block is the indented lines under its header; anything else ends it.
        if not inside or not line.startswith(" ") or not line.strip():
            inside = False
            continue
        if line.strip() == "none":
            continue
        m = LINE.match(line)
        if not m:
            raise NoticeError(f"can't read this line of the dependency list: {line.strip()!r}")
        group, artifact, kind, _classifier, version, _scope, path = m.groups()
        if group == "dev.jharness" or kind == "pom":
            continue
        found.append((group, artifact, kind, version, path))
    return found


def run_list(mvn, module, platform, offline):
    with tempfile.TemporaryDirectory() as d:
        out = os.path.join(d, "list.txt")
        # test-compile first, in the same run, so this project's modules, and the test classes some of them share,
        # resolve from the reactor and never from older snapshots in the local repository, which nothing checks. At
        # compile Maven looks for the shared test classes in the local repository.
        cmd = [mvn, "-B", "-ntp", "-q", "-Dcheckstyle.skip", "test-compile",
               "org.apache.maven.plugins:maven-dependency-plugin:list", "-pl", module, "-am",
               "-DincludeScope=runtime", "-DoutputAbsoluteArtifactFilename=true", "-DappendOutput=true",
               f"-DoutputFile={out}"]
        if offline:
            cmd.insert(1, "-o")
        if platform:
            cmd.append(f"-Djs.isolate.platform={platform}")
        proc = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, check=False)
        if proc.returncode != 0:
            raise NoticeError(f"{' '.join(cmd)} failed:\n{proc.stdout}{proc.stderr}")
        with open(out, encoding="utf-8") as f:
            return f.read()


def collect(lists):
    """lists: (binary, target or None, list output). Returns {(group, artifact, version): {path, binaries}}."""
    deps = {}
    for binary, target, text in lists:
        for group, artifact, _kind, version, path in parse_list(text):
            entry = deps.setdefault((group, artifact, version), {"path": path, "in": set()})
            entry["in"].add((binary, target))
    return deps


def binaries_text(where):
    all_targets = {t for t, _ in TARGETS}
    parts = []
    for binary in (CLI, HELPER):
        targets = {t for b, t in where if b == binary}
        if not targets:
            continue
        if binary == HELPER or targets >= all_targets:
            parts.append(binary)
        else:
            parts.append(f"{binary} ({', '.join(sorted(targets))})")
    return ", ".join(parts)


def _strip(tree):
    for el in tree.iter():
        if isinstance(el.tag, str) and "}" in el.tag:
            el.tag = el.tag.split("}", 1)[1]
    return tree


def _text(el, path):
    found = el.find(path)
    return found.text.strip() if found is not None and found.text else ""


def read_pom(path):
    return _strip(ET.parse(path).getroot())


def pom_path(repo, group, artifact, version):
    return os.path.join(repo, *group.split("."), artifact, version, f"{artifact}-{version}.pom")


def repo_of(jar, group):
    """The local repository a jar path lies in: above group/artifact/version/file."""
    up = jar
    for _ in range(len(group.split(".")) + 3):
        up = os.path.dirname(up)
    return up


def pom_info(repo, group, artifact, version):
    """Licenses [(name, url)] and the copyright holder from the POM, following its parents for what it doesn't say."""
    licenses, holder = None, ""
    coords = (group, artifact, version)
    seen = set()
    while coords and coords not in seen:
        seen.add(coords)
        path = pom_path(repo, *coords)
        if not os.path.exists(path):
            raise NoticeError(f"no POM for {':'.join(coords)} at {path}; resolve the build first")
        pom = read_pom(path)
        if licenses is None:
            found = [(_text(lic, "name"), _text(lic, "url")) for lic in pom.findall("licenses/license")]
            if found:
                licenses = found
        if not holder:
            holder = _text(pom, "organization/name")
        if not holder:
            orgs = [_text(d, "organization") or _text(d, "name") for d in pom.findall("developers/developer")]
            holder = ", ".join(dict.fromkeys(o for o in orgs if o))
        parent = pom.find("parent")
        coords = (_text(parent, "groupId"), _text(parent, "artifactId"), _text(parent, "version")) \
            if parent is not None else None
        if licenses is not None and holder:
            break
    return licenses or [], holder


def jar_files(jar):
    """{name: text} for the license, notice and copying files under the jar's META-INF."""
    files = {}
    if not jar.endswith(".jar") or not os.path.exists(jar):
        return files
    with zipfile.ZipFile(jar) as z:
        for info in z.infolist():
            if info.is_dir() or not LICENSE_FILE.match(info.filename):
                continue
            files[info.filename] = z.read(info).decode("utf-8", errors="replace").replace("\r\n", "\n")
    return files


def copyrights(files):
    """Copyright lines from the artifact's own license and notice files, in order, without template lines."""
    lines = []
    for name in sorted(files):
        if not OWN.match(name):
            continue
        for line in files[name].splitlines():
            line = " ".join(line.split())
            if COPYRIGHT.match(line) and "[yyyy]" not in line and "<year>" not in line and line not in lines:
                lines.append(line)
    return lines


def load_allowlist(path=ALLOWLIST):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    names = {k.casefold(): v for k, v in data["names"].items()}
    return data["allowed"], names


def classify(licenses, allowed, names, coord):
    """SPDX ids for a POM's licenses; raises for a name with no mapping or a license not allowed."""
    if not licenses:
        raise NoticeError(f"{coord}: its POM names no license; check it by hand before it ships")
    ids = []
    for name, url in licenses:
        spdx = names.get(name.casefold())
        if isinstance(spdx, dict):
            # A name that means more than one license (such as "The BSD License") is told apart by its URL.
            spdx = spdx.get(url)
        if spdx is None:
            raise NoticeError(f"{coord}: license {name!r} ({url}) isn't mapped in config/license-allowlist.json; "
                              "check it and add it there only if it is compatible with the MIT License")
        if spdx not in allowed:
            raise NoticeError(f"{coord}: license {spdx} ({name}) isn't in the allowlist (config/license-allowlist.json)")
        ids.append((spdx, url))
    return ids


def cell(text):
    return text.replace("|", "\\|").replace("\n", " ")


def fence(text):
    runs = [len(r) for r in re.findall(r"`+|~+", text)]
    return "~" * max(4, max(runs, default=0) + 1)


def safe_name(name):
    return re.sub(r"[^A-Za-z0-9._-]", "_", name)


def build(deps, allowed, names, repo_files):
    """The generated Markdown part and {relative path: text} for third-party-licenses/."""
    rows, notices, bundled, used = [], [], [], set(NATIVE_IMAGE["licenses"])
    out_files = {}
    for (group, artifact, version) in sorted(deps):
        entry = deps[(group, artifact, version)]
        coord = f"{group}:{artifact}"
        licenses, holder = pom_info(repo_files(entry["path"], group), group, artifact, version)
        ids = classify(licenses, allowed, names, coord)
        used.update(spdx for spdx, _ in ids)
        files = jar_files(entry["path"])
        lines = copyrights(files)
        if len(lines) > MAX_COPYRIGHTS:
            lines = [*lines[:MAX_COPYRIGHTS], "more in its files below"]
        who = "; ".join(lines) if lines else (f"{holder} (named in the POM)" if holder else "not stated")
        lic = ", ".join(f"[{spdx}]({url})" if url else spdx for spdx, url in ids)
        rows.append(f"| `{coord}` | {version} | {binaries_text(entry['in'])} | {lic} | {cell(who)} |")
        for name in sorted(files):
            text = files[name]
            if NOTICE.match(name):
                f = fence(text)
                notices.append(f"### `{coord}` {version}: `{name}`\n\n{f}text\n{text.rstrip()}\n{f}\n")
            else:
                rel = f"{FILES_DIR}/{group}/{artifact}/{safe_name(name[len('META-INF/'):])}"
                # Case too: macOS's file system would keep only one of two names that differ in case.
                clash = next((p for p in out_files if p.casefold() == rel.casefold()), None)
                if clash:
                    raise NoticeError(f"{coord}'s {name} would be copied to {rel}, which another of its files "
                                      f"already takes ({clash}); change safe_name so they differ")
                out_files[rel] = text if text.endswith("\n") else text + "\n"
                bundled.append(f"| `{coord}` | `{name}` | [{rel}]({rel}) |")
    for spdx in sorted(used):
        if spdx not in allowed:
            raise NoticeError(f"{spdx} (Native Image's runtime) isn't in the allowlist (config/license-allowlist.json)")
        if not allowed[spdx].get("text"):
            raise NoticeError(f"{spdx} has no license text in config/license-allowlist.json")
    texts = [f"| {spdx} | {allowed[spdx]['name']} | [{allowed[spdx]['text']}]({allowed[spdx]['text']}) |"
             for spdx in sorted(used)]
    ni = NATIVE_IMAGE
    md = "\n".join([
        BEGIN,
        "## Libraries in the release binaries",
        "",
        "Each library Maven puts on the class path of a native image (runtime scope), for `jharness` on every release",
        "target and for `jharness-model-helper`. CI fails when this list is out of date or a license isn't in",
        "`config/license-allowlist.json`. To refresh it: `" + REFRESH + "`.",
        "",
        "| Library | Version | In | License | Copyright |",
        "| --- | --- | --- | --- | --- |",
        *rows,
        f"| {ni['name']} | {ni['version']} | {ni['binaries']} | {', '.join(ni['licenses'])} | {ni['copyright']} |",
        "",
        "A copyright marked \"named in the POM\" is the organization or developer the library's POM names, as its",
        "jar has no copyright line.",
        "",
        "### License texts",
        "",
        "| License | Name | Text |",
        "| --- | --- | --- |",
        *texts,
        "",
        "### Other license files in the libraries",
        "",
        "License files the jars carry, for their own code and for works bundled inside them, copied unchanged.",
        "",
        "| Library | File in the jar | Copy |",
        "| --- | --- | --- |",
        *bundled,
        "",
        "## NOTICE files of the libraries",
        "",
        "Each library's NOTICE file, unchanged.",
        "",
        *notices,
        END,
    ])
    return md, out_files


def splice(current, generated):
    if BEGIN not in current or END not in current:
        raise NoticeError(f"{NOTICES} has no generated part between {BEGIN!r} and {END!r}")
    head, rest = current.split(BEGIN, 1)
    _, tail = rest.split(END, 1)
    return head + generated + tail


def existing_files(root):
    found = {}
    base = os.path.join(root, FILES_DIR)
    for dirpath, _dirs, filenames in os.walk(base):
        for name in filenames:
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, root).replace(os.sep, "/")
            # The license texts at the top are kept by hand; the folders below are written here.
            if os.path.dirname(rel) == FILES_DIR:
                continue
            with open(full, encoding="utf-8") as f:
                found[rel] = f.read()
    return found


def generate(mvn, offline):
    lists = [(CLI, target, run_list(mvn, "jharness-cli", platform, offline)) for target, platform in TARGETS]
    lists.append((HELPER, None, run_list(mvn, "jharness-model-helper", None, offline)))
    deps = collect(lists)
    if not deps:
        raise NoticeError("Maven listed no libraries")
    allowed, names = load_allowlist()
    md, files = build(deps, allowed, names, repo_of)
    return md, files, len(deps)


def main(argv, root=ROOT, gen=generate):
    if len(argv) < 2 or argv[1] not in ("update", "check") or any(a != "--offline" for a in argv[2:]):
        print(__doc__, file=sys.stderr)
        return 2
    offline = "--offline" in argv[2:]
    notices_path = os.path.join(root, os.path.basename(NOTICES))
    try:
        md, files, count = gen(os.environ.get("MVN", "mvn"), offline)
        with open(notices_path, encoding="utf-8") as f:
            current = f.read()
        wanted = splice(current, md)
    except NoticeError as e:
        print(f"third-party-notices: {e}", file=sys.stderr)
        return 1
    have = existing_files(root)
    if argv[1] == "check":
        problems = []
        if wanted != current:
            problems.append("THIRD-PARTY-NOTICES.md")
        problems += [f"{p} (missing or changed)" for p in sorted(files) if have.get(p) != files[p]]
        problems += [f"{p} (no longer shipped)" for p in sorted(set(have) - set(files))]
        if problems:
            print("third-party-notices: out of date: " + ", ".join(problems), file=sys.stderr)
            print(f"Run `{REFRESH}` and commit the result.", file=sys.stderr)
            return 1
        print(f"third-party-notices: up to date ({count} libraries)")
        return 0
    for rel in set(have) - set(files):
        os.remove(os.path.join(root, rel))
    for dirpath, _dirs, _names in os.walk(os.path.join(root, FILES_DIR), topdown=False):
        if dirpath != os.path.join(root, FILES_DIR) and not os.listdir(dirpath):
            os.rmdir(dirpath)
    for rel, text in files.items():
        full = os.path.join(root, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "w", encoding="utf-8") as f:
            f.write(text)
    with open(notices_path, "w", encoding="utf-8") as f:
        f.write(wanted)
    print(f"third-party-notices: wrote THIRD-PARTY-NOTICES.md and {len(files)} files in {FILES_DIR}/")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
