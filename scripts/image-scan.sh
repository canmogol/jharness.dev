#!/bin/bash
# Looks for known vulnerabilities in a container image (spec 247), with Grype by its checksum and its database of today. It prints a table in Markdown.
# Usage: scripts/image-scan.sh IMAGE [--report]      IMAGE as Grype names it, such as docker:jharness:check or ghcr.io/canmogol/jharness:latest
# It fails on one that is rated high or critical and has a fix; with --report it only says so, also when there is no such image yet.
set -euo pipefail
VERSION=0.124.0
case $(uname -m) in
  x86_64) arch=amd64 sha=eac3d7bfde660dcf286c32da3e470e1dd957fe5fe31bf4b32967587b35fb28fe ;;
  aarch64) arch=arm64 sha=aa47fcf12b17facbb55c7d620ce2eb819e2bc4a2fd3f1b5a67c416532cb5f145 ;;
  *) echo "image-scan.sh: no Grype for $(uname -m)" >&2; exit 2 ;;
esac
[ $# -ge 1 ] && [ "${2:---report}" = --report ] || { echo "usage: scripts/image-scan.sh IMAGE [--report]" >&2; exit 2; }
image=$1 report=${2:-}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL --retry 3 -o "$work/grype.tar.gz" "https://github.com/anchore/grype/releases/download/v$VERSION/grype_${VERSION}_linux_$arch.tar.gz"
echo "$sha  $work/grype.tar.gz" | sha256sum -c - >&2
tar -xzf "$work/grype.tar.gz" -C "$work" grype
echo "## Known vulnerabilities in $image"
if ! "$work/grype" "$image" -q -o json > "$work/found.json" 2> "$work/err"; then
  cat "$work/err" >&2
  [ "$report" = --report ] || exit 1
  # Not a reason to call the whole night red, but nobody may take it for "none".
  echo "::warning::$image wasn't scanned: it isn't published yet, or can't be read" >&2
  echo "Not scanned: it isn't published yet, or can't be read."
  exit 0
fi
code=0
python3 -I - "$work/found.json" <<'P' || code=$?
import json
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    found = json.load(f)
if not found.get("source") or found.get("distro", {}).get("name") != "debian":
    sys.exit("image-scan.sh: Grype didn't find Debian in the image")
holes = {}  # by severity and name: the packages that have it, and the versions that don't any more
for m in found["matches"]:
    v, a = m["vulnerability"], m["artifact"]
    packages, fixes = holes.setdefault((v["severity"], v["id"]), (set(), set()))
    packages.add(f"{a['name']} {a['version']}")
    fixes.update(v["fix"]["versions"])
rated = {k: h for k, h in holes.items() if k[0] in ("Critical", "High")}
bad = [k for k, (_, fixes) in rated.items() if fixes]
print(f"{len(bad)} rated high or critical with a fix; without one, or rated lower: " +
      (", ".join(f"{n} {s.lower()}" for s in ("Critical", "High", "Medium", "Low", "Negligible", "Unknown") if (n := sum(k[0] == s and k not in bad for k in holes))) or "none"))
if rated:
    print("\n| Severity | Vulnerability | Packages | Fixed in |\n| --- | --- | --- | --- |")
    for (severity, name), (packages, fixes) in sorted(rated.items(), key=lambda h: (not h[1][1], h[0])):
        print(f"| {severity} | {name} | {', '.join(sorted(packages))} | {', '.join(sorted(fixes)) or 'no fix yet'} |")
sys.exit(3 if bad else 0)
P
case $code in
  0) ;;
  3)
    [ "$report" = --report ] || { echo "image-scan.sh: a fix is out: move SNAPSHOT in containers/Dockerfile" >&2; exit 1; }
    echo "::warning::$image has a known vulnerability with a fix: make a patch release" >&2 ;;
  *) exit "$code" ;;
esac
