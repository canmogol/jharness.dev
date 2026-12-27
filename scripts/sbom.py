#!/usr/bin/env python3
"""The software bill of materials of the release archives, as CycloneDX 1.6 (spec 178).

jharness and jharness-engine hold no package: they are this repository's source and the Bun that ./build.sh compiles it into, whose
version and checksums are pinned in scripts/setup.sh and scripts/bun.sha256. test/release.test.ts checks that the
source imports nothing else. With them comes jharness-model-helper, JHarness 0.0.6's own program, by the checksum of the archive
in scripts/model-helper.sha256; what it holds is listed in that release's notices.

  python3 -I scripts/sbom.py write TARGET   prints it; TARGET is linux-amd64, linux-aarch64 or macos-aarch64
  python3 -I scripts/sbom.py check FILE     fails unless FILE is what `write` gives now
"""
import json
import os
import re
import sys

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
    archives = dict(reversed(line.split()) for line in text("scripts/model-helper.sha256").splitlines() if line.strip())
    main, runtime = f"pkg:github/canmogol/bun-jharness@v{version}", f"pkg:github/oven-sh/bun@bun-v{bun}"
    source = "https://github.com/canmogol/jharness.dev"
    helper = "pkg:github/canmogol/jharness.dev@v0.0.6"
    return {
        "bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1,
        "metadata": {"component": {"type": "application", "bom-ref": main, "name": "jharness", "version": version, "purl": main,
                                   "licenses": [{"license": {"id": "MIT"}}]}},
        "components": [{"type": "platform", "bom-ref": runtime, "name": "bun", "version": bun, "purl": runtime,
                        "hashes": [{"alg": "SHA-256", "content": zipped}], "licenses": [{"license": {"id": "MIT"}}],
                        "externalReferences": [{"type": "license", "url": f"https://github.com/oven-sh/bun/blob/bun-v{bun}/LICENSE.md"}]},
                       {"type": "application", "bom-ref": helper, "name": "jharness-model-helper", "version": "0.0.6", "purl": helper,
                        "licenses": [{"license": {"id": "MIT"}}],
                        "externalReferences": [{"type": "distribution", "url": f"{source}/releases/download/v0.0.6/jharness-{target}.tar.gz",
                                                "hashes": [{"alg": "SHA-256", "content": archives[f"jharness-{target}.tar.gz"]}]},
                                               {"type": "license", "url": f"{source}/blob/v0.0.6/THIRD-PARTY-NOTICES.md"}]}],
        "dependencies": [{"ref": main, "dependsOn": [runtime, helper]}, {"ref": runtime, "dependsOn": []}, {"ref": helper, "dependsOn": []}],
    }


def main(argv):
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
