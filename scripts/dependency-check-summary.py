#!/usr/bin/env python3
"""Lists the known vulnerabilities in OWASP dependency-check's JSON report as Markdown (spec 107).

The dependencies workflow appends it to the job summary. CVSS 7 or higher fails that run unless suppressed.
"""
import json
import sys


def score(v):
    for key in ("cvssv4", "cvssv3", "cvssv2"):
        s = v.get(key) or {}
        base = s.get("baseScore") or s.get("score") or (s.get("cvssData") or {}).get("baseScore")
        if base is not None:
            return float(base)
    return 0.0


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "target/dependency-check-report.json"
    try:
        with open(path, encoding="utf-8") as f:
            report = json.load(f)
    except FileNotFoundError:
        print("No dependency-check report: the scan didn't run.")
        return 1
    rows = []
    for d in report.get("dependencies", []):
        for v in d.get("vulnerabilities", []) or []:
            rows.append((score(v), v.get("name", "?"), d.get("fileName", "?")))
    rows.sort(reverse=True)
    high = sum(1 for r in rows if r[0] >= 7)
    print(f"## Dependency check: {len(rows)} known vulnerabilities, {high} at CVSS 7 or higher\n")
    if rows:
        print("| CVSS | Vulnerability | Dependency |\n| --- | --- | --- |")
        for s, name, dep in rows:
            print(f"| {s:.1f} | {name} | `{dep}` |")
    return 0


if __name__ == "__main__":
    sys.exit(main())
