#!/usr/bin/env python3
"""Checks the SBOM that Native Image embeds in a published binary (spec 178).

The native Maven plugin takes the SBOM's versions from the Maven model, where this project's modules always have the
version `internal-SNAPSHOT`; the root pom's `sbom-version` step puts JHarness's version in before the image is built.
This reads the CycloneDX SBOM out of the built binary and fails unless:

- its main component is MODULE, with libraries under it;
- every component of this project has JHarness's version, in `version`, `purl` and `bom-ref`;
- every dependency it lists is one of its components;
- the modules' Maven version is nowhere in the binary.

  python3 -I scripts/sbom-check.py BIN MODULE [VERSION]   MODULE: jharness-cli or jharness-model-helper;
                                                          VERSION: default, jharness.version in the root pom
"""
import json
import os
import subprocess
import sys
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GROUP = "dev.jharness"
INTERNAL = "internal-SNAPSHOT"
GZIP = b"\x1f\x8b\x08"
MAX = 64 * 1024 * 1024


def sboms(data):
    """The CycloneDX documents stored gzipped in the binary."""
    found = []
    at = data.find(GZIP)
    while at >= 0:
        try:
            text = zlib.decompressobj(31).decompress(data[at:at + MAX], MAX)
            if b'"CycloneDX"' in text:
                found.append(json.loads(text))
        except (zlib.error, ValueError):
            pass
        at = data.find(GZIP, at + 1)
    return found


def main_of(sbom):
    return (sbom.get("metadata") or {}).get("component") or {}


def problems(data, module, version):
    out = []
    if INTERNAL.encode() in data:
        out.append(f"the binary holds the text {INTERNAL}, the modules' Maven version")
    # The JavaScript isolate library inside jharness carries an SBOM of its own, which has no main component.
    ours = [s for s in sboms(data) if main_of(s).get("group") == GROUP]
    if len(ours) != 1:
        return [*out, f"the binary has {len(ours)} SBOMs of {GROUP}, not one"]
    sbom = ours[0]
    main, components = main_of(sbom), sbom.get("components") or []
    if main.get("name") != module:
        out.append(f"the SBOM's main component is {main.get('name')}, not {module}")
    if not any(c.get("group") != GROUP for c in components):
        out.append("the SBOM lists no library")
    for c in [main, *components]:
        if c.get("group") != GROUP:
            continue
        ref = f"pkg:maven/{GROUP}/{c.get('name')}@{version}"
        for field, want in (("version", version), ("purl", ref), ("bom-ref", ref)):
            if c.get(field) != want:
                out.append(f"{c.get('name')}: {field} is {c.get(field)}, not {want}")
    known = {c.get("bom-ref") for c in [main, *components]}
    listed = sbom.get("dependencies") or []
    if not listed:
        out.append("the SBOM lists no dependencies")
    refs = {r for d in listed for r in [d.get("ref"), *(d.get("dependsOn") or [])]}
    out += [f"the dependency {r} isn't a component" for r in sorted(refs - known, key=str)]
    return out


def main(argv):
    if len(argv) not in (2, 3):
        print(__doc__, file=sys.stderr)
        return 2
    version = argv[2] if len(argv) == 3 else subprocess.run(
        [os.path.join(ROOT, "scripts", "release-version.sh"), "--current"], capture_output=True, text=True,
        check=True).stdout.strip()
    with open(argv[0], "rb") as f:
        found = problems(f.read(), argv[1], version)
    prefix = "::error::" if os.environ.get("GITHUB_ACTIONS") == "true" else "sbom-check: "
    for p in found:
        print(prefix + p, file=sys.stderr)
    if found:
        return 1
    print(f"sbom-check: {argv[0]}: every {GROUP} component is {version}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
