#!/usr/bin/env python3
"""The software bill of materials of the release archives, as CycloneDX 1.6 (spec 178).

jharness and jharness-engine hold no package: they are this repository's source and the Bun that ./build.sh compiles it into, whose
version and checksums are pinned in scripts/setup.sh and scripts/bun.sha256. test/release.test.ts checks that the
source imports nothing else. The WebAssembly module of the local reviewer (src/reviewer/kernel.wasm) is this repository's own too.

  python3 -I scripts/sbom.py write TARGET   prints it; TARGET is linux-amd64, linux-aarch64 or macos-aarch64
  python3 -I scripts/sbom.py check FILE     fails unless FILE is what `write` gives now
  python3 -I scripts/sbom.py image TARGET < PACKAGES   prints the container image's (spec 247): the same, and each Debian package in it. PACKAGES is what
      dpkg-query -W -f '${Package}\\t${Version}\\t${Architecture}\\t${source:Package}\\t${source:Version}\\n'
    says in the image
"""
import json
import os
import re
import sys
import urllib.parse
import uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUN = {"linux-amd64": "bun-linux-x64", "linux-aarch64": "bun-linux-aarch64", "macos-aarch64": "bun-darwin-aarch64"}


def text(path):
    with open(os.path.join(ROOT, path), encoding="utf-8") as f:
        return f.read()


def sbom(target):
    package = json.loads(text("package.json"))
    if package.get("dependencies"):
        raise SystemExit("sbom: package.json has dependencies at run time, which this script doesn't list")
    version = package["version"]
    bun = re.search(r"^B=([0-9.]+);", text("scripts/setup.sh"), re.M).group(1)
    sums = dict(reversed(line.split()) for line in text("scripts/bun.sha256").splitlines() if line.strip())
    zipped = next((s for f, s in sums.items() if re.fullmatch(re.escape(BUN[target]) + r"(\.zip)?", os.path.basename(f.lstrip("*")))), None)
    if zipped is None:
        raise SystemExit(f"sbom: scripts/bun.sha256 has no {BUN[target]}")
    main, runtime = f"pkg:github/canmogol/jharness.dev@v{version}", f"pkg:github/oven-sh/bun@bun-v{bun}"
    return {
        "bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1,
        "metadata": {"component": {"type": "application", "bom-ref": main, "name": "jharness", "version": version, "purl": main,
                                   "licenses": [{"license": {"id": "MIT"}}]}},
        "components": [{"type": "platform", "bom-ref": runtime, "name": "bun", "version": bun, "purl": runtime,
                        "hashes": [{"alg": "SHA-256", "content": zipped}], "licenses": [{"license": {"id": "MIT"}}],
                        "externalReferences": [{"type": "license", "url": f"https://github.com/oven-sh/bun/blob/bun-v{bun}/LICENSE.md"}]}],
        "dependencies": [{"ref": main, "dependsOn": [runtime]}, {"ref": runtime, "dependsOn": []}],
    }


def image(target, packages):
    """The image's bill: the programs' own below it, then Debian's packages, whose license texts are in the image's /usr/share/doc."""
    s = sbom(target)
    program = {**s["metadata"]["component"], "components": s["components"]}
    of_image = "pkg:oci/jharness?repository_url=ghcr.io/canmogol/jharness&tag=" + program["version"]
    debian = {}
    for line in packages.splitlines():
        name, version, arch, source, source_version = line.split("\t")
        q = urllib.parse.quote
        purl = f"pkg:deb/debian/{q(name)}@{q(version, safe='')}?arch={arch}&distro=debian-13"
        debian[purl] = {"type": "library", "bom-ref": purl, "name": name, "version": version, "purl": purl,
                        "properties": [{"name": "debian:source", "value": f"{source} {source_version}"}]}
    if len(debian) < 50:
        raise SystemExit(f"sbom: only {len(debian)} packages in the list")
    bill = {**s, "metadata": {"component": {"type": "container", "bom-ref": of_image, "name": "jharness", "version": program["version"], "purl": of_image}},
            "components": [program, {"type": "operating-system", "bom-ref": "debian-13", "name": "debian", "version": "13"}, *(debian[k] for k in sorted(debian))],
            "dependencies": [{"ref": of_image, "dependsOn": [program["bom-ref"], *sorted(debian)]}, *s["dependencies"]]}
    # actions/attest takes no CycloneDX file without a serial number. It is made of the content, so that the same image has the same one.
    return {**bill, "serialNumber": uuid.uuid5(uuid.NAMESPACE_URL, json.dumps([target, bill], sort_keys=True)).urn}


def main(argv):
    if len(argv) == 2 and argv[0] == "image" and argv[1] in BUN and argv[1].startswith("linux-"):
        print(json.dumps(image(argv[1], sys.stdin.read()), indent=2))
        return 0
    if len(argv) == 2 and argv[0] == "write" and argv[1] in BUN:
        print(json.dumps(sbom(argv[1]), indent=2))
        return 0
    if len(argv) == 2 and argv[0] == "check":
        with open(argv[1], encoding="utf-8") as f:
            given = json.load(f)
        if given in [sbom(t) for t in BUN]:
            print("sbom: pass")
            return 0
        print(f"sbom: {argv[1]} isn't what this source gives", file=sys.stderr)
        return 1
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
